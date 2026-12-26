//! 全站词形联动、查词候选与随机池。
use crate::{
    books,
    collect::{Collections, ratings},
    shards::bucket,
    spelling,
    store::*,
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use indexmap::IndexMap;
use rayon::prelude::*;
use regex::Regex;
use serde::{Serialize, Serializer, ser::SerializeSeq};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

pub fn file_key(id: &str) -> String {
    id.chars()
        .map(|ch| {
            if ch.is_ascii_lowercase() || ch.is_ascii_digit() || ch == '-' {
                ch.to_string()
            } else {
                format!("_{:x}_", ch as u32)
            }
        })
        .collect()
}
fn excluded_positions<'a>(
    words: impl Iterator<Item = Option<&'a str>>,
    ex: &HashSet<String>,
) -> Vec<usize> {
    words
        .enumerate()
        .filter_map(|(i, word)| ex.contains(&spelling(word?)).then_some(i))
        .collect()
}
fn render(rows: &[Vec<Value>], excluded: Option<&HashSet<String>>) -> Result<String> {
    let data = serde_json::to_string(rows)?;
    let idx = excluded
        .map(|ex| {
            excluded_positions(
                rows.iter().map(|row| row.first().and_then(Value::as_str)),
                ex,
            )
        })
        .unwrap_or_default();
    if data.len() < 512 && idx.is_empty() {
        return Ok(format!("document.currentScript.records = {data};\n"));
    }
    crate::definitions::encode(&format!("[{data},{}]", serde_json::to_string(&idx)?))
}

#[test]
fn compressed_scope_roundtrip() {
    let rows = vec![vec![json!("A"), json!("a")], vec![json!("b"), json!("b")]];
    let text = render(&rows, Some(&HashSet::from(["a".to_owned()]))).unwrap();
    assert_eq!(crate::library::scope(&text).unwrap(), rows);
    let data: Value = serde_json::from_str(&crate::definitions::payload(&text).unwrap()).unwrap();
    assert_eq!(data[1], json!([0]));
    assert_eq!(
        crate::library::scope(&render(&rows, None).unwrap()).unwrap(),
        rows
    );
}

pub fn lemmas(s: &Store, c: &mut Collections) -> Result<()> {
    let mut examples = HashMap::new();
    for p in arr(&s.json("shared/example-passages.json")?)? {
        if let Some(o) = p["headwords"].as_object() {
            for (k, v) in o {
                examples.insert(k.clone(), string(v)?.to_owned());
            }
        }
    }
    let mut inherited = HashMap::new();
    for by_word in c.lemmas.values() {
        for (key, lemma) in by_word {
            inherited
                .entry(key)
                .and_modify(|old: &mut Option<&String>| {
                    if *old != Some(lemma) {
                        *old = None
                    }
                })
                .or_insert(Some(lemma));
        }
    }
    for (id, rows) in &mut c.rows {
        if id != "examples" && !c.lemmas.contains_key(id) {
            continue;
        }
        for row in rows {
            let key = spelling(string(&row[0])?);
            let lemma = if id == "examples" {
                examples
                    .get(&key)
                    .or_else(|| inherited.get(&key).copied().flatten())
            } else {
                c.lemmas[id].get(&key)
            };
            if let Some(v) = lemma
                && js_key(&spelling(v)) != js_key(&key)
            {
                if id == "examples" {
                    row.push(Value::Null);
                }
                if let Some(meta) = row.last_mut().filter(|v| v.is_object()) {
                    meta["lemma"] = json!(v);
                } else {
                    row.push(json!({"lemma":v}));
                }
            }
        }
    }
    Ok(())
}
pub fn random(s: &Store, c: &Collections, games: &HashSet<String>) -> Result<()> {
    let mut sections = Vec::new();
    let mut section = |id: &str, eligible: Vec<bool>| {
        let n = eligible.len();
        let mut mask = vec![0u8; n.div_ceil(8)];
        let mut count = 0;
        for (i, ok) in eligible.into_iter().enumerate() {
            if ok {
                mask[i / 8] |= 1 << (i % 8);
                count += 1
            }
        }
        if count > 0 {
            sections.push(json!([
                id,
                count,
                n,
                if count == n {
                    String::new()
                } else {
                    STANDARD.encode(mask)
                }
            ]));
        }
        count
    };
    let slots = s.json("shared/game-titles/browse/games/slots.json")?;
    let count = section(
        "games",
        arr(&slots)?
            .iter()
            .map(|v| {
                v.as_str()
                    .is_some_and(|w| games.contains(w) && !c.excluded.contains(w))
            })
            .collect(),
    );
    ensure!(
        count + c.excluded.len() == games.len(),
        "随机词池与目录不符"
    );
    for (id, rows) in &c.rows {
        if c.games.get(id).is_some() {
            continue;
        }
        section(
            id,
            rows.iter()
                .map(|r| id != "examples" || !games.contains(&spelling(r[0].as_str().unwrap())))
                .collect(),
        );
    }
    let front = s.load("shared/game-titles/front/games.js")?;
    let mut hash = Sha256::new();
    hash.update(serde_json::to_vec(&sections)?);
    for pair in &c.rows {
        hash.update(serde_json::to_vec(&pair)?);
    }
    let result = json!({"sections":sections,"pageSize":front["pageSize"],"ratings":front["ratings"],"version":&format!("{:x}",hash.finalize())[..24]});
    s.write(
        "shared/lookup-random.js",
        &format!("document.currentScript.records = {result};\n"),
    )
}

// region:Global
// 词形和别名借用各作目录，序列化时仍沿用 [词形, 次数, 排名, 星级, ...别名]。
#[derive(Default)]
struct Candidate<'a> {
    word: &'a str,
    count: usize,
    rank: Option<usize>,
    rating: Option<usize>,
    aliases: Vec<&'a str>,
}

impl Serialize for Candidate<'_> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut row = serializer.serialize_seq(Some(4 + self.aliases.len()))?;
        row.serialize_element(self.word)?;
        row.serialize_element(&self.count)?;
        row.serialize_element(&self.rank)?;
        row.serialize_element(&self.rating)?;
        for name in &self.aliases {
            row.serialize_element(name)?;
        }
        row.end()
    }
}

pub fn global(s: &Store, c: &Collections) -> Result<HashSet<String>> {
    let mut games = IndexMap::<String, Candidate<'_>>::new();
    let mut groups = Vec::new();
    for (id, rows) in &c.rows {
        let start = games.len();
        if c.games.get(id).is_some() {
            for r in rows {
                let word = string(&r[0])?;
                let row = games.entry(spelling(word)).or_insert_with(|| Candidate {
                    word,
                    ..Default::default()
                });
                let last = r.last().unwrap();
                let n = if id == "gta" {
                    num(&r[2])?
                } else {
                    usize::try_from(last["count"].as_u64().unwrap_or(0))?
                };
                let sum = row.count.checked_add(n).context("累计词频溢出")?;
                ensure!(sum as u64 <= 9_007_199_254_740_991, "累计词频越界");
                row.count = sum;
                for name in r
                    .iter()
                    .skip(2)
                    .filter(|v| id != "gta" && v.is_string())
                    .chain(last.get("lemma"))
                {
                    let name = string(name)?;
                    if !row.aliases.contains(&name) {
                        row.aliases.push(name);
                    }
                }
            }
        }
        groups.push((id, start..games.len()));
    }
    let mut order = games
        .values_mut()
        .filter(|r| r.count != 0)
        .collect::<Vec<_>>();
    order.sort_by_key(|r| std::cmp::Reverse(r.count));
    let scale = ratings(order.iter().map(|r| r.count));
    for (rank, r) in order.into_iter().enumerate() {
        r.rank = Some(rank);
        r.rating = Some(scale[&r.count]);
    }
    let mut sections = Vec::new();
    for (id, range) in groups {
        let encoded = if c.games.get(id).is_some() {
            let rows = range.map(|i| &games[i]).collect::<Vec<_>>();
            serde_json::to_string(&(
                "games",
                &rows,
                excluded_positions(rows.iter().map(|r| Some(r.word)), &c.excluded),
            ))?
        } else if id == "examples" {
            let rows = c.rows[id]
                .iter()
                .filter(|r| !games.contains_key(&spelling(r[0].as_str().unwrap())))
                .collect::<Vec<_>>();
            serde_json::to_string(&("examples", &rows))?
        } else {
            serde_json::to_string(&(id, &c.rows[id]))?
        };
        sections.push(encoded);
    }
    // 随机池只需已收词形，压缩前释放排名与别名。
    let games = games.into_keys().collect();
    let data = format!("[{}]", sections.join(","));
    drop(sections);
    crate::definitions::write_packed(
        s,
        "shared/lookup-global.js",
        &data,
        crate::definitions::encode,
    )?;
    drop(data);
    Ok(games)
}

#[test]
fn global_row_preserves_unranked_and_first_place() {
    let mut candidate = Candidate {
        word: "World",
        ..Default::default()
    };
    assert_eq!(json!(candidate), json!(["World", 0, null, null]));
    candidate.count = 1;
    candidate.rank = Some(0);
    candidate.rating = Some(50);
    candidate.aliases = vec!["worlds", "world's"];
    assert_eq!(
        json!(candidate),
        json!(["World", 1, 0, 50, "worlds", "world's"])
    );
    assert_eq!(
        excluded_positions(
            [Some("Moon"), Some("World")].into_iter(),
            &HashSet::from(["world".to_string()])
        ),
        [1]
    );
}
// endregion

// region:Related
fn parts(re: &Regex, full: &str, mut found: impl FnMut(&str)) {
    for m in re.find_iter(full) {
        let mut starts = vec![0];
        starts.extend(m.as_str().match_indices(' ').map(|(i, _)| i + 1));
        for (i, &start) in starts.iter().enumerate() {
            for end in starts.iter().skip(i + 1).map(|n| n - 1).chain([m.len()]) {
                let part = &m.as_str()[start..end];
                if part != full
                    && !matches!(
                        part,
                        "a" | "an"
                            | "the"
                            | "of"
                            | "in"
                            | "on"
                            | "at"
                            | "for"
                            | "to"
                            | "by"
                            | "from"
                            | "with"
                            | "and"
                            | "or"
                            | "as"
                            | "is"
                            | "be"
                            | "de"
                            | "la"
                            | "du"
                            | "le"
                    )
                {
                    found(part)
                }
            }
        }
    }
}
fn phrases(c: &Collections) -> Result<Vec<(String, Value)>> {
    let mut games = IndexMap::new();
    for id in obj(&c.games)?.keys() {
        for r in &c.rows[id] {
            let w = string(&r[0])?;
            games.entry(spelling(w)).or_insert(w);
        }
    }
    let mut related = IndexMap::<String, IndexMap<String, Value>>::new();
    let mut link = |word: &str, id: &str, title: &str, href: &str| {
        related
            .entry(spelling(word))
            .or_default()
            .insert(format!("{id}|{title}"), json!([id, title, href]));
        related.entry(spelling(title)).or_default().insert(
            format!("games|{word}"),
            json!([
                "games",
                word,
                format!("games/all/index.html#entry={}", encode(word))
            ]),
        );
    };
    let token = r"[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*";
    let re = Regex::new(&format!("{token}(?: {token})*"))?;
    let mut others = HashMap::new();
    for (id, rows) in &c.rows {
        if c.games.get(id).is_some() || id == "examples" {
            continue;
        }
        for row in rows {
            let title = string(&row[0])?;
            let href = string(&row[1])?;
            let full = spelling(title);
            parts(&re, &full, |part| {
                if let Some(game) = games.get(part) {
                    link(game, id, title, href)
                }
            });
            others
                .entry(full)
                .or_insert_with(Vec::new)
                .push((id, title, href));
        }
    }
    for (full, game) in games {
        parts(&re, &full, |part| {
            if let Some(entries) = others.get(part) {
                for (id, title, href) in entries {
                    link(game, id, title, href);
                }
            }
        });
    }
    let cmp = books::collator()?;
    related.sort_by(|a, _, b, _| cmp.compare(a, b));
    Ok(related
        .into_iter()
        .map(|(k, v)| (k, Value::Array(v.into_values().collect())))
        .collect())
}
fn field(word: &str, value: &Value) -> String {
    let name = if word == "__proto__" {
        "[\"__proto__\"]".into()
    } else {
        json!(word).to_string()
    };
    format!("{name}:{value}")
}
pub type SharedLinks = Vec<(String, Vec<(usize, usize)>)>;
// 词条归属已固定。释放去重用的散列表及单项目记录，再并行生成目录和联动。
pub fn shared(c: &mut Collections) -> SharedLinks {
    std::mem::take(&mut c.links)
        .into_iter()
        .filter(|(_, rows)| rows.len() > 1)
        .collect()
}
fn exact(s: &Store, c: &Collections, mut shared: SharedLinks) -> Result<Value> {
    let count = num(&s.counts["links"])?;
    let mut links = vec![Vec::new(); count];
    let mut parts = vec![Vec::new(); count];
    shared.sort_unstable_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
    let mut inline = json!({});
    for (key, positions) in shared {
        let refs = positions
            .iter()
            .map(|&(p, i)| -> Result<_> {
                let (id, rows) = c.rows.get_index(p).context("词条项目错位")?;
                let href = if id == "gta" {
                    c.gta_urls.get(i).context("GTA 链接错位")?.as_str()
                } else {
                    string(&rows[i][1])?
                };
                Ok((id.as_str(), href))
            })
            .collect::<Result<Vec<_>>>()?;
        if c.inline.contains(&key) {
            inline[&key] = json!(refs);
        }
        links[bucket(&key, count)].push((key, refs));
    }
    for (key, v) in phrases(c)? {
        parts[bucket(&key, count)].push(field(&key, &v));
    }
    let order = obj(&c.profiles)?
        .keys()
        .enumerate()
        .map(|(i, id)| (id.as_str(), i))
        .collect::<HashMap<_, _>>();
    links.into_par_iter().enumerate().try_for_each(|(i, entries)| -> Result<()> {
        let mut prefixes = json!({});
        let mut ids = HashMap::new();
        let mut patterns = Vec::new();
        let mut fields = Vec::new();
        for (word, refs) in entries {
            let enc = encode(&word);
            let suffix = format!("#entry={enc}");
            let mut ordered = refs
                .iter()
                .filter(|(id, _)| order.contains_key(*id))
                .collect::<Vec<_>>();
            ordered.sort_by_key(|(id, _)| order[*id]);
            let mut games = ordered.into_iter();
            let mut pattern = Vec::new();
            for pair in &refs {
                let &(id, href) = if order.contains_key(pair.0) {
                    games.next().unwrap()
                } else {
                    pair
                };
                if let Some(base) = href.strip_suffix(&suffix) {
                    let prefix = format!("{base}#entry=");
                    if prefixes.get(id).is_none() {
                        prefixes[id] = json!(prefix);
                    }
                    if prefixes[id] == prefix {
                        pattern.push(json!(id));
                        continue;
                    }
                }
                pattern.push(json!([id, href]));
            }
            let value = if pattern.iter().all(Value::is_string) {
                let signature = serde_json::to_string(&pattern)?;
                let idx = *ids.entry(signature).or_insert_with(|| {
                    patterns.push(pattern);
                    patterns.len() - 1
                });
                json!(idx)
            } else {
                Value::Array(pattern)
            };
            fields.push(field(&word, &value));
        }
        s.stage("shared/word-links",&i.to_string(),&format!("document.currentScript.records = {{prefixes:{prefixes},patterns:{},exact:{{\n{}\n}},phrases:{{\n{}\n}}}};\n",serde_json::to_string(&patterns)?,fields.join(",\n"),parts[i].join(",\n")))?;
        Ok(())
    })?;
    Ok(inline)
}
// endregion

pub fn build(s: &Store, c: &Collections, shared: SharedLinks) -> Result<()> {
    let inline = exact(s, c, shared)?;
    let mut files = json!({});
    let mut scopes = Vec::with_capacity(c.rows.len());
    for (id, rows) in &c.rows {
        let file = format!("{}.js", file_key(id));
        files[id] = json!(file);
        let excluded = (id == "examples" || c.games.get(id).is_some()).then_some(&c.excluded);
        scopes.push((file, rows, excluded));
    }
    // 清单按专题注册顺序写入，各专题可独立压缩。
    scopes
        .into_par_iter()
        .try_for_each(|(file, rows, excluded)| {
            s.write(
                &format!("shared/lookup-scopes/{file}"),
                &render(rows, excluded)?,
            )
        })?;
    let file = "shared/lookup-project-order.json";
    let mut order: Vec<String> = serde_json::from_value(s.json(file)?)?;
    let before = order.len();
    for key in obj(&c.projects)?.keys() {
        if c.games.get(key).is_none() && !order.contains(key) {
            order.push(key.clone());
        }
    }
    if order.len() != before {
        s.write(
            file,
            &format!("{}\n", serde_json::to_string_pretty(&order)?),
        )?;
    }
    order.retain(|key| c.projects.get(key).is_some());
    s.write("shared/word-index.js",&format!("const wordProjects = {};\nconst gameWordProjects = {};\nconst gameProfiles = {};\nconst lookupProjectOrder = {};\nconst lookupScopeFiles = {files};\nconst inlineWordLinks = {inline};\n",c.projects,c.games,c.profiles,serde_json::to_string(&order)?))?;
    Ok(())
}
