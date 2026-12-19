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
            note(&self.value[1][5], &self.value[1][4])
        } else {
            Value::Null
        }
    }
    fn example(&self) -> Value {
        let q = self.sample();
        let mut entry = json!({"owners":if self.value[0].is_array(){self.value[0].clone()}else{json!([q[0]])},"translation":effective(&q[2],&self.note()),"sources":self.sources});
        if self.value[0].is_array()
            && let Some(text) = q[4][2].as_str()
        {
            entry["note"] = json!(text);
        }
        entry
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
    // 词库用空格包围的斜线合并义项。逐项匹配明确标出的关系，不从中文释义中猜词形。
    static INFLECTION: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(
        r"^([a-zA-Z][a-zA-Z'’-]*(?: [a-zA-Z][a-zA-Z'’-]*)*) 的(?:复数|第三人称单数|过去式|过去分词|现在分词|动名词|比较级|最高级|一般现在时)",
    ).unwrap()
    });
    for r in rows {
        for sense in arr(&r[2])? {
            for m in string(&sense[1])?
                .split(" / ")
                .filter_map(|part| INFLECTION.captures(part.trim()))
            {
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
pub fn family(links: &BTreeSet<(String, String, String)>, word: &str) -> Value {
    let roots = links
        .iter()
        .filter(|(_, form, _)| form == word)
        .map(|v| &v.0)
        .collect::<HashSet<_>>();
    let mut forms = IndexSet::new();
    let mut matches = Vec::new();
    for (lemma, form, project) in links {
        if form == word || lemma == word || roots.contains(lemma) {
            forms.insert(lemma.as_str());
            forms.insert(form.as_str());
            matches.push(json!({"form":form,"lemma":lemma,"project":project}));
        }
    }
    forms.shift_remove(word);
    json!({"forms":forms,"links":matches,"parts":keys(word).into_iter().skip(1).collect::<Vec<_>>()})
}
fn project(s: &Store, id: &str, row: &[Value]) -> Result<Value> {
    let word = string(&row[0])?;
    let href = row.get(1).and_then(Value::as_str);
    let text = row
        .iter()
        .skip(if href.is_some() { 2 } else { 1 })
        .filter_map(Value::as_str)
        .collect::<Vec<_>>();
    let mut value = json!({"project":id,"word":word,"href":href,"text":text});
    if id.ends_with(".html") {
        static TAG: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r#"<[^<>]+\bdata-word="[^"]+"[^<>]*>"#).unwrap());
        static ATTR: LazyLock<Regex> =
            LazyLock::new(|| Regex::new(r#"\b(data-[\w-]+)="([^"]*)""#).unwrap());
        let mut inline = Vec::new();
        for tag in TAG.find_iter(&s.text(id)?) {
            let attrs = ATTR
                .captures_iter(tag.as_str())
                .map(|m| (m[1].to_string(), m[2].to_string()))
                .collect::<HashMap<_, _>>();
            if attrs
                .get("data-word")
                .is_some_and(|v| spelling(v) == spelling(word))
            {
                inline.push(json!({"id":attrs.get("data-review-id"),"ipa":attrs.get("data-ipa"),"meaning":attrs.get("data-meaning"),"category":attrs.get("data-category")}));
            }
        }
        inline.sort_by(|a, b| a["id"].as_str().cmp(&b["id"].as_str()));
        if !inline.is_empty() {
            value["inline"] = json!(inline);
        }
    }
    if let Some(meta) = row.iter().find(|v| v["reviewId"].is_string()) {
        value["ipa"] = meta["ipa"].clone();
        value["reviewId"] = meta["reviewId"].clone();
    }
    Ok(value)
}

// endregion
// region:Evidence
fn raw_rows<T: serde::de::DeserializeOwned>(s: &Store, dir: &str, name: &str) -> Result<T> {
    let text = crate::shards::read(&s.root, &s.folders, dir, name)?;
    serde_json::from_str(crate::shards::payload(&text)?).with_context(|| format!("{dir}/{name}"))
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
    fn references(&mut self, id: usize) -> Result<Vec<Reference>> {
        let page = id / 1024;
        if let std::collections::hash_map::Entry::Vacant(e) = self.sentences.entry(page) {
            e.insert(raw_rows(self.s, EX, &format!("sentences-{page}.js"))?);
        }
        let raw = self.sentences[&page]
            .get(id % 1024)
            .context("例句编号越界")?;
        let r: Value = serde_json::from_str(raw.get())?;
        if r[0].is_array() {
            arr(&r)?.iter().map(|v| self.reference(v)).collect()
        } else {
            Ok(vec![self.reference(&r)?])
        }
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
        Ok(Reference {
            key: Some(key.into()),
            value,
            sources,
        })
    }
    fn hydrate(&mut self, r: &mut Reference) -> Result<()> {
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
        Ok(())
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
        head: &str,
        forms: &IndexSet<String>,
        existing: bool,
        row: &mut Report,
    ) -> Result<()> {
        let game = row.game(head).cloned();
        self.visit_examples(head, forms, existing, game.as_ref(), |refs| {
            row.refs.extend(refs);
            Ok(true)
        })
    }
    // 整份报告和限量校对使用相同的词形、定位和去重规则，返回 false 后不再展开后续例句。
    pub fn visit_examples(
        &mut self,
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
            let mut ids = if phrase {
                let mut postings = tokens::words(word)
                    .iter()
                    .map(|k| self.postings(k))
                    .collect::<Result<Vec<_>>>()?;
                postings.sort_by_key(Vec::len);
                if postings.is_empty() {
                    vec![]
                } else {
                    let mut first = postings.remove(0);
                    first.retain(|n| postings.iter().all(|p| p.binary_search(n).is_ok()));
                    first
                }
            } else {
                self.postings(word)?
            };
            let re = if phrase {
                Some(Regex::new(&format!(
                    r"(?:^|[^\p{{L}}\p{{N}}]){}(?:$|[^\p{{L}}\p{{N}}])",
                    regex::escape(word)
                ))?)
            } else {
                None
            };
            for id in ids.drain(..) {
                if seen.contains(&id) {
                    continue;
                }
                let mut refs = self.references(id)?;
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
                        self.hydrate(r)?;
                    }
                    if !visit(refs)? {
                        return Ok(());
                    }
                    seen.insert(id);
                }
            }
        }
        if let Some(mut single) = replacement {
            self.hydrate(&mut single)?;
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
pub fn reports(
    s: &Store,
    c: &Collections,
    rows: &[Value],
    words: &IndexSet<String>,
) -> Result<HashMap<String, Report>> {
    let forms = exact(words);
    grouped(s, c, rows, &forms, true)
}
pub fn exact(words: &IndexSet<String>) -> Forms {
    words
        .iter()
        .map(|w| (w.clone(), IndexSet::from([w.clone()])))
        .collect()
}
pub type Forms = IndexMap<String, IndexSet<String>>;
pub fn grouped(
    s: &Store,
    c: &Collections,
    rows: &[Value],
    groups: &Forms,
    existing: bool,
) -> Result<HashMap<String, Report>> {
    let mut out = gather(s, c, rows, groups)?;
    fill(s, groups, existing, &mut out)?;
    Ok(out)
}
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
        for r in entries {
            let word = spelling(string(&r[0])?);
            for k in matches(&word) {
                out.get_mut(k).unwrap().projects.push(project(s, id, r)?);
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
pub fn fill(
    s: &Store,
    groups: &Forms,
    existing: bool,
    out: &mut HashMap<String, Report>,
) -> Result<()> {
    let mut db = Evidence::new(s);
    for (word, forms) in groups {
        db.examples(word, forms, existing, out.get_mut(word).unwrap())
            .with_context(|| word.clone())?;
    }
    Ok(())
}
pub fn originals(s: &Store, reports: &mut HashMap<String, Report>, strict: bool) -> Result<()> {
    let mut evidence = Evidence::new(s);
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
        if id == "gta" {
            reader.select(
                s,
                entries.iter().map(|(_, game, m)| {
                    m[5].as_str()
                        .or_else(|| game[0].as_str())
                        .unwrap_or_default()
                }),
            )?;
        }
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
    if expand {
        for key in words.clone() {
            for form in arr(&family(&links, &key)["forms"])? {
                words.insert(string(form)?.into());
            }
        }
    }
    let (c, rows) = selected(s, &order, &words, false)?;
    let mut results = reports(s, &c, &rows, &words)?;
    drop(rows);
    if source {
        originals(s, &mut results, true)?;
    }
    let order: Vec<String> = serde_json::from_value(s.json("shared/lookup-project-order.json")?)?;
    let mut db = Evidence::new(s);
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
        let mut sentences = IndexMap::<String, Vec<Value>>::new();
        for reference in r.refs {
            let q = reference.sample();
            let Some(en) = q[1].as_str().filter(|e| !e.is_empty()) else {
                continue;
            };
            let entries = sentences.entry(tokens::normalized(en)).or_default();
            if examples {
                entries.push(reference.example());
            }
        }
        let mut value = json!({"reviewedAt":history.reviewed_at(&word),"family":family(&links,&word),"exact":exact,"related":related,"sentenceCount":sentences.len()});
        if examples {
            value["sentences"] = json!(sentences);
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
    // 旧缓存只识别首个义项，词库未改动时也要重建词形关系。
    digest.update("family-2");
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
    use rayon::prelude::*;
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
