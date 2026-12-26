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
use indexmap::{IndexMap, IndexSet};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    path::Path,
};

pub mod batch;
mod storage;
pub(crate) use storage::{compact, decision_file};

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
fn proof_part(key: &str, field: &str, answer: &Value) -> String {
    let mut part = json!([key, field, answer]);
    part.sort_all_objects();
    hash(&part.to_string())
}

// 只读时逐项校验，取批仅保留通过键，验收另算每条凭证的摘要。登记仍保留完整原文。
struct DecisionIndex {
    approved: HashMap<String, Option<String>>,
    grouped: Value,
    words: IndexSet<String>,
    originals: HashSet<String>,
    proofs: bool,
}
#[derive(Clone, Copy)]
enum Decisions<'a> {
    Full(&'a Value),
    Indexed(&'a DecisionIndex),
}
impl<'a> From<&'a Value> for Decisions<'a> {
    fn from(data: &'a Value) -> Self {
        Self::Full(data)
    }
}
impl<'a> Decisions<'a> {
    fn passed(self, key: &str) -> bool {
        match self {
            Self::Full(data) => passed(data, key),
            Self::Indexed(index) => index.approved.contains_key(key),
        }
    }
    fn grouped(self) -> &'a Value {
        match self {
            Self::Full(data) => &data["grouped"],
            Self::Indexed(index) => &index.grouped,
        }
    }
}
// 只绑定本词实际用到的通过结论。遍历顺序、重复引用、其他词的校对都不改变摘要。
struct Proof<'a> {
    tracked: Decisions<'a>,
    parts: BTreeSet<String>,
}
impl<'a> Proof<'a> {
    fn new(tracked: impl Into<Decisions<'a>>) -> Self {
        Self {
            tracked: tracked.into(),
            parts: BTreeSet::new(),
        }
    }
    fn accept(&mut self, key: &str, field: &str, answer: &Value) -> bool {
        if !retained(answer) {
            return false;
        }
        self.parts.insert(proof_part(key, field, answer));
        true
    }
    fn incremental(&mut self, key: &str) -> bool {
        match self.tracked {
            Decisions::Full(data) => {
                let item = &data["incremental"][key];
                self.accept(
                    key,
                    item["identity"].as_str().unwrap_or_default(),
                    &item["answer"],
                )
            }
            Decisions::Indexed(index) => {
                let Some(part) = index.approved.get(key) else {
                    return false;
                };
                if let Some(part) = part {
                    self.parts.insert(part.clone());
                }
                true
            }
        }
    }
    fn digest(&self) -> Result<String> {
        ensure!(
            !matches!(self.tracked, Decisions::Indexed(index) if !index.proofs),
            "取批不能生成整词凭证"
        );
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
fn check_decision(key: &str, identity: &Value, answer: &Value) -> Result<()> {
    ensure!(
        valid_digest(key) && valid_digest(string(identity)?) && answer.is_object(),
        "无效校对记录 {key}"
    );
    Ok(())
}
fn check_groups(grouped: &Value) -> Result<()> {
    for (key, item) in obj(grouped)? {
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
    Ok(())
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
// 简中原样保留的代号、账号等靠专门的中文说明判定。普通校注不能替代译文。
fn review_text<'a>(zh: &'a Value, note: &'a Value) -> &'a str {
    let text = query::effective(zh, note);
    if note[0] == "本站中文说明" && !chinese(text) {
        note[1].as_str().unwrap_or_default()
    } else {
        text
    }
}
fn translated_example(r: &Reference) -> bool {
    let q = r.sample();
    q[1].as_str().is_some_and(|s| !s.trim().is_empty()) && chinese(review_text(&q[2], &r.note()))
}
// 只在完整原句、有效译文及唯一出处均相同的情况下复用原文凭证。
fn matches_original(r: &Reference, rec: &Value) -> bool {
    let Some((project, id)) = r.game_locator() else {
        return false;
    };
    let q = r.sample();
    let source_note = query::note(&rec["note"], &Value::Null);
    let note = r.note();
    rec["project"] == project
        && rec["id"] == id
        && rec["en"] == q[1]
        && translated_original(rec)
        && query::effective(&rec["zh"], &source_note) == query::effective(&q[2], &note)
        && review_text(&rec["zh"], &source_note) == review_text(&q[2], &note)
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
    if !translated_example(r) {
        return Ok((false, false));
    }
    let en = string(&q[1])?;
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
    let decisions = &proofs.tracked.grouped()[&group]["decisions"];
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
    let mut tracked = DecisionIndex::load(s, &s.text(DECISIONS)?, true)?;
    let mut words = std::mem::take(&mut tracked.words);
    let normalized = std::mem::take(&mut tracked.originals);
    for item in obj(&tracked.grouped)?.values() {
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
        if tracked.approved.contains_key(&game_usage(game)?) {
            words.insert(word);
        } else {
            words.swap_remove(&word);
        }
    }
    words.retain(|k| !absent.contains(k));
    let groups = query::exact(&words);
    let mut reports = query::gather(s, c, rows, &groups)?;
    Ok(move || {
        query::fill(s, &groups, query::EvidenceMode::Verify, &mut reports)?;
        let mut result = BTreeMap::new();
        for (key, row) in &reports {
            let mut proofs = Proof::new(Decisions::Indexed(&tracked));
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
    fn read_index_matches_full_proofs_and_rejects_bad_records() -> Result<()> {
        let key = "a".repeat(64);
        let old = "b".repeat(64);
        let mut data = json!({"version":1, "grouped":{}, "incremental":{}});
        data["incremental"][&key] = json!({"word":"Wind","identity":old,"answer":{
            "reason":"已核","action":"retain","original":{"project":"game","id":"1"}
        }});
        data["incremental"][&old] = json!({"identity":key,"answer":{
            "action":"retain","reason":"英文与简中均按记录 ID 命中同一本地来源配对。"
        }});
        let raw = data.to_string();
        let mut full = Proof::new(&data);
        assert!(full.incremental(&key));
        for proofs in [true, false] {
            let index = DecisionIndex::parse(&raw, proofs, |_| unreachable!())?;
            let mut view = Proof::new(Decisions::Indexed(&index));
            assert!(view.incremental(&key));
            assert!(!view.incremental(&old) && !view.incremental("missing"));
            assert_eq!(index.words.contains("wind"), proofs);
            assert_eq!(index.originals.contains("wind"), proofs);
            if proofs {
                assert_eq!(view.digest()?, full.digest()?);
            } else {
                assert!(view.digest().is_err());
            }
        }
        for field in ["identity", "answer"] {
            let mut invalid = data.clone();
            invalid["incremental"][&old][field] = Value::Null;
            let raw = invalid.to_string();
            assert!(DecisionIndex::parse(&raw, false, |_| unreachable!()).is_err());
            assert!(DecisionIndex::parse(&raw, true, |_| unreachable!()).is_err());
        }
        Ok(())
    }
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
