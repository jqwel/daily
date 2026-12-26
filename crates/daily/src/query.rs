//! 查词和校对使用同一个词库版本，按需展开原句和出处，避免复制整份例句库。
use crate::{
    collect::{Collections, hash},
    library,
    shards::bucket,
    sources::{self, Reader},
    spelling,
    store::*,
    tokens,
};
use anyhow::{Context, Result, ensure};
use indexmap::{IndexMap, IndexSet};
use rayon::prelude::*;
use regex::Regex;
use serde_json::value::RawValue;
use serde_json::{Value, json};
use std::{
    collections::{BTreeSet, HashMap, HashSet},
    sync::LazyLock,
};

#[derive(Default)]
pub struct Report {
    pub projects: Vec<Value>,
    pub games: Vec<Value>,
    pub refs: Vec<Reference>,
    pub originals: Option<Vec<Value>>,
    // 其他词条例句的完整来源只供校对匹配，不能计入当前词的收录作品、词频和原文清单。
    pub example_originals: Vec<Value>,
    pub counts: Value,
    pub missing: bool,
}
#[derive(Clone)]
pub struct Reference {
    pub key: Option<String>,
    pub value: Value,
    pub sources: Vec<Value>,
}
impl Reference {
    pub fn game_locator(&self) -> Option<(&str, &str)> {
        let [src] = self.sources.as_slice() else {
            return None;
        };
        let project = src["project"].as_str()?;
        let [owner] = self.value[0].as_array()?.as_slice() else {
            return None;
        };
        (owner == project && src["role"] != "authored" && src["collection"].is_null())
            .then_some((project, src["recordId"].as_str()?))
    }
    pub fn sample(&self) -> &Value {
        if self.value[0].is_array() {
            &self.value[1]
        } else {
            &self.value
        }
    }
    pub fn owners(&self) -> Vec<Value> {
        self.value[0].as_array().cloned().unwrap_or_default()
    }
    pub fn note(&self) -> Value {
        if self.value[0].is_array() {
            let q = self.sample();
            let local = note(&q[5], &q[4]);
            // 保留游戏简中的外文原样，另把专名说明纳入校对版本。
            if local.is_null()
                && !sources::chinese(q[2].as_str().unwrap_or_default())
                && let Some(text) = q[4][2].as_str().filter(|s| !s.is_empty())
                && self.game_locator().is_some_and(|(p, _)| p == "gta")
            {
                return json!(["本站中文说明", text]);
            }
            local
        } else {
            Value::Null
        }
    }
    fn example(&self) -> Value {
        let q = self.sample();
        let local = self.note();
        let translation = effective(&q[2], &local);
        let mut entry = json!({"owners":if self.value[0].is_array(){self.value[0].clone()}else{json!([q[0]])},"translation":translation,"sources":self.sources});
        // 仅给查词报告补充可修订范围，校对凭证中的原始来源与定位保持不变。
        if self.value[0].is_array() && q[3].is_array() && !q[3][0].is_null() {
            entry["siteTranslation"] =
                json!(crate::example_texts::site_translation(&q[3]) == Some(true));
        }
        if self.value[0].is_array()
            && let Some(text) = q[4][2]
                .as_str()
                .filter(|s| !s.trim().is_empty())
                // 本地校注与原译分列。已作为有效译文展示的本站校译不再重复。
                .or_else(|| {
                    local[1]
                        .as_str()
                        .filter(|s| !s.trim().is_empty() && *s != translation)
                })
        {
            entry["note"] = json!(text);
        }
        entry
    }
}
#[test]
fn query_preserves_local_context_alongside_original_translation() {
    let mut r = Reference {
        key: None,
        value: json!([
            ["disco-elysium"],
            [
                "游戏原文 · 游戏简中",
                "A head start.",
                "开端。",
                null,
                null,
                ["本站校注", "此处指抢占先机。"]
            ]
        ]),
        sources: vec![],
    };
    assert_eq!(r.example()["translation"], "开端。");
    assert_eq!(r.example()["note"], "此处指抢占先机。");
    r.value[1][5] = json!(["本站校译", "领先优势。"]);
    assert_eq!(r.example()["translation"], "领先优势。");
    assert!(r.example().get("note").is_none());
    for note in [
        json!(["本站校注", "  "]),
        json!(["本站校注", "开端。"]),
        Value::Null,
    ] {
        r.value[1][5] = note;
        assert!(r.example().get("note").is_none());
    }
}
#[test]
fn query_distinguishes_site_translations_from_credited_examples() {
    let mut r = Reference {
        key: None,
        value: json!([["gta", "the-sims"], ["用法例句", "Test.", "测试。", null]]),
        sources: vec![json!({"collection":"Tatoeba","recordId":7})],
    };
    assert!(r.example().get("siteTranslation").is_none());
    for (credit, expected) in [
        (json!([7, "a", 0]), true),
        (json!([7, "a", 1]), true),
        (json!([7, "a", null]), false),
        (json!([7, "a", 1, 8, "b"]), false),
        (json!([7, "a", 0, null, "", 0]), true),
        (json!([7, "a", 0, null, null, null]), true),
        (json!([7, "a", 0, 8, "", 0]), false),
        (json!([7, "a", 0, null, "b", 0]), false),
        (json!([7, "a", 0, null]), false),
    ] {
        r.value[1][3] = credit;
        let item = r.example();
        assert_eq!(item["siteTranslation"], expected);
        assert_eq!(item["sources"], json!(r.sources));
    }
}
#[test]
fn gta_supplement_is_visible_without_replacing_the_translation() {
    let mut r = Reference {
        key: None,
        value: json!([
            ["gta"],
            [
                "游戏原文 · 游戏简中",
                "en",
                "原译",
                null,
                ["key", ["id", 0], "说明"]
            ]
        ]),
        sources: vec![],
    };
    assert_eq!(r.example()["translation"], "原译");
    assert_eq!(r.example()["note"], "说明");
    r.value[1][4][2] = json!("本站校译：新译");
    assert_eq!(r.example()["translation"], "新译");
    r.value[1][4][2] = Value::Null;
    assert!(r.example().get("note").is_none());
}
pub fn note(local: &Value, external: &Value) -> Value {
    let editorial = external[2].as_str().or_else(|| {
        if local[0] == "本站中文说明" {
            local[1].as_str()
        } else {
            None
        }
    });
    if let Some(v) = editorial.and_then(|t| t.strip_prefix("本站校译：")) {
        json!(["本站校译", v])
    } else {
        local.clone()
    }
}
pub fn effective<'a>(zh: &'a Value, note: &'a Value) -> &'a str {
    if note[0].as_str().is_some_and(|s| s.contains('译')) {
        note[1].as_str().unwrap_or_default()
    } else {
        zh.as_str().unwrap_or_default()
    }
}
pub fn keys(word: &str) -> IndexSet<&str> {
    std::iter::once(word)
        .chain(word.split([' ', '-']).filter(|s| !s.is_empty()))
        .collect()
}

// region:Families
pub fn families(c: &Collections, rows: &[Value]) -> Result<BTreeSet<(String, String, String)>> {
    let mut links = BTreeSet::new();
    for (id, entries) in &c.rows {
        for r in entries {
            if let Some(head) = r.last().and_then(|v| v["lemma"].as_str()) {
                let form = spelling(string(&r[0])?);
                let head = spelling(head);
                if head != form {
                    links.insert((head, form, id.clone()));
                }
            }
        }
    }
    // 仅允许明确的词性缩写前缀，避免把释义正文里的举例当成词形关系。
    static INFLECTION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^(?:(?:n|v|vt|vi|a|adj|adv|pron)\.\s+)?([a-zA-Z][a-zA-Z'’-]*(?: [a-zA-Z][a-zA-Z'’-]*)*)\s*的(?:复数(?:[或和、]第三人称单数)?|第三人称单数|(?:单数|复数|一般)?过去[式时](?:[或与和及、]过去分词(?:形式)?)?|过去分词|现在分词(?:[或与和及、]动名词)?|进行形式|动名词|比较级|最高级|一般现在时|现在时形式|现在时复数)",
    ).unwrap()
    });
    for r in rows {
        for sense in arr(&r[2])? {
            for m in string(&sense[1])?.split(" / ").flat_map(|part| {
                // 括号内单独检查词形标签，闭括号后的释义仍可能含有完整的词形说明。
                let mut parts = part.split('（');
                let first = parts.next().unwrap_or_default();
                let clauses = std::iter::once(first)
                    .chain(
                        parts
                            .clone()
                            .filter_map(|p| p.split_once('）').map(|(_, text)| text)),
                    )
                    .flat_map(|text| text.split(['，', '。', '；']));
                let explicit = clauses.enumerate().filter_map(|(index, p)| {
                    let label = p.trim();
                    // 保留开头的英文词性标注。其余关系须占满整个分句，排除举例或否定说明。
                    if index == 0
                        && let Some(m) = INFLECTION.captures(label)
                    {
                        return Some(m);
                    }
                    let label = label
                        .strip_prefix("也作 ")
                        .or_else(|| label.strip_prefix("亦为 "))
                        .or_else(|| label.strip_prefix("也是 "))
                        .or_else(|| label.strip_prefix("是 "))
                        .unwrap_or(label);
                    let label = label
                        .strip_prefix("动词 ")
                        .or_else(|| label.strip_prefix("名词 "))
                        .unwrap_or(label);
                    let m = INFLECTION.captures(label)?;
                    let tail = &label[m.get(0)?.end()..];
                    tail.is_empty().then_some(m)
                });
                explicit.chain(parts.filter_map(|p| {
                    let (label, _) = p.split_once('）')?;
                    let label = label.trim();
                    let m = INFLECTION.captures(label)?;
                    let tail = &label[m.get(0)?.end()..];
                    (tail.is_empty() || tail.starts_with(['、', '，'])).then_some(m)
                }))
            }) {
                let head = spelling(&m[1]);
                let form = spelling(string(&r[0])?);
                if form != head {
                    for id in arr(&sense[0])? {
                        links.insert((head.clone(), form.clone(), string(id)?.into()));
                    }
                }
            }
        }
    }
    Ok(links)
}
// 只展开直接原形及其屈折词。原形和边沿用原表的字典序，保留同一词形的多个来源。
pub struct FamilyIndex<'a> {
    roots: HashMap<&'a str, Vec<&'a str>>,
    children: HashMap<&'a str, Vec<(&'a str, &'a str)>>,
}
impl<'a> FamilyIndex<'a> {
    pub fn new(links: &'a Families) -> Self {
        let mut index = Self {
            roots: HashMap::new(),
            children: HashMap::new(),
        };
        for (lemma, form, project) in links {
            index.roots.entry(form).or_default().push(lemma);
            index
                .children
                .entry(lemma)
                .or_default()
                .push((form, project));
        }
        index
    }
    fn edges(&self, word: &str) -> impl Iterator<Item = (&'a str, &'a str, &'a str)> {
        let mut roots = self.roots.get(word).cloned().unwrap_or_default();
        if let Some((&head, _)) = self.children.get_key_value(word) {
            roots.push(head);
            roots.sort_unstable();
        }
        roots.dedup();
        roots.into_iter().flat_map(|root| {
            self.children[root]
                .iter()
                .map(move |&(form, project)| (root, form, project))
        })
    }
    pub fn forms(&self, word: &str) -> IndexSet<&'a str> {
        self.edges(word)
            .flat_map(|(root, form, _)| [root, form])
            .filter(|&k| k != word)
            .collect()
    }
    fn family(&self, word: &str) -> Value {
        let matches = self
            .edges(word)
            .map(|(lemma, form, project)| json!({"form":form,"lemma":lemma,"project":project}))
            .collect::<Vec<_>>();
        json!({"forms":self.forms(word),"links":matches,"parts":keys(word).into_iter().skip(1).collect::<Vec<_>>()})
    }
}
#[cfg(test)]
fn family(links: &Families, word: &str) -> Value {
    FamilyIndex::new(links).family(word)
}
fn project(id: &str, row: &[Value], inline: Option<&Vec<Value>>) -> Result<Value> {
    let word = string(&row[0])?;
    let href = row.get(1).and_then(Value::as_str);
    let text = row
        .iter()
        .skip(if href.is_some() { 2 } else { 1 })
        .filter_map(Value::as_str)
        .collect::<Vec<_>>();
    let mut value = json!({"project":id,"word":word,"href":href,"text":text});
    if let Some(inline) = inline {
        value["inline"] = Value::Array(inline.clone());
    }
    if let Some(meta) = row.iter().find(|v| v["reviewId"].is_string()) {
        value["ipa"] = meta["ipa"].clone();
        value["reviewId"] = meta["reviewId"].clone();
    }
    Ok(value)
}
fn inline_entries(html: &str) -> HashMap<String, Vec<Value>> {
    static TAG: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"<[^<>]+\bdata-word="[^"]+"[^<>]*>"#).unwrap());
    static ATTR: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r#"\b(data-[\w-]+)="([^"]*)""#).unwrap());
    let mut entries = HashMap::<String, Vec<Value>>::new();
    for tag in TAG.find_iter(html) {
        let attrs = ATTR
            .captures_iter(tag.as_str())
            .map(|m| (m[1].to_string(), m[2].to_string()))
            .collect::<HashMap<_, _>>();
        if let Some(word) = attrs.get("data-word") {
            let inline = entries.entry(spelling(word)).or_default();
            inline.push(json!({"id":attrs.get("data-review-id"),"ipa":attrs.get("data-ipa"),"meaning":attrs.get("data-meaning"),"category":attrs.get("data-category")}));
        }
    }
    for inline in entries.values_mut() {
        inline.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
    }
    entries
}

// endregion
// region:Evidence
fn raw_rows<T: serde::de::DeserializeOwned>(s: &Store, dir: &str, name: &str) -> Result<T> {
    let text = crate::shards::read(&s.root, &s.folders, dir, name)?;
    serde_json::from_str(crate::shards::payload(&text)?).with_context(|| format!("{dir}/{name}"))
}
fn bindings(row: &Value) -> Result<&[Value]> {
    if row[0].is_array() {
        arr(row)
    } else {
        Ok(std::slice::from_ref(row))
    }
}
#[derive(Default)]
struct ExamplePlan {
    ids: HashMap<String, Vec<usize>>,
    rows: HashMap<usize, Value>,
}
impl ExamplePlan {
    // 同一例句可能被多个词形命中。按页取一次定位，按原有词序和句序展开。
    fn load(db: &mut Evidence<'_>, groups: &Forms) -> Result<Self> {
        let mut ids = HashMap::new();
        let mut pages = HashMap::<usize, HashSet<usize>>::new();
        for word in groups.values().flatten() {
            if ids.contains_key(word) {
                continue;
            }
            let matches = db.matching_ids(word)?;
            for &id in &matches {
                pages.entry(id / 1024).or_default().insert(id);
            }
            ids.insert(word.clone(), matches);
        }
        db.words = HashMap::new();
        let s = db.s;
        let rows = pages
            .into_par_iter()
            .map(|(page, wanted)| -> Result<_> {
                let text =
                    crate::shards::read(&s.root, &s.folders, EX, &format!("sentences-{page}.js"))?;
                let rows: Vec<&RawValue> = serde_json::from_str(crate::shards::payload(&text)?)?;
                wanted
                    .into_iter()
                    .map(|id| {
                        let row = rows.get(id % 1024).context("例句编号越界")?;
                        Ok((id, serde_json::from_str(row.get())?))
                    })
                    .collect::<Result<Vec<_>>>()
            })
            .collect::<Result<Vec<_>>>()?
            .into_iter()
            .flatten()
            .collect();
        Ok(Self { ids, rows })
    }
}
pub struct Evidence<'a> {
    pub s: &'a Store,
    // 仅解析请求命中的详情和句子。保留原始分片中的行，避免一次查词构造数万条无关记录。
    defs: HashMap<usize, HashMap<String, Box<RawValue>>>,
    decoded: HashMap<String, Value>,
    samples: crate::definitions::Cache,
    words: HashMap<usize, HashMap<String, Vec<usize>>>,
    sentences: HashMap<usize, Vec<Box<RawValue>>>,
    pairs: Option<Value>,
    authored: HashMap<String, HashMap<String, Value>>,
}
impl<'a> Evidence<'a> {
    pub fn new(s: &'a Store) -> Self {
        Self {
            s,
            defs: HashMap::new(),
            decoded: HashMap::new(),
            samples: Default::default(),
            words: HashMap::new(),
            sentences: HashMap::new(),
            pairs: None,
            authored: HashMap::new(),
        }
    }
    // 报告生成时按分片并行读取会用到的词条。限量取批仍按访问顺序懒加载。
    fn preload(&mut self, keys: &HashSet<String>, plan: &ExamplePlan) -> Result<()> {
        let n = num(&self.s.counts["definitions"])?;
        let mut wanted = keys.iter().map(String::as_str).collect::<HashSet<_>>();
        for row in plan.rows.values() {
            for v in bindings(row)? {
                if arr(v)?.len() == 2 {
                    wanted.insert(string(&v[0])?);
                }
            }
        }
        let parts = wanted
            .iter()
            .map(|key| bucket(key, n))
            .collect::<HashSet<_>>();
        let s = self.s;
        let chunks = parts
            .into_par_iter()
            .map(|i| -> Result<_> {
                let text = crate::shards::read(&s.root, &s.folders, DEF, &format!("{i}.js"))?;
                let rows: HashMap<String, &RawValue> =
                    serde_json::from_str(crate::shards::payload(&text)?)?;
                let mut selected = HashMap::new();
                let mut links = Vec::new();
                for (key, raw) in rows {
                    if !wanted.contains(key.as_str()) {
                        continue;
                    }
                    let def: Value = serde_json::from_str(raw.get())?;
                    for item in arr(&def[1])? {
                        if let Some((id, rid)) = crate::definitions::sample_source(item, &def[3])? {
                            links.push((id.to_owned(), rid.to_owned()));
                        }
                    }
                    selected.insert(key, raw.to_owned());
                }
                Ok((i, selected, links))
            })
            .collect::<Result<Vec<_>>>()?;
        let mut requests = crate::definitions::Requests::default();
        for (i, rows, links) in chunks {
            self.defs.insert(i, rows);
            for (id, rid) in links {
                requests.sample(&id, &rid);
            }
        }
        self.samples = crate::definitions::Cache::preload(s, requests)?;
        Ok(())
    }
    // 例句展开后，仅原文和查询结果还会用到词头详情。
    fn finish_examples(&mut self, keys: &HashSet<String>) {
        self.words = HashMap::new();
        self.sentences = HashMap::new();
        self.pairs = None;
        self.authored = HashMap::new();
        self.decoded.retain(|key, _| keys.contains(key));
        for rows in self.defs.values_mut() {
            rows.retain(|key, _| keys.contains(key));
        }
    }
    pub fn definition(&mut self, key: &str) -> Result<&Value> {
        let i = bucket(key, num(&self.s.counts["definitions"])?);
        if !self.decoded.contains_key(key) {
            if let std::collections::hash_map::Entry::Vacant(e) = self.defs.entry(i) {
                e.insert(raw_rows(self.s, DEF, &format!("{i}.js"))?);
            }
            let row = self.defs[&i]
                .get(key)
                .with_context(|| format!("缺少词典详情 {key}"))?;
            if self.decoded.len() >= 512 {
                self.decoded.clear();
            }
            let mut definition = serde_json::from_str(row.get())?;
            self.samples.restore(self.s, key, &mut definition)?;
            self.decoded.insert(key.to_owned(), definition);
        }
        Ok(&self.decoded[key])
    }
    fn postings(&mut self, key: &str) -> Result<Vec<usize>> {
        let i = bucket(key, num(&self.s.counts["examples"])?);
        if let std::collections::hash_map::Entry::Vacant(e) = self.words.entry(i) {
            e.insert(raw_rows(self.s, EX, &format!("words-{i}.js"))?);
        }
        let mut ids = Vec::new();
        let mut n = 0usize;
        if let Some(list) = self.words[&i].get(key) {
            for &delta in list {
                n = n.checked_add(delta).context("例句编号越界")?;
                ids.push(n);
            }
        }
        Ok(ids)
    }
    fn matching_ids(&mut self, word: &str) -> Result<Vec<usize>> {
        if !word.contains(' ') {
            return self.postings(word);
        }
        let mut postings = tokens::words(word)
            .iter()
            .map(|k| self.postings(k))
            .collect::<Result<Vec<_>>>()?;
        postings.sort_by_key(Vec::len);
        let mut lists = postings.into_iter();
        let mut first = lists.next().unwrap_or_default();
        first.retain(|n| lists.as_slice().iter().all(|p| p.binary_search(n).is_ok()));
        Ok(first)
    }
    fn sentence(&mut self, id: usize) -> Result<Value> {
        let page = id / 1024;
        if let std::collections::hash_map::Entry::Vacant(e) = self.sentences.entry(page) {
            e.insert(raw_rows(self.s, EX, &format!("sentences-{page}.js"))?);
        }
        let raw = self.sentences[&page]
            .get(id % 1024)
            .context("例句编号越界")?;
        Ok(serde_json::from_str(raw.get())?)
    }
    fn reference(&mut self, v: &Value) -> Result<Reference> {
        if arr(v)?.len() != 2 {
            return Ok(Reference {
                key: None,
                value: v.clone(),
                sources: vec![json!({"sourcePath":v[3],"recordId":v[4]})],
            });
        }
        let key = string(&v[0])?;
        let def = self.definition(key)?;
        let pos = num(&def[5][string(&v[1])?])?;
        let value = def[1][pos].clone();
        let mut sources = Vec::new();
        for owner in arr(&value[0])? {
            let id = string(owner)?;
            if id == "gta" {
                if !value[1][4][1][0].is_null() {
                    sources.push(json!({"project":"gta","sourcePath":"games/gta-vi/lexicon/extra-examples.js","recordId":value[1][4][1][0]}));
                }
                continue;
            }
            if let Some(rows) = def[3][id].as_array() {
                for r in rows {
                    if r[3] == pos {
                        sources.push(json!({"project":id,"recordId":r[0],"location":r[1]}));
                    }
                }
            }
        }
        let mut ordered = Vec::new();
        for owner in arr(&value[0])? {
            let id = string(owner)?;
            for mut src in sources.iter().filter(|v| v["project"] == id).cloned() {
                if src["sourcePath"].is_null() {
                    src = json!({"project":id,"sourcePath":self.s.profiles[id]["source"],"recordId":src["recordId"],"location":src["location"]});
                }
                ordered.push(src);
            }
            if value[1][0] == "本站例句"
                && let Some(path) = self.s.profiles[id]["authored"].as_str()
            {
                if !self.authored.contains_key(path) {
                    let data = self.s.json(path)?;
                    let mut table = HashMap::new();
                    for entry in arr(data.get("entries").unwrap_or(&data))? {
                        if let Some(record) = entry.get("exampleId").filter(|r| !r.is_null()) {
                            let name = entry["display"]
                                .as_str()
                                .or_else(|| entry["word"].as_str())
                                .context("例句缺少词形")?;
                            let key = json!([spelling(name), entry["example"][0]]).to_string();
                            ensure!(
                                table.insert(key, record.clone()).is_none(),
                                "重复例句 {record}"
                            );
                        }
                    }
                    self.authored.insert(path.into(), table);
                }
                if let Some(record) =
                    self.authored[path].get(&json!([key, value[1][1]]).to_string())
                {
                    ordered.push(
                        json!({"project":id,"sourcePath":path,"recordId":record,"role":"authored"}),
                    );
                }
            }
        }
        let mut sources = ordered;
        let owners = arr(&value[0])?;
        if value[1][3].is_array() && !value[1][3][0].is_null() {
            for (used, path) in [
                (
                    owners.iter().any(|v| v == "gta"),
                    "games/gta-vi/lexicon/example-translations.js",
                ),
                (
                    owners.iter().any(|v| v != "gta"),
                    "games/fieldbook/example-translations.json",
                ),
            ] {
                if used {
                    sources.push(
                        json!({"sourcePath":path,"recordId":value[1][3][0],"collection":"Tatoeba"}),
                    );
                }
            }
        }
        let mut reference = Reference {
            key: Some(key.into()),
            value,
            sources,
        };
        // 短语匹配需要完整英文，先还原独立存放的原句，再筛选并为命中项生成定位。
        self.restore_text(&mut reference)?;
        Ok(reference)
    }
    fn restore_text(&mut self, r: &mut Reference) -> Result<()> {
        if r.value[0].is_array()
            && r.value[1][1].is_null()
            && let Some(key) = r.value[1][4][0].as_str()
        {
            if self.pairs.is_none() {
                let file = format!("{GTA}/local-game-examples.js");
                self.pairs = Some(if self.s.root.join(&file).is_file() {
                    self.s.load(&file)?
                } else {
                    Value::Null
                });
            }
            let pair = &self.pairs.as_ref().unwrap()[key];
            if pair[0] == r.value[1][4][1][0] && pair[1].is_string() && pair[2].is_string() {
                r.value[1][1] = pair[1].clone();
                r.value[1][2] = pair[2].clone();
            }
        }
        Ok(())
    }
    fn add_locators(r: &mut Reference) {
        let en = r.sample()[1].as_str().unwrap_or_default();
        if !en.trim().is_empty() {
            let digest = hash(en);
            for src in &mut r.sources {
                let origin = src
                    .get("collection")
                    .or_else(|| src.get("project"))
                    .unwrap_or(&src["sourcePath"]);
                if !origin.is_null() && !src["recordId"].is_null() {
                    src["locator"] = json!(
                        json!([origin, crate::games::id_text(&src["recordId"]), digest])
                            .to_string()
                    );
                }
            }
        }
    }
    fn single(&mut self, key: &str) -> Result<Option<Reference>> {
        let file = format!(
            "{GTA}/occurrences/{}",
            crate::occurrences::file(self.s, key)
        );
        let data = self.s.load(&file)?;
        let mut offset = None;
        for (channel, encoded) in arr(&data[key])?.iter().enumerate() {
            if let Some(n) = crate::pages::offsets(string(encoded)?)?.first() {
                offset = Some((*n, channel));
            }
        }
        let Some((offset, channel)) = offset else {
            return Ok(None);
        };
        let page = offset / 65536;
        let file = format!("{GTA}/local-source/chunks/{page}.js");
        if !self.s.root.join(&file).is_file() {
            return Ok(None);
        }
        let local = self.s.load(&file)?;
        let index = self
            .s
            .load(&format!("{GTA}/source-index/chunks/{page}.js"))?;
        let p = &index[offset.to_string()];
        let pair = &local[offset.to_string()];
        if pair[0] != p[0] || p[2] != channel || !pair[1].is_string() {
            return Ok(None);
        }
        let value = json!([
            ["gta"],
            [
                "游戏原文 · 游戏简中",
                pair[1],
                pair[2],
                null,
                [key, [p[0], offset, p[1], p[3], p[4]], p[5]]
            ]
        ]);

        Ok(Some(Reference {
            key: Some(key.into()),
            value,
            sources: vec![
                json!({"project":"gta","sourcePath":self.s.profiles["gta"]["source"],"recordId":p[0]}),
            ],
        }))
    }
    fn examples(
        &mut self,
        plan: &ExamplePlan,
        head: &str,
        forms: &IndexSet<String>,
        existing: bool,
        row: &mut Report,
    ) -> Result<()> {
        let game = row.game(head).cloned();
        self.visit(plan, head, forms, existing, game.as_ref(), |refs| {
            row.refs.extend(refs);
            Ok(true)
        })
    }
    // 整份报告和限量校对使用相同的词形、定位和去重规则，返回 false 后不再展开后续例句。
    pub fn visit_examples(
        &mut self,
        head: &str,
        game: Option<&Value>,
        visit: impl FnMut(Vec<Reference>) -> Result<bool>,
    ) -> Result<()> {
        self.visit(
            &ExamplePlan::default(),
            head,
            &IndexSet::from([head.to_owned()]),
            true,
            game,
            visit,
        )
    }
    fn visit(
        &mut self,
        plan: &ExamplePlan,
        head: &str,
        forms: &IndexSet<String>,
        existing: bool,
        game: Option<&Value>,
        mut visit: impl FnMut(Vec<Reference>) -> Result<bool>,
    ) -> Result<()> {
        let mut replacement = None;
        if existing
            && let Some(game) = game
            && let Some(m) = arr(&game[3])?.iter().find(|m| m[0] == "gta" && m[1] == 1)
            && let Some(mut single) = self.single(m[5].as_str().unwrap_or(head))?
        {
            single.key = Some(head.into());
            replacement = Some(single);
        }
        let mut seen = HashSet::new();
        for word in forms {
            let phrase = word.contains(' ');
            let lazy;
            let ids = match plan.ids.get(word) {
                Some(ids) => ids,
                None => {
                    lazy = self.matching_ids(word)?;
                    &lazy
                }
            };
            let re = if phrase {
                Some(Regex::new(&format!(
                    r"(?:^|[^\p{{L}}\p{{N}}]){}(?:$|[^\p{{L}}\p{{N}}])",
                    regex::escape(word)
                ))?)
            } else {
                None
            };
            for &id in ids {
                if seen.contains(&id) {
                    continue;
                }
                let lazy;
                let row = match plan.rows.get(&id) {
                    Some(row) => row,
                    None => {
                        lazy = self.sentence(id)?;
                        &lazy
                    }
                };
                let mut refs = bindings(row)?
                    .iter()
                    .map(|v| self.reference(v))
                    .collect::<Result<Vec<_>>>()?;
                if re.as_ref().is_none_or(|re| {
                    refs.iter().any(|r| {
                        r.sample()[1]
                            .as_str()
                            .is_some_and(|en| re.is_match(&spelling(en)))
                    })
                }) {
                    for r in &mut refs {
                        if let Some(single) = &replacement
                            && r.sources.iter().any(|s| {
                                s["project"] == "gta"
                                    && s["recordId"] == single.sources[0]["recordId"]
                            })
                        {
                            *r = replacement.take().expect("已匹配单条出处");
                        }
                        Self::add_locators(r);
                    }
                    if !visit(refs)? {
                        return Ok(());
                    }
                    seen.insert(id);
                }
            }
        }
        if let Some(mut single) = replacement {
            Self::add_locators(&mut single);
            visit(vec![single])?;
        }
        Ok(())
    }
}
// endregion

// region:Query
impl Report {
    pub fn game(&self, word: &str) -> Option<&Value> {
        self.games
            .iter()
            .find(|r| r[0].as_str().is_some_and(|w| spelling(w) == word))
    }
}
pub fn exact(words: &IndexSet<String>) -> Forms {
    words
        .iter()
        .map(|w| (w.clone(), IndexSet::from([w.clone()])))
        .collect()
}
pub type Forms = IndexMap<String, IndexSet<String>>;
pub fn gather(
    s: &Store,
    c: &Collections,
    rows: &[Value],
    groups: &Forms,
) -> Result<HashMap<String, Report>> {
    let mut out = groups
        .keys()
        .map(|w| (w.clone(), Report::default()))
        .collect::<HashMap<_, _>>();
    let mut index = HashMap::<&str, Vec<&str>>::new();
    for (word, forms) in groups {
        for form in forms {
            index.entry(form).or_default().push(word);
        }
    }
    let matches = |key: &str| {
        std::iter::once(key)
            .chain(
                key.split([' ', '-'])
                    .filter(|part| part.len() < key.len() && !part.is_empty()),
            )
            .flat_map(|k| index.get(k).into_iter().flatten().copied())
            .collect::<IndexSet<_>>()
    };
    for (id, entries) in &c.rows {
        if id == "examples" {
            continue;
        }
        let mut inline = None;
        for r in entries {
            let word = spelling(string(&r[0])?);
            let targets = matches(&word);
            if targets.is_empty() {
                continue;
            }
            if id.ends_with(".html") && inline.is_none() {
                inline = Some(inline_entries(&s.text(id)?));
            }
            let entry = project(id, r, inline.as_ref().and_then(|items| items.get(&word)))?;
            let mut targets = targets.into_iter();
            if let Some(last) = targets.next_back() {
                for k in targets {
                    out.get_mut(k).unwrap().projects.push(entry.clone());
                }
                out.get_mut(last).unwrap().projects.push(entry);
            }
        }
    }
    for r in rows {
        let key = spelling(string(&r[0])?);
        for k in matches(&key) {
            out.get_mut(k).unwrap().games.push(r.clone());
        }
    }
    Ok(out)
}
#[derive(Clone, Copy, PartialEq)]
#[repr(u8)]
pub enum EvidenceMode {
    Import = 1,
    Prepare,
    Verify,
    Query { originals: bool },
}
pub fn fill<'a>(
    s: &'a Store,
    groups: &Forms,
    mode: EvidenceMode,
    out: &mut HashMap<String, Report>,
) -> Result<Evidence<'a>> {
    let existing = mode != EvidenceMode::Import;
    let mut db = Evidence::new(s);
    let mut keys = HashSet::new();
    if matches!(mode, EvidenceMode::Query { .. }) {
        for game in out.values().flat_map(|r| &r.games) {
            keys.insert(spelling(string(&game[0])?));
        }
    } else if existing {
        keys.extend(
            out.iter()
                .filter(|(k, r)| r.game(k).is_some())
                .map(|(k, _)| k.clone()),
        );
    }
    let plan = ExamplePlan::load(&mut db, groups)?;
    db.preload(&keys, &plan)?;
    for (word, forms) in groups {
        db.examples(&plan, word, forms, existing, out.get_mut(word).unwrap())
            .with_context(|| word.clone())?;
    }
    drop(plan);
    db.finish_examples(&keys);
    // 缺少例句的词无法通过整词验收。生成报告仍须返回它的全部出处。
    if mode == EvidenceMode::Verify {
        out.retain(|_, r| !r.refs.is_empty());
    }
    if !matches!(
        mode,
        EvidenceMode::Import | EvidenceMode::Query { originals: false }
    ) {
        originals(&mut db, out, mode)?;
    }
    Ok(db)
}

fn originals(
    evidence: &mut Evidence<'_>,
    reports: &mut HashMap<String, Report>,
    mode: EvidenceMode,
) -> Result<()> {
    let strict = mode != EvidenceMode::Verify;
    let s = evidence.s;
    let mut items = HashMap::<String, Vec<(String, Value, Value)>>::new();
    let mut examples =
        HashMap::<String, std::collections::BTreeMap<String, BTreeSet<String>>>::new();
    for (word, row) in reports.iter_mut() {
        if let Some(game) = row.game(word) {
            if !strict {
                for (project, id) in row.refs.iter().filter_map(Reference::game_locator) {
                    if s.active(project) && s.profiles[project]["fieldbookNotes"] == true {
                        examples
                            .entry(project.to_owned())
                            .or_default()
                            .entry(word.clone())
                            .or_default()
                            .insert(id.to_owned());
                    }
                }
            }
            for m in arr(&game[3])? {
                let id = string(&m[0])?;
                if m[1] == 0 && evidence.definition(word)?[4][id][1] == 0 {
                    continue;
                }
                items.entry(id.to_owned()).or_default().push((
                    word.clone(),
                    game.clone(),
                    m.clone(),
                ));
            }
            row.originals = Some(vec![]);
            row.counts = json!({});
        }
    }
    for id in obj(&s.profiles)?.keys() {
        let entries = items.remove(id).unwrap_or_default();
        let mut extra = examples.remove(id).unwrap_or_default();
        if entries.is_empty() && extra.is_empty() {
            continue;
        }
        let reader = Reader::open(s, id);
        let mut reader = match reader {
            Ok(v) => v,
            Err(e) if !strict => {
                eprintln!("{id} 缺少可核验原文 {e}");
                for (key, _, _) in entries {
                    reports.get_mut(&key).unwrap().missing = true;
                }
                continue;
            }
            Err(e) => return Err(e),
        };
        reader.select(
            s,
            id,
            entries.iter().map(|(_, game, m)| (game, m)),
            extra.values().flatten(),
        )?;
        for (key, game, m) in entries {
            let rows = reader.resolve(s, &game, &m, evidence.definition(&key)?);
            let r = reports.get_mut(&key).unwrap();
            match rows {
                Ok(rows) => {
                    let distinct = sources::distinct(id, &rows)?;
                    if let Some(ids) = extra.get_mut(&key) {
                        for rec in &distinct {
                            ids.remove(string(&rec["id"])?);
                            if ids.is_empty() {
                                break;
                            }
                        }
                    }
                    r.counts[id] = json!({"total":rows.len(),"distinct":distinct.len()});
                    r.originals.as_mut().unwrap().extend(distinct);
                }
                Err(_) if !strict => r.missing = true,
                Err(e) => return Err(e),
            }
        }
        if matches!(mode, EvidenceMode::Query { .. }) && id == "gta" {
            let offsets = reader.gta_offsets()?;
            for row in reports
                .values_mut()
                .flat_map(|r| r.originals.iter_mut().flatten())
            {
                if row["project"] == "gta" {
                    let rid = string(&row["id"])?;
                    row["offset"] = json!(
                        offsets
                            .get(rid)
                            .with_context(|| format!("缺少 GTA 出处偏移 {rid}"))?
                    );
                }
            }
        }
        for (key, ids) in extra {
            for rid in ids {
                let src = reader.field_record(s, id, &rid)?;
                reports
                    .get_mut(&key)
                    .unwrap()
                    .example_originals
                    .push(sources::record(id, &src)?);
            }
        }
    }
    for (word, r) in reports.iter_mut() {
        if let Some(game) = r.game(word) {
            let order = arr(&game[3])?
                .iter()
                .map(|v| v[0].clone())
                .collect::<Vec<_>>();
            if let Some(originals) = &mut r.originals {
                originals.sort_by_key(|v| order.iter().position(|id| *id == v["project"]));
            }
        }
    }
    Ok(())
}

pub fn run(
    s: &Store,
    values: Vec<String>,
    examples: bool,
    source: bool,
    expand: bool,
) -> Result<Value> {
    let mut words = values
        .iter()
        .map(|v| spelling(v))
        .filter(|k| !k.is_empty())
        .collect::<IndexSet<_>>();
    ensure!(!words.is_empty(), "请提供词形");
    let loader = s.text("shared/words.js")?;
    let review_data = s.text(crate::review_history::FILE)?;
    let history = crate::review_history::History::parse(&review_data)?;
    history.check_loader(&loader)?;
    let Lookup { order, links } = lookup(s)?;
    let families = FamilyIndex::new(&links);
    if expand {
        for key in words.clone() {
            words.extend(families.forms(&key).into_iter().map(str::to_owned));
        }
    }
    let (c, rows) = selected(s, &order, &words, false)?;
    let groups = exact(&words);
    let mut results = gather(s, &c, &rows, &groups)?;
    drop(rows);
    let mut db = fill(
        s,
        &groups,
        EvidenceMode::Query { originals: source },
        &mut results,
    )?;
    let order: Vec<String> = serde_json::from_value(s.json("shared/lookup-project-order.json")?)?;
    let mut out = json!({});
    for word in words {
        let r = results.remove(&word).unwrap();
        let mut items = r
            .projects
            .into_iter()
            .filter(|p| c.games.get(p["project"].as_str().unwrap()).is_none())
            .collect::<Vec<_>>();
        for v in &mut items {
            v.as_object_mut().unwrap().shift_remove("reviewId");
        }
        for game in r.games {
            let name = string(&game[0])?;
            let meta = &db.definition(&spelling(name))?[4];
            let mut games = Vec::new();
            for m in arr(&game[3])? {
                let id = string(&m[0])?;
                let dir = if matches!(id, "missions" | "gta") {
                    "gta-vi"
                } else {
                    id
                };
                games.push(json!({"project":id,"frequency":m[1],"records":meta[id][1],"href":format!("games/{dir}/index.html#entry={}",encode(name))}));
            }
            items.push(
                json!({"project":"games","word":name,"ipa":game[1],"senses":game[2],"games":games}),
            );
        }
        items.sort_by_key(|p| {
            order
                .iter()
                .position(|id| p["project"] == *id)
                .unwrap_or(usize::MAX)
        });
        let (exact, related): (Vec<_>, Vec<_>) = items
            .into_iter()
            .partition(|p| spelling(p["word"].as_str().unwrap()) == word);
        let mut sentences = serde_json::Map::new();
        for reference in r.refs {
            let q = reference.sample();
            let Some(en) = q[1].as_str().filter(|e| !e.is_empty()) else {
                continue;
            };
            let entries = sentences
                .entry(tokens::normalized(en))
                .or_insert_with(|| Value::Array(Vec::new()));
            if examples {
                entries
                    .as_array_mut()
                    .context("例句分组格式无效")?
                    .push(reference.example());
            }
        }
        let mut value = json!({"reviewedAt":history.reviewed_at(&word),"family":families.family(&word),"exact":exact,"related":related,"sentenceCount":sentences.len()});
        if examples {
            value["sentences"] = Value::Object(sentences);
        }
        if let Some(rows) = r.originals {
            value["originals"] = Value::Array(rows);
        }
        out[word] = value;
    }
    ensure!(
        loader == s.text("shared/words.js")?
            && review_data == s.text(crate::review_history::FILE)?,
        "词库版本已变化，请重试"
    );
    Ok(out)
}

// endregion
// region:LookupCache
// 本地只保存目录顺序与词族边，例句、释义和原文仍直接读取分片。
// 验证作用域内容和目录清单，缓存被移走时允许从任意干净检出重建。
type Families = BTreeSet<(String, String, String)>;
const LOCAL: &str = ".local-game-inputs/build-cache/query-terms.json";
fn stamp(s: &Store) -> Result<String> {
    use sha2::{Digest, Sha256};
    let meta = s.text("shared/word-index.js")?;
    let mut digest = Sha256::new();
    // 旧缓存会遗漏括号中并列标注的现在分词与动名词。
    digest.update("family-11");
    digest.update(meta.as_bytes());
    for f in obj(&assignment(&meta, "const lookupScopeFiles = ")?)?.values() {
        let f = string(f)?;
        ensure!(
            f.strip_suffix(".js")
                .is_some_and(crate::publish::valid_stem),
            "非法作用域文件"
        );
        digest.update(s.text(&format!("shared/lookup-scopes/{f}"))?);
        digest.update([0]);
    }
    digest.update(serde_json::to_vec(&s.folders[CAT])?);
    Ok(format!("{:x}", digest.finalize()))
}
#[derive(serde::Serialize, serde::Deserialize)]
pub struct Lookup {
    order: Vec<String>,
    pub links: Families,
}
pub fn lookup(s: &Store) -> Result<Lookup> {
    let stamp = stamp(s)?;
    let path = s.root.join(LOCAL);
    let staged = s.folders[CAT].values().any(Option::is_none);
    if !staged && path.is_file() {
        let text = read(&path)?;
        if let Some((check, body)) = text.split_once('\n')
            && check == hash(&format!("{stamp}{body}"))
        {
            return Ok(serde_json::from_str(body)?);
        }
    }
    let (c, rows) = library::read(s)?;
    let view = Lookup::new(&c, &rows)?;
    if !staged {
        view.write(s, &stamp)?;
    }
    Ok(view)
}
impl Lookup {
    pub fn new(c: &Collections, rows: &[Value]) -> Result<Self> {
        let links = families(c, rows)?;
        let order = rows
            .iter()
            .map(|r| Ok(spelling(string(&r[0])?)))
            .collect::<Result<_>>()?;
        Ok(Self { order, links })
    }
    fn write(&self, s: &Store, stamp: &str) -> Result<()> {
        let body = format!("{}\n", serde_json::to_string(self)?);
        let check = hash(&format!("{stamp}{body}"));
        s.write(LOCAL, &format!("{check}\n{body}"))
    }
    pub fn for_review(&self, s: &Store, forms: &Forms) -> Result<(Collections, Vec<Value>)> {
        let words = forms.values().flatten().cloned().collect();
        selected(s, &self.order, &words, true)
    }
    pub fn warm(&self, s: &Store) -> Result<()> {
        self.write(s, &stamp(s)?)
    }
}
/// 仅解析首列。其余列可能包含大量义项与出处，命中后再构造整行。
fn row_key(row: &RawValue) -> Result<String> {
    use serde::Deserialize;
    let first = row.get().strip_prefix('[').context("词库行格式错误")?;
    Ok(spelling(&String::deserialize(
        &mut serde_json::Deserializer::from_str(first),
    )?))
}
fn selected(
    s: &Store,
    order: &[String],
    words: &IndexSet<String>,
    include_games: bool,
) -> Result<(Collections, Vec<Value>)> {
    let metadata = s.text("shared/word-index.js")?;
    let mut c = Collections {
        games: assignment(&metadata, "const gameWordProjects = ")?,
        ..Default::default()
    };
    let matches = |k: &str| words.contains(k) || k.split([' ', '-']).any(|p| words.contains(p));
    let files = assignment(&metadata, "const lookupScopeFiles = ")?;
    let projects = obj(&files)?
        .iter()
        .filter(|(id, _)| *id != "examples" && (include_games || c.games.get(*id).is_none()))
        .collect::<Vec<_>>();
    let selected_projects = projects
        .par_iter()
        .map(|(id, f)| -> Result<_> {
            let text = s.text(&format!("shared/lookup-scopes/{}", string(f)?))?;
            let mut rows = Vec::new();
            for raw in library::scope_rows::<Box<RawValue>>(&text)? {
                if matches(&row_key(&raw)?) {
                    rows.push(serde_json::from_str(raw.get())?);
                }
            }
            Ok(((*id).clone(), rows))
        })
        .collect::<Result<Vec<_>>>()?;
    c.rows.extend(selected_projects);
    let n = num(&s.counts["catalogue"])?;
    let mut found = Vec::new();
    let mut buckets = HashSet::new();
    for key in order {
        if matches(key) {
            found.push(key);
            buckets.insert(bucket(key, n));
        }
    }
    let groups = buckets
        .into_par_iter()
        .map(|i| -> Result<_> {
            let text = s.text(&format!("{CAT}/{i}.js"))?;
            let rows: Vec<&RawValue> = serde_json::from_str(crate::shards::payload(&text)?)?;
            let mut group = Vec::new();
            for raw in rows {
                let k = row_key(raw)?;
                if matches(&k) {
                    group.push((k, serde_json::from_str(raw.get())?));
                }
            }
            Ok(group)
        })
        .collect::<Result<Vec<_>>>()?;
    let mut selected: HashMap<String, Value> = HashMap::from_iter(groups.into_iter().flatten());
    let rows = found
        .into_iter()
        .map(|key| selected.remove(key).context("查词目录版本已变化"))
        .collect::<Result<Vec<_>>>()?;
    Ok((c, rows))
}
// endregion

#[test]
fn raw_key_handles_escapes_and_invalid_heads() {
    let raw = |s: &str| RawValue::from_string(s.to_owned()).unwrap();
    assert_eq!(
        row_key(&raw(r#"["  New\u0020York ",[1,2]]"#)).unwrap(),
        "new york"
    );
    assert!(row_key(&raw("[]")).is_err());
    assert!(row_key(&raw("[null]")).is_err());
    assert!(row_key(&raw("{}")).is_err());
}
#[test]
fn family_reads_explicit_inflections_after_other_senses() -> Result<()> {
    let rows = [
        json!([
            "cemeteries",
            "",
            [[["the-sims"], "n. 公墓 / cemetery 的复数（墓地）"]]
        ]),
        json!([
            "axes",
            "",
            [[["gta"], "ax 的复数 / axis 的复数 / ax 的复数"]]
        ]),
        json!(["other", "", [[["gta"], "说明：不是 test 的复数"]]]),
    ];
    let links = families(&Collections::default(), &rows)?;
    assert_eq!(links.len(), 3);
    assert_eq!(family(&links, "cemeteries")["forms"], json!(["cemetery"]));
    assert_eq!(family(&links, "cemetery")["forms"], json!(["cemeteries"]));
    assert_eq!(family(&links, "axes")["forms"], json!(["ax", "axis"]));
    Ok(())
}
#[test]
fn family_accepts_part_of_speech_before_explicit_lemmas() -> Result<()> {
    let rows = [
        json!([
            "sicker",
            "",
            [[["gta", "date-everything"], "adj. sick 的比较级。更难受。"]]
        ]),
        json!([
            "purring",
            "",
            [[["gta"], "v. purr 的现在分词。发出呼噜声。"]]
        ]),
        json!(["teepees", "", [[["gta"], "n. teepee 的复数，圆锥帐篷。"]]]),
        json!([
            "other",
            "",
            [[
                ["gta"],
                "例句（e.g. jump 的过去式）。 / adj. 这里举例 sick 的比较级。"
            ]]
        ]),
    ];
    let links = families(&Collections::default(), &rows)?;
    assert_eq!(links.len(), 4);
    assert_eq!(family(&links, "sick")["forms"], json!(["sicker"]));
    assert_eq!(family(&links, "sicker")["forms"], json!(["sick"]));
    assert_eq!(family(&links, "purring")["forms"], json!(["purr"]));
    assert_eq!(family(&links, "teepee")["forms"], json!(["teepees"]));
    assert_eq!(family(&links, "other")["forms"], json!([]));
    Ok(())
}
#[test]
fn family_recognizes_chinese_inflection_labels() -> Result<()> {
    let rows = [
        json!([
            "thriving",
            "",
            [[["gta"], "adj. 兴旺的。也是 thrive 的现在分词，指茁壮成长。"]]
        ]),
        json!(["owns", "", [[["gta"], "动词 own 的第三人称单数。拥有。"]]]),
        json!(["butts", "", [[["the-sims"], "名词 butt 的复数。烟头。"]]]),
        json!([
            "coming in",
            "",
            [[["gta"], "come in 的进行形式。人正往里来。"]]
        ]),
        json!([
            "reloading",
            "",
            [[["cyberpunk-2077"], "reload 的进行形式，表示重新装填。"]]
        ]),
        json!([
            "zoning out",
            "",
            [[
                ["the-sims"],
                "（口语）走神、发呆、对周围的事一时没反应。是 zone out 的进行形式。"
            ]]
        ]),
        json!([
            "conjuring",
            "",
            [[["the-sims"], "n. 魔术。也是 conjure 的现在分词或动名词。"]]
        ]),
        json!([
            "other",
            "",
            [[
                ["gta"],
                "不是动词 play 的过去式。也是 mouse 的复数吗？举例，动词 fly 的过去式是 flew。不是 walk 的进行形式。是 run 的进行形式吗？"
            ]]
        ]),
    ];
    let links = families(&Collections::default(), &rows)?;
    for (form, root) in [
        ("thriving", "thrive"),
        ("owns", "own"),
        ("butts", "butt"),
        ("conjuring", "conjure"),
        ("coming in", "come in"),
        ("reloading", "reload"),
        ("zoning out", "zone out"),
    ] {
        assert_eq!(family(&links, form)["forms"], json!([root]), "{form}");
        assert_eq!(family(&links, root)["forms"], json!([form]), "{root}");
    }
    assert_eq!(family(&links, "other")["forms"], json!([]));
    Ok(())
}
#[test]
fn paired_ing_labels_in_parentheses_keep_attested_forms() -> Result<()> {
    for connector in ["或", "与", "和", "及", "、"] {
        let rows = [
            json!([
                "whacking",
                "",
                [[
                    ["gta"],
                    format!("猛击（whack 的现在分词{connector}动名词）。")
                ]]
            ]),
            json!([
                "other",
                "",
                [[["gta"], "例句（whack 的现在分词或动名词是 whacking）。"]]
            ]),
        ];
        let links = families(&Collections::default(), &rows)?;
        assert_eq!(links.len(), 1);
        assert_eq!(family(&links, "whacking")["forms"], json!(["whack"]));
        assert_eq!(family(&links, "whack")["forms"], json!(["whacking"]));
    }
    Ok(())
}
#[test]
fn past_tense_labels_before_gloss_unification() -> Result<()> {
    let rows = [
        json!(["was", "", [
            [["gta"], "be 的过去时，与 I、he、she、it 等连用。"],
            [["the-sims"], "be的过去式"],
            [["date-everything"], "be 的单数过去式，通常与单数名词连用。"]
        ]]),
        json!(["are", "", [
            [["date-everything"], "be 的现在时形式，用于 you 和复数主语。"],
            [["the-sims"], "be的现在时复数或第二人称单数"]
        ]]),
        json!(["other", "", [[["gta"], "例如，be 的过去时是 was。不是 be的过去式。"]]]),
    ];
    let links = families(&Collections::default(), &rows)?;
    assert_eq!(links.len(), 5);
    assert_eq!(family(&links, "was")["forms"], json!(["be", "are"]));
    assert_eq!(family(&links, "other")["forms"], json!([]));
    Ok(())
}

#[test]
fn paired_past_labels_link_both_directions() -> Result<()> {
    for connector in ["或", "与", "和", "及", "、"] {
        let rows = [
            json!([
                "worried",
                "",
                [[
                    ["gta"],
                    format!("adj. 担忧的。v. worry 的过去式{connector}过去分词，担心。")
                ]]
            ]),
            json!([
                "spun",
                "",
                [[
                    ["gta"],
                    format!("旋转（spin 的过去式{connector}过去分词形式）。")
                ]]
            ]),
            json!([
                "other",
                "",
                [[["gta"], "例句，worry 的过去式或过去分词是 worried。"]]
            ]),
        ];
        let links = families(&Collections::default(), &rows)?;
        assert_eq!(links.len(), 2);
        for (form, head) in [("worried", "worry"), ("spun", "spin")] {
            assert_eq!(family(&links, form)["forms"], json!([head]));
            assert_eq!(family(&links, head)["forms"], json!([form]));
        }
    }
    Ok(())
}

#[test]
fn family_reads_complete_inflection_clauses_after_definitions() -> Result<()> {
    let rows = [
        json!([
            "contouring",
            "",
            [[["gta"], "n. 修容。也作 contour 的现在分词。"]]
        ]),
        json!([
            "indentured",
            "",
            [[
                ["gta"],
                "adj. 受契约约束的。亦为 indenture 的过去式和过去分词。"
            ]]
        ]),
        json!([
            "aggregates",
            "",
            [[
                ["gta"],
                "v. 汇集，合计，aggregate 的第三人称单数。n. 骨料。"
            ]]
        ]),
        json!([
            "other",
            "",
            [[
                ["gta"],
                "说明，不是 test 的复数。mouse 的复数是 mice。示例，举例 play 的过去式。"
            ]]
        ]),
    ];
    let links = families(&Collections::default(), &rows)?;
    assert_eq!(links.len(), 3);
    for (form, lemma) in [
        ("contouring", "contour"),
        ("indentured", "indenture"),
        ("aggregates", "aggregate"),
    ] {
        assert_eq!(family(&links, form)["forms"], json!([lemma]));
    }
    Ok(())
}
#[test]
fn combined_plural_and_verb_labels_reach_sibling_forms() -> Result<()> {
    let rows = [
        json!([
            "accents",
            "",
            [[["gta"], "装饰。accent 的复数或第三人称单数，作动词指突出。"]]
        ]),
        json!(["accenting", "", [[["disco"], "accent 的现在分词。"]]]),
        json!([
            "tests",
            "",
            [[["sims"], "测试（test 的复数和第三人称单数）"]]
        ]),
        json!([
            "other",
            "",
            [[["sims"], "说明。test 的复数或第三人称单数写作 tests。"]]
        ]),
    ];
    let links = families(&Collections::default(), &rows)?;
    assert_eq!(links.len(), 3);
    assert_eq!(
        family(&links, "accenting")["forms"],
        json!(["accent", "accents"])
    );
    assert_eq!(family(&links, "tests")["forms"], json!(["test"]));
    Ok(())
}
#[test]
fn family_reads_parenthesized_labels_without_inferring_from_prose() -> Result<()> {
    let rows = [
        json!([
            "binging",
            "",
            [[
                ["the-sims"],
                "v. 连续观看（binge 的现在分词，也写作 bingeing）。"
            ]]
        ]),
        json!([
            "bases",
            "",
            [[
                ["gta"],
                "n. 垒（base 的复数）。v. 以……为依据（base 的第三人称单数）。 / n. 依据（basis 的复数）"
            ]]
        ]),
        json!([
            "other",
            "",
            [[
                ["gta"],
                "说明（不是 test 的复数）。例子（mouse 的复数是 mice）。未闭合（bad 的过去式"
            ]]
        ]),
    ];
    let links = families(&Collections::default(), &rows)?;
    assert_eq!(links.len(), 3);
    assert_eq!(family(&links, "binging")["forms"], json!(["binge"]));
    assert_eq!(family(&links, "binge")["forms"], json!(["binging"]));
    assert_eq!(family(&links, "bases")["forms"], json!(["base", "basis"]));
    Ok(())
}
#[test]
fn bulk_plan_matches_lazy_examples_and_preserves_phrase_order() -> Result<()> {
    let base = std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local-game-inputs");
    std::fs::create_dir_all(&base)?;
    let temp = tempfile::tempdir_in(base)?;
    let mut s = Store {
        root: temp.path().canonicalize()?,
        verify: false,
        incremental: false,
        folders: Default::default(),
        counts: json!({"definitions":1,"examples":1}),
        profiles: json!({}),
        inactive: json!({}),
    };
    for (dir, name, rows) in [
        (
            EX,
            "words-0.js",
            json!({"wind":[0,1],"mill":[0,1],"man":[2],"o":[2],"o'":[2],"war":[2]}),
        ),
        (
            EX,
            "sentences-0.js",
            json!([
                [["other", "x"], ["标签", "Wind mill", "风车", "a", "1"]],
                ["标签", "Wind near a mill", "磨坊旁的风", "a", "2"],
                [["jelly", "x"]]
            ]),
        ),
        (
            DEF,
            "0.js",
            json!({"other":[null,[[["test"],["例句","Wind mill","风车"]]],null,{}, {}, {"x":0}], "unused":null,
                "jelly":[null,[[["gta"],["游戏原文",null,null,null,["jelly",["rec"]]]]],null,{}, {}, {"x":0}]}),
        ),
    ] {
        s.write(&format!("{dir}/{name}"), &format!("const data = {rows};\n"))?;
        s.folders
            .entry(dir.into())
            .or_default()
            .insert(name.into(), None);
    }
    s.write(
        &format!("{GTA}/local-game-examples.js"),
        "const data = {\"jelly\":[\"rec\",\"A man o’ war.\",\"一只僧帽水母。\"]};\n",
    )?;
    let groups = exact(&IndexSet::from([
        "wind".to_owned(),
        "wind mill".to_owned(),
        "man o' war".to_owned(),
        "war man".to_owned(),
    ]));
    let mut reports = gather(&s, &Collections::default(), &[], &groups)?;
    fill(&s, &groups, EvidenceMode::Import, &mut reports)?;
    assert_eq!(reports["wind"].refs.len(), 3);
    assert_eq!(reports["wind mill"].refs.len(), 2);
    assert_eq!(reports["man o' war"].refs.len(), 1);
    assert_eq!(reports["man o' war"].refs[0].sample()[2], "一只僧帽水母。");
    assert!(reports["war man"].refs.is_empty());
    for (word, report) in reports {
        let mut lazy = vec![];
        Evidence::new(&s).visit_examples(&word, None, |refs| {
            lazy.extend(refs);
            Ok(true)
        })?;
        let values = |refs: Vec<Reference>| {
            refs.into_iter()
                .map(|r| (r.key, r.value, r.sources))
                .collect::<Vec<_>>()
        };
        assert_eq!(values(report.refs), values(lazy));
    }
    Ok(())
}
#[test]
fn inline_entries_group_by_spelling_and_sort_record_ids() {
    let rows = inline_entries(
        r#"<b data-word="Wind" data-review-id="b"><i data-word="wind" data-review-id="a"><a data-word="winds">"#,
    );
    assert_eq!(rows["wind"][0]["id"], "a");
    assert_eq!(rows["wind"][1]["id"], "b");
    assert_eq!(rows["winds"].len(), 1);
}
#[test]
fn family_keeps_direct_roots_and_source_order() {
    let links = Families::from([
        ("ax".into(), "axes".into(), "b".into()),
        ("ax".into(), "axes".into(), "a".into()),
        ("axis".into(), "axes".into(), "c".into()),
        ("axes".into(), "other".into(), "a".into()),
        ("indirect".into(), "ax".into(), "b".into()),
    ]);
    let result = family(&links, "axes");
    assert_eq!(result["forms"], json!(["ax", "other", "axis"]));
    assert_eq!(result["links"].as_array().unwrap().len(), 4);
    assert_eq!(result["links"][0]["project"], "a");
    assert_eq!(result["links"][1]["project"], "b");
}
#[test]
fn family_uses_attested_forms() {
    let entries = Families::from([
        ("try".into(), "tries".into(), "gta".into()),
        ("try".into(), "tried".into(), "gta".into()),
    ]);
    let group = family(&entries, "tries");
    assert_eq!(group["forms"], json!(["try", "tried"]));
    assert_eq!(family(&entries, "trying")["forms"], json!([]));
    assert_eq!(
        family(&entries, "try again")["parts"],
        json!(["try", "again"])
    );
}
