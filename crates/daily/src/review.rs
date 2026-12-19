//! 根据当前词条、完整原文、例句及已跟踪的决定计算反馈入口。证据的 JSON 字段顺序属于版本协议。
use crate::{
    collect::{Collections, hash},
    query::{self, Reference, Report},
    review_history::History,
    sources::chinese,
    spelling,
    store::*,
};
use anyhow::{Result, ensure};
use indexmap::IndexSet;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashSet},
    path::Path,
};

pub mod batch;

pub fn local_input(s: &Store, path: &Path) -> Result<String> {
    let root = s.root.join(".local-game-inputs").canonicalize()?;
    let path = path.canonicalize()?;
    ensure!(
        root.starts_with(&s.root)
            && path.starts_with(&root)
            && path.extension().is_some_and(|v| v == "json"),
        "请使用 .local-game-inputs 下的 JSON 文件"
    );
    read(&path)
}

// region:Decisions
fn task(kind: &str, input: &Value) -> String {
    hash(&json!([1, kind, input]).to_string())
}
fn usage(word: &str, group: &str, evidence: &Value) -> Value {
    json!({"word":word,"spellings":[word],"group":group,"evidence":evidence})
}
fn game_usage(game: &Value) -> Result<String> {
    let name = string(&game[0])?;
    let contexts = arr(&game[3])?
        .iter()
        .map(|m| json!([m[0], m[3], m[4], m[5]]))
        .collect::<Vec<_>>();
    let evidence = json!({"name":name,"ipa":game[1],"senses":game[2],"contexts":contexts});
    Ok(task("usage", &usage(&spelling(name), "game", &evidence)))
}
fn retained(v: &Value) -> bool {
    v["action"] == "retain" && v["reason"] != "英文与简中均按记录 ID 命中同一本地来源配对。"
}
fn passed(tracked: &Value, key: &str) -> bool {
    retained(&tracked["incremental"][key]["answer"])
}
// 只绑定本词实际用到的通过结论。遍历顺序、重复引用、其他词的校对都不改变摘要。
struct Proof<'a> {
    tracked: &'a Value,
    parts: BTreeSet<String>,
}
impl<'a> Proof<'a> {
    fn new(tracked: &'a Value) -> Self {
        Self {
            tracked,
            parts: BTreeSet::new(),
        }
    }
    fn accept(&mut self, key: &str, field: &str, answer: &Value) -> bool {
        if !retained(answer) {
            return false;
        }
        let mut part = json!([key, field, answer]);
        part.sort_all_objects();
        self.parts.insert(hash(&part.to_string()));
        true
    }
    fn incremental(&mut self, key: &str) -> bool {
        let item = &self.tracked["incremental"][key];
        self.accept(
            key,
            item["identity"].as_str().unwrap_or_default(),
            &item["answer"],
        )
    }
    fn digest(&self) -> Result<String> {
        ensure!(!self.parts.is_empty(), "没有可绑定的通过凭证");
        Ok(hash(&serde_json::to_string(&self.parts)?))
    }
}
pub(super) fn valid_digest(k: &str) -> bool {
    k.len() == 64
        && k.bytes()
            .all(|b| b.is_ascii_hexdigit() && !b.is_ascii_uppercase())
}
pub(crate) const DECISIONS: &str = "shared/word-review-decisions.json";
fn decisions(s: &Store) -> Result<Value> {
    parse_decisions(&s.text(DECISIONS)?)
}
fn parse_decisions(raw: &str) -> Result<Value> {
    let data: Value = serde_json::from_str(raw)?;
    ensure!(data["version"] == 1, "校对规则版本不受支持");
    for (key, item) in obj(&data["incremental"])? {
        ensure!(
            valid_digest(key)
                && valid_digest(string(&item["identity"])?)
                && item["answer"].is_object(),
            "无效校对记录 {key}"
        );
    }
    for (key, item) in obj(&data["grouped"])? {
        ensure!(
            valid_digest(key) && item["sources"].is_array(),
            "无效分组记录 {key}"
        );
        for (k, v) in obj(&item["decisions"])? {
            let field = if k == "translation" {
                "translation"
            } else {
                "meaning"
            };
            ensure!(
                (k == "translation" || k.starts_with("usage:") && k.len() > 6)
                    && matches!(v["action"].as_str(), Some("retain" | "revise"))
                    && v["rule"].is_null()
                    && !string(&v["reason"])?.trim().is_empty()
                    && (v["action"] != "revise"
                        || chinese(
                            v.get(field)
                                .unwrap_or(&v["new"])
                                .as_str()
                                .unwrap_or_default()
                        )),
                "校对字段无效 {key}/{k}"
            );
        }
    }
    Ok(data)
}
// endregion
// region:Evidence
pub fn project_source(p: &Value) -> Result<Value> {
    let id = string(&p["project"])?;
    let mut ids = Vec::new();
    if let Some(items) = p["inline"].as_array() {
        for item in items {
            if let Some(k) = item["id"].as_str() {
                ids.push(k.to_owned());
            }
        }
        ids.sort();
    }
    if let Some(k) = p["reviewId"].as_str() {
        ids.push(k.to_owned());
    }
    let key = if ids.is_empty() {
        json!([
            spelling(string(&p["word"])?),
            if id == "atlas" {
                &p["href"]
            } else {
                &Value::Null
            }
        ])
    } else {
        json!(ids)
    };
    let marker = format!("term:{}", hash(&json!([id, key]).to_string()));
    let mut source = json!({"marker":marker,"href":p["href"],"recordIds":ids,"text":p["text"]});
    for k in ["inline", "ipa"] {
        if let Some(v) = p.get(k) {
            source[k] = v.clone();
        }
    }
    Ok(source)
}
fn project_task(word: &str, row: &Report, p: &Value) -> Result<Option<(String, Value)>> {
    let source = project_source(p)?;
    if source.get("inline").is_none()
        && arr(&source["recordIds"])?.is_empty()
        && arr(&p["text"])?.is_empty()
    {
        let name = spelling(string(&p["word"])?);
        let mut matches = 0;
        for g in &row.games {
            if arr(&g[3])?.iter().any(|v| {
                v[0] == p["project"]
                    && (spelling(g[0].as_str().unwrap()) == name
                        || v[5].as_str().is_some_and(|v| spelling(v) == name))
            }) {
                matches += 1;
            }
        }
        if matches == 1 {
            return Ok(None);
        }
    }
    let mut input =
        json!({"record":[p["project"],p["word"]],"marker":source["marker"],"text":p["text"]});
    for k in ["inline", "ipa"] {
        if let Some(v) = p.get(k) {
            input[k] = v.clone();
        }
    }
    Ok(Some((
        task("usage", &usage(word, "project", &input)),
        input,
    )))
}
fn projects(word: &str, row: &Report, proofs: &mut Proof<'_>) -> Result<bool> {
    for game in &row.games {
        if !proofs.incremental(&game_usage(game)?) {
            return Ok(false);
        }
    }
    for p in &row.projects {
        if let Some((id, _)) = project_task(word, row, p)?
            && !proofs.incremental(&id)
        {
            return Ok(false);
        }
    }
    Ok(true)
}
fn sorted(iter: impl Iterator<Item = String>) -> Vec<String> {
    let mut values = iter.collect::<Vec<_>>();
    values.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    values.dedup();
    values
}
fn grouped(r: &Reference) -> String {
    let q = r.sample();
    let locators = sorted(r.sources.iter().map(|v| {
        json!([
            v["collection"],
            v["project"],
            v["sourcePath"],
            v["recordId"],
            v["location"]
        ])
        .to_string()
    }));
    let mut identity = vec![
        q[1].clone(),
        q[2].clone(),
        q[0].clone(),
        r.note(),
        json!(locators),
    ];
    if locators.is_empty() {
        identity.push(json!(r.owners()));
    }
    if r.value[0].is_array() && q[3].is_array() {
        identity.push(q[3].clone());
    }
    hash(&Value::Array(identity).to_string())
}
struct QuoteTasks {
    usage: String,
    translation: String,
    quote: Value,
    legacy: Option<(String, String)>,
}
fn quote_tasks(word: &str, r: &Reference, row: &Report) -> QuoteTasks {
    let q = r.sample();
    let note = r.note();
    let en = q[1].as_str().unwrap_or_default();
    let locators = sorted(r.sources.iter().map(|v| {
        json!([
            v.get("collection").unwrap_or(&v["project"]),
            if v["recordId"].is_null() {
                &v["sourcePath"]
            } else {
                &v["recordId"]
            },
            v["location"]
        ])
        .to_string()
    }));
    let mut owners = r.owners();
    owners.sort_by(|a, b| a.as_str().cmp(&b.as_str()));
    let mut quote = json!({"owners":owners,"locators":locators,"label":q[0],"en":en,"zh":q[2].as_str().unwrap_or_default(),"note":note});
    if locators.is_empty() {
        quote["unlocated"] = r.value.clone();
    }
    let trans = task("translation", &quote);
    let mut input = usage(
        word,
        "example",
        &json!({"owners":owners,"en":en,"label":q[0],"locators":locators}),
    );
    input["translationEvidence"] = json!(trans);
    let key = task("usage", &input);
    // 同一授权原句可以被多款游戏引用。保留旧键回查历史，新增凭证绑定实际英中版本。
    if locators.len() == 1
        && r.sources
            .iter()
            .all(|s| s["collection"] == "Tatoeba" && s["recordId"].as_u64().is_some_and(|n| n != 0))
    {
        let mut shared = quote;
        shared.as_object_mut().expect("例句对象").remove("owners");
        let translation = task("translation", &shared);
        let senses = row.game(word).map(|g| &g[2]);
        let evidence = json!({"translationEvidence":translation,"senses":senses});
        return QuoteTasks {
            usage: task("usage", &usage(word, "example", &evidence)),
            translation,
            quote: shared,
            legacy: Some((key, trans)),
        };
    }
    QuoteTasks {
        usage: key,
        translation: trans,
        quote,
        legacy: None,
    }
}

// 旧凭证按作品组合保存。同一原句下只合并同词、同来源、同证据版本的引用。
struct QuoteGroup<'a> {
    first: &'a Reference,
    tasks: QuoteTasks,
    others: Vec<(&'a Reference, QuoteTasks)>,
}
fn quote_groups<'a>(word: &str, refs: &'a [Reference], row: &Report) -> Vec<QuoteGroup<'a>> {
    let mut groups: Vec<QuoteGroup<'a>> = Vec::new();
    for r in refs {
        let tasks = quote_tasks(word, r, row);
        if tasks.legacy.is_some()
            && let Some(group) = groups.iter_mut().find(|g| g.tasks.usage == tasks.usage)
        {
            group.others.push((r, tasks));
        } else {
            groups.push(QuoteGroup {
                first: r,
                tasks,
                others: vec![],
            });
        }
    }
    groups
}
impl QuoteGroup<'_> {
    fn checks(
        &self,
        word: &str,
        row: &Report,
        proofs: &mut Proof<'_>,
        originals: &[Value],
    ) -> Result<(bool, bool)> {
        let mut done = example_checks(word, self.first, row, proofs, &self.tasks, originals)?;
        for (r, tasks) in &self.others {
            let (usage, translation) = example_checks(word, r, row, proofs, tasks, originals)?;
            done.0 |= usage;
            done.1 |= translation;
        }
        Ok(done)
    }
}
// 只在完整原句、有效译文及唯一出处均相同的情况下复用原文凭证。
fn matches_original(r: &Reference, rec: &Value) -> bool {
    let Some((project, id)) = r.game_locator() else {
        return false;
    };
    let q = r.sample();
    rec["project"] == project
        && rec["id"] == id
        && rec["en"] == q[1]
        && translated_original(rec)
        && query::effective(&rec["zh"], &query::note(&rec["note"], &Value::Null))
            == query::effective(&q[2], &r.note())
}
// 分批校对可分别复用义项和译文，整词验收必须两项都满足。
fn example_checks(
    word: &str,
    r: &Reference,
    row: &Report,
    proofs: &mut Proof<'_>,
    tasks: &QuoteTasks,
    originals: &[Value],
) -> Result<(bool, bool)> {
    let q = r.sample();
    let note = r.note();
    let Some(en) = q[1].as_str().filter(|v| !v.trim().is_empty()) else {
        return Ok((false, false));
    };
    let zh = query::effective(&q[2], &note);
    if !chinese(zh) {
        return Ok((false, false));
    }
    let (usage, trans) = tasks
        .legacy
        .as_ref()
        .map(|(u, t)| (u, t))
        .unwrap_or((&tasks.usage, &tasks.translation));
    let mut meaning = proofs.incremental(usage);
    let matched = originals
        .iter()
        .find(|rec| rec["en"] == en && matches_original(r, rec));
    let translated = matched.is_some() || proofs.incremental(trans);
    if meaning && translated {
        return Ok((true, true));
    }
    let group = grouped(r);
    let decisions = &proofs.tracked["grouped"][&group]["decisions"];
    let field = format!("usage:{word}");
    let approved = &decisions[&field];
    let proof = &approved["proof"];
    let valid = proof.is_null()
        || arr(&proof["owners"])?.iter().all(|owner| {
            row.game(word).is_some_and(|g| {
                g[2].as_array().is_some_and(|s| {
                    s.iter().any(|v| {
                        v[1] == proof["meaning"]
                            && v[0].as_array().is_some_and(|ids| ids.contains(owner))
                    })
                })
            })
        }) && !arr(&proof["owners"])?.is_empty();
    meaning = meaning || valid && proofs.accept(&group, &field, approved);
    let mut translated =
        translated || proofs.accept(&group, "translation", &decisions["translation"]);
    if tasks.legacy.is_some() {
        meaning = meaning || proofs.incremental(&tasks.usage);
        translated = translated || proofs.incremental(&tasks.translation);
    }
    if !meaning && let (Some(rec), Some(game)) = (matched, row.game(word)) {
        meaning = proofs.incremental(&original_tasks(word, rec, &game[2]).0);
    }
    // 额外例句的原文不在上面的逐词原文清单内，两项凭证都必须重新查证。
    if (!meaning || !translated)
        && let Some(game) = row.game(word)
        && let Some(rec) = row
            .example_originals
            .iter()
            .find(|rec| rec["en"] == en && matches_original(r, rec))
    {
        let (usage, translation) = original_tasks(word, rec, &game[2]);
        meaning = meaning || proofs.incremental(&usage);
        translated = translated || proofs.incremental(&translation);
    }
    Ok((meaning, translated))
}
fn original_tasks(word: &str, rec: &Value, senses: &Value) -> (String, String) {
    let input = json!({"word":word,"group":"original","evidence":rec,"senses":senses});
    (task("usage", &input), task("translation", rec))
}
fn translated_original(rec: &Value) -> bool {
    crate::sources::full_translation(
        rec["label"].as_str().unwrap_or_default(),
        rec["zh"].as_str().unwrap_or_default(),
        rec["note"][0].as_str().zip(rec["note"][1].as_str()),
    )
}
fn complete(word: &str, row: &Report, proofs: &mut Proof<'_>) -> Result<bool> {
    if row.missing || row.refs.is_empty() || !projects(word, row, proofs)? {
        return Ok(false);
    }
    if let Some(game) = row.game(word) {
        let Some(records) = &row.originals else {
            return Ok(false);
        };
        for rec in records {
            let (meaning, translation) = original_tasks(word, rec, &game[2]);
            if !translated_original(rec)
                || !proofs.incremental(&meaning)
                || !proofs.incremental(&translation)
            {
                return Ok(false);
            }
        }
    }
    for refs in row.refs.chunk_by(|a, b| a.sample()[1] == b.sample()[1]) {
        for group in quote_groups(word, refs, row) {
            if group.checks(
                word,
                row,
                proofs,
                row.originals.as_deref().unwrap_or_default(),
            )? != (true, true)
            {
                return Ok(false);
            }
        }
    }
    Ok(true)
}

// endregion
// 先收集命中的少量证据，再让原文校对和出处归并并行。闭包不持有整份目录。
pub fn prepare_status<'a>(
    s: &'a Store,
    c: &Collections,
    rows: &[Value],
    expected: Option<&'a Path>,
) -> Result<impl FnOnce() -> Result<History> + 'a + use<'a>> {
    let tracked = decisions(s)?;
    let mut words = IndexSet::new();
    let mut normalized = HashSet::new();
    for item in obj(&tracked["incremental"])?.values() {
        if let Some(w) = item["word"].as_str() {
            if !item["answer"]["original"].is_null() {
                normalized.insert(spelling(w));
            }
            if retained(&item["answer"]) {
                words.insert(spelling(w));
            }
        }
    }
    for item in obj(&tracked["grouped"])?.values() {
        for k in obj(&item["decisions"])?.keys() {
            if let Some(w) = k.strip_prefix("usage:") {
                words.insert(spelling(w));
            }
        }
    }
    let mut absent = normalized.clone();
    for game in rows {
        let word = spelling(string(&game[0])?);
        absent.remove(&word);
        // 正频率的游戏词必须有原文义项凭证。历史纯例句凭证不证明完整原文已核齐。
        if !normalized.contains(&word) && arr(&game[3])?.iter().any(|m| m[1] != 0) {
            words.swap_remove(&word);
            continue;
        }
        if passed(&tracked, &game_usage(game)?) {
            words.insert(word);
        } else {
            words.swap_remove(&word);
        }
    }
    words.retain(|k| !absent.contains(k));
    let groups = query::exact(&words);
    let mut reports = query::gather(s, c, rows, &groups)?;
    Ok(move || {
        query::fill(s, &groups, true, &mut reports)?;
        // 其余证据未通过的词无需装入大批原文，不允许据此推断通过。
        reports.retain(|_, r| !r.refs.is_empty());
        query::originals(s, &mut reports, false)?;
        let mut result = BTreeMap::new();
        for (key, row) in &reports {
            let mut proofs = Proof::new(&tracked);
            if complete(key, row, &mut proofs)? {
                result.insert(key.clone(), proofs.digest()?);
            }
        }
        if let Some(file) = expected {
            let input: Value = serde_json::from_str(&read(file)?)?;
            ensure!(!obj(&input)?.is_empty(), "报告中没有待校验词条");
            for (word, entry) in obj(&input)? {
                ensure!(result.contains_key(word), "当前证据未通过校对 {word}");
                let records = reports[word].originals.as_deref().unwrap_or_default();
                if let Some(required) = entry["originals"].as_array() {
                    for v in required {
                        ensure!(
                            records.iter().any(|r| r["version"] == v["version"]),
                            "原文已变化 {word}/{}",
                            v["id"]
                        );
                    }
                }
            }
        }
        eprintln!("校对候选 {}，通过 {}", words.len(), result.len());
        History::updated(s, result)
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn evidence_changes_only_with_content() -> Result<()> {
        let mut r = json!([
            "test",
            "test",
            [[["gta"], "试验"]],
            [["gta", 3, 0, "对白", 1]],
            0
        ]);
        let before = game_usage(&r)?;
        r[3][0][1] = json!(5);
        r[3][0][2] = json!(4);
        assert_eq!(before, game_usage(&r)?);
        r[2][0][1] = json!("测试");
        assert_ne!(before, game_usage(&r)?);
        Ok(())
    }
    #[test]
    fn missing_evidence_reopens_feedback() -> Result<()> {
        let row = Report::default();
        assert!(!complete("test", &row, &mut Proof::new(&json!({})))?);
        assert!(!retained(
            &json!({"action":"retain","reason":"英文与简中均按记录 ID 命中同一本地来源配对。"})
        ));
        Ok(())
    }
    #[test]
    fn proof_depends_only_on_used_decisions() -> Result<()> {
        let a = json!({"action":"retain","reason":"甲"});
        let b = json!({"reason":"乙","action":"retain"});
        let tracked = json!({"incremental":{"a":{"answer":a,"identity":"id"},"b":{"answer":b}}});
        let mut first = Proof::new(&tracked);
        assert!(first.incremental("a"));
        assert!(!first.incremental("missing"));
        assert!(first.accept("group", "translation", &b));
        let mut other = Proof::new(&tracked);
        assert!(other.accept(
            "group",
            "translation",
            &json!({"action":"retain","reason":"乙"})
        ));
        assert!(other.incremental("a") && other.incremental("a"));
        assert_eq!(first.digest()?, other.digest()?);
        let mut changed = Proof::new(&tracked);
        assert!(changed.incremental("a") && changed.accept("group", "translation", &a));
        assert_ne!(changed.digest()?, first.digest()?);
        Ok(())
    }
}
