//! 顺序接收各作的词条，按词头首次出现的位置归并。例句编号与主目录使用相同顺序。
use crate::shards::{self, Versions, bucket};
use anyhow::{Context, Result, ensure};
use rayon::prelude::*;
use serde_json::{Map, Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    io::{self, BufRead},
    path::Path,
};

const EXAMPLES: &str = "shared/example-words";
const WORDS: &str = "shared/game-words";
const CATALOGUE: &str = "shared/game-catalogue";
type Config = (
    Versions,
    Versions,
    Versions,
    usize,
    usize,
    usize,
    HashSet<String>,
    HashMap<String, Value>,
);
type Samples = Vec<(Vec<String>, Value)>;
type Input = (
    String,
    String,
    Vec<Value>,
    Vec<String>,
    Value,
    Vec<Value>,
    usize,
    Value,
    u64,
    Value,
    Vec<Value>,
    Vec<Value>,
);

fn string(v: &Value) -> Result<&str> {
    v.as_str().context("无效文本")
}
fn array(v: &Value) -> Result<&[Value]> {
    v.as_array().map(Vec::as_slice).context("无效数组")
}
fn js_sort(rows: &mut [String]) {
    rows.sort_unstable_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
}
fn sha(bytes: &[u8]) -> String {
    crate::collect::hex(&Sha256::digest(bytes))
}

fn insert(table: &mut Samples, item: Value, owner: &str) -> usize {
    if let Some((i, (ids, _))) = table.iter_mut().enumerate().find(|(_, (_, v))| v == &item) {
        if !ids.iter().any(|id| id == owner) {
            ids.push(owner.to_owned());
        }
        return i;
    }
    table.push((vec![owner.to_owned()], item));
    table.len() - 1
}

// region:Examples
struct IndexedSentence {
    digest: String,
    tokens: Vec<String>,
    mark: [u8; 32],
    reference: String,
}
impl IndexedSentence {
    // 省音词可能按不带词首撇号的形式收词。仅在该词自己的例句里补上词头，
    // 保留带撇号的原词形，避免把其他句子的 'em 等误作独立词 em。
    fn for_headword(mut self, head: &str) -> Self {
        if !head.is_empty()
            && self
                .tokens
                .iter()
                .any(|t| t.strip_prefix('\'') == Some(head))
            && !self.tokens.iter().any(|t| t == head)
        {
            self.tokens.push(head.to_owned());
        }
        self
    }

    fn prepare(data: &Value, identity: &Value, reference: &Value) -> Result<Self> {
        let (digest, tokens) = if let Some(sentence) = data.as_str() {
            let simple = crate::tokens::simple(sentence).context("复杂原句未分词")?;
            (sha(sentence.as_bytes()), simple)
        } else {
            (
                string(&data[0])?.to_owned(),
                array(&data[1])?
                    .iter()
                    .map(|t| Ok(string(t)?.to_owned()))
                    .collect::<Result<Vec<_>>>()?,
            )
        };

        Ok(Self {
            digest,
            tokens,
            mark: Sha256::digest(serde_json::to_vec(identity)?).into(),
            reference: serde_json::to_string(reference)?,
        })
    }
}

#[derive(Default)]
struct Sentences {
    registry: HashMap<String, usize>,
    added: Vec<String>,
    refs: Vec<Vec<([u8; 32], String)>>,
    postings: HashMap<String, Vec<usize>>,
}

impl Sentences {
    fn register(&mut self, digest: String) -> Result<usize> {
        let id = self.registry.len();
        ensure!(
            digest.len() == 64 && self.registry.insert(digest, id).is_none(),
            "重复或无效的原句编号"
        );
        self.refs.push(Vec::new());
        Ok(id)
    }

    fn append(&mut self, record: IndexedSentence) -> Result<()> {
        let IndexedSentence {
            digest,
            tokens,
            mark,
            reference,
        } = record;
        let id = if let Some(&id) = self.registry.get(&digest) {
            id
        } else {
            self.added.push(digest.clone());
            self.register(digest)?
        };
        let refs = &mut self.refs[id];
        if !refs.iter().any(|(prev, _)| prev == &mark) {
            refs.push((mark, reference));
        }
        for token in tokens {
            let list = self.postings.entry(token).or_default();
            if list.last() != Some(&id) {
                list.push(id);
            }
        }
        Ok(())
    }

    fn write(
        mut self,
        root: &Path,
        versions: &Versions,
        count: usize,
        verify: bool,
    ) -> Result<(Vec<String>, Vec<String>, usize)> {
        let active = self.refs.iter().filter(|r| !r.is_empty()).count();
        self.refs
            .par_chunks(1024)
            .enumerate()
            .try_for_each(|(i, chunk)| -> Result<()> {
                let mut text = String::from("document.currentScript.records = [");
                for (j, refs) in chunk.iter().enumerate() {
                    if j > 0 {
                        text.push(',');
                    }
                    match refs.as_slice() {
                        [] => text.push_str("null"),
                        [(_, only)] => text.push_str(only),
                        many => {
                            text.push('[');
                            for (k, (_, row)) in many.iter().enumerate() {
                                if k > 0 {
                                    text.push(',');
                                }
                                text.push_str(row);
                            }
                            text.push(']');
                        }
                    }
                }
                text.push_str("];\n");
                shards::emit(
                    verify,
                    root,
                    versions,
                    EXAMPLES,
                    &format!("sentences-{i}"),
                    &text,
                )
            })?;
        drop(self.refs);
        drop(self.registry);
        let mut keys = self.postings.keys().cloned().collect::<Vec<_>>();
        js_sort(&mut keys);
        let mut parts = vec![Vec::new(); count];
        for word in &keys {
            let mut list = self.postings.remove(word).context("例句倒排缺失")?;
            list.sort_unstable();
            list.dedup();
            for i in (1..list.len()).rev() {
                list[i] -= list[i - 1];
            }
            parts[bucket(word, count)].push(format!(
                "{}:{}",
                serde_json::to_string(word)?,
                serde_json::to_string(&list)?
            ));
        }
        parts
            .into_par_iter()
            .enumerate()
            .try_for_each(|(i, rows)| {
                shards::emit(
                    verify,
                    root,
                    versions,
                    EXAMPLES,
                    &format!("words-{i}"),
                    &format!("document.currentScript.records = {{{}}};\n", rows.join(",")),
                )
            })?;
        Ok((keys, self.added, active))
    }
}
// endregion

// region:Terms
#[derive(Default)]
struct Term {
    word: String,
    key: String,
    readings: Vec<String>,
    listings: Vec<Vec<Value>>,
    senses: Samples,
    examples: Samples,
    registers: Samples,
    evidence: Map<String, Value>,
    sources: Map<String, Value>,
    tokens: Vec<Value>,
}

impl Term {
    fn add(&mut self, entry: Input) -> Result<()> {
        let (
            word,
            key,
            listing,
            readings,
            meaning,
            examples,
            primary,
            mut evidence,
            count,
            locations,
            registers,
            tokens,
        ) = entry;
        if self.key.is_empty() {
            self.word = word;
            self.key = key;
        } else {
            ensure!(key == self.key, "词形编号冲突");
        }
        let owner = string(listing.first().context("未登记的词条归属")?)?;
        for reading in readings {
            if !self.readings.contains(&reading) {
                self.readings.push(reading);
            }
        }
        insert(&mut self.senses, meaning, owner);
        for register in registers {
            insert(&mut self.registers, register, owner);
        }
        ensure!(examples.len() == tokens.len(), "例句数量不符");
        let mut positions = Vec::new();
        for (sample, data) in examples.into_iter().zip(tokens) {
            let index = insert(&mut self.examples, sample, owner);
            if index == self.tokens.len() {
                self.tokens.push(data);
            }
            positions.push(index);
        }
        let first = positions.get(primary).context("缺少代表例句")?;
        self.sources.entry(owner).or_insert_with(|| {
            if locations.is_null() {
                json!([first, count])
            } else {
                json!([first, count, locations])
            }
        });
        if !evidence.is_null() {
            if owner != "gta" {
                for row in evidence.as_array_mut().context("无效的证据")? {
                    if !row[3].is_null() {
                        let n = usize::try_from(row[3].as_u64().context("无效例句位置")?)?;
                        row[3] = json!(positions.get(n).context("例句位置越界")?);
                    }
                }
            }
            self.evidence.insert(owner.to_owned(), evidence);
        }
        self.listings.push(listing);
        Ok(())
    }
    fn review(&mut self, reviewed: Value, inactive: &HashSet<String>) -> Result<()> {
        let rows: Samples = serde_json::from_value(reviewed)?;
        let owners = rows.iter().flat_map(|r| &r.0).collect::<HashSet<_>>();
        for (ids, _) in &mut self.senses {
            ids.retain(|id| !owners.contains(id));
        }
        self.senses.retain(|(ids, _)| !ids.is_empty());
        for (ids, meaning) in rows {
            for id in ids {
                if inactive.contains(&id) {
                    continue;
                }
                ensure!(
                    self.sources.contains_key(&id),
                    "校对义项缺少作品 {} {id}",
                    self.key
                );
                insert(&mut self.senses, meaning.clone(), &id);
            }
        }
        Ok(())
    }

    // 先用原始证据生成稳定例句 ID。公开数据只保留展示和站内定位需要的字段。
    fn compact_examples(&mut self) -> Result<()> {
        for (owners, sample) in &mut self.examples {
            if !sample[6].is_null() {
                let scene = sample[6].as_array_mut().context("场景格式无效")?;
                ensure!(matches!(scene.len(), 2 | 3 | 5), "场景字段数量错误");
                let phrases = (scene.len() == 5).then(|| scene[4].take());
                scene.truncate(2);
                if let Some(v) = phrases.filter(|v| v.as_array().is_some_and(|a| !a.is_empty())) {
                    scene.push(v);
                }
            }
            if !sample[4].is_null() {
                let pair = sample[4][1].as_array_mut().context("双语定位格式无效")?;
                ensure!(matches!(pair.len(), 2 | 5), "双语定位字段数量错误");
                pair.truncate(2);
                crate::definitions::compact_gta(&self.key, owners, sample)?;
            }
        }
        Ok(())
    }

    fn index(&self, sentences: &mut Vec<IndexedSentence>) -> Result<Map<String, Value>> {
        let mut locations = vec![Vec::new(); self.examples.len()];
        for (project, list) in &self.evidence {
            if project == "gta" {
                continue;
            }
            for row in array(list)? {
                if let Some(i) = row[3].as_u64() {
                    locations
                        .get_mut(usize::try_from(i)?)
                        .context("证据位置越界")?
                        .push(format!("{project}:{}", string(&row[0])?));
                }
            }
        }
        let mut anchors = Vec::new();
        for ((ids, s), mut sources) in self.examples.iter().zip(locations) {
            js_sort(&mut sources);
            let label = if sources.is_empty() {
                &s[0]
            } else {
                &Value::Null
            };
            anchors.push(json!([
                ids,
                label,
                s[1],
                s[3][0],
                s[4][1][0],
                s[6],
                (!sources.is_empty()).then_some(sources)
            ]));
        }
        let mut keys = Map::new();
        for (i, ((ids, s), anchor)) in self.examples.iter().zip(&anchors).enumerate() {
            let full = json!([ids, s[0], s[1], s[2], s[3], s[4][1][0], s[4][2], s[5], s[6]]);
            let selected = if anchors.iter().filter(|v| *v == anchor).nth(1).is_some() {
                &full
            } else {
                anchor
            };
            let key = sha(&serde_json::to_vec(selected)?)[..16].to_owned();
            let data = &self.tokens[i];
            let sentence = IndexedSentence::prepare(data, &full, &json!([self.key, key]))?;
            // 简单句不含词首撇号，不再扫描其词表。
            sentences.push(if data.is_array() {
                sentence.for_headword(&self.key)
            } else {
                sentence
            });
            ensure!(
                keys.insert(key, json!(i)).is_none(),
                "重复例句编号 {}",
                self.key
            );
        }
        Ok(keys)
    }
}
// endregion

pub enum Output {
    Verify,
    Stage,
    Publish { incremental: bool },
}
pub struct Assembly {
    pub folders: shards::Folders,
    pub rows: Vec<Value>,
    pub registry: (Vec<String>, Vec<String>, usize),
}

// 保留所有权，目录与例句按原序返回。只有外部管道需要重新编码整个结果。
struct Listing(String, String, Samples, Vec<Vec<Value>>, u8);
impl Listing {
    fn into_value(self) -> Value {
        let Self(word, ipa, senses, titles, register) = self;
        let senses = senses
            .into_iter()
            .map(|(owners, text)| {
                Value::Array(vec![
                    Value::Array(owners.into_iter().map(Value::String).collect()),
                    text,
                ])
            })
            .collect();
        Value::Array(vec![
            Value::String(word),
            Value::String(ipa),
            Value::Array(senses),
            Value::Array(titles.into_iter().map(Value::Array).collect()),
            register.into(),
        ])
    }
}
pub fn run(
    mode: Output,
    root: &Path,
    index: crate::definitions::Index,
    work: &str,
    input: impl io::Read,
) -> Result<Assembly> {
    let verify = matches!(mode, Output::Verify);
    let root = root.canonicalize()?;
    let mut lines = io::BufReader::with_capacity(256 * 1024, input).lines();
    let (defs,catalogue,examples,n_defs,n_catalogue,n_examples,inactive,mut reviews):Config=
        serde_json::from_str(&lines.next().context("缺少构建配置")??)?;
    ensure!(
        [n_defs, n_catalogue, n_examples]
            .iter()
            .all(|n| (1..=65536).contains(n)),
        "分片数无效"
    );
    let mut sentences = Sentences::default();
    ensure!(
        work.starts_with("daily-io-") && crate::publish::valid_stem(work),
        "批次目录无效"
    );
    let dir_path =
        crate::publish::under(&root, &format!(".local-game-inputs/{work}"))?.canonicalize()?;
    let mut end = None;
    for line in lines {
        let line = line?;
        ensure!(end.is_none(), "提交标记后还有输入");
        let (rank, row) = line.split_once('\t').context("缺少词条顺序")?;
        match rank {
            "registry" => {
                for hash in serde_json::from_str::<Vec<String>>(row)? {
                    sentences.register(hash)?;
                }
            }
            "passage" => {
                let (data, reference): (Value, Value) = serde_json::from_str(row)?;
                sentences.append(IndexedSentence::prepare(&data, &reference, &reference)?)?;
            }
            "end" => end = Some(serde_json::from_str::<(usize, usize)>(row)?),
            _ => anyhow::bail!("未知的词条输入"),
        }
    }
    let (total, size) = end.context("词条输入中断")?;
    ensure!(total > 0 && (1..=16384).contains(&size), "分批参数无效");
    let mut dir = vec![Vec::<String>::new(); n_catalogue];
    let mut parts = vec![Vec::<String>::new(); n_defs];
    let mut listings = Vec::with_capacity(total);
    for block in 0..total.div_ceil(size) {
        let base = block * size;
        let mut terms = vec![Vec::new(); (total - base).min(size)];
        let file = crate::publish::under(&dir_path, &block.to_string())?;
        // 每块最多 4096 个词形。借用同一缓冲区中的行，避免每条暂存记录再复制两次。
        let input = std::fs::read_to_string(file)?;
        for line in input.lines() {
            let (rank, row) = line.split_once('\t').context("缺少词形编号")?;
            let index = rank
                .parse::<usize>()?
                .checked_sub(base)
                .context("词形分片错位")?;
            terms.get_mut(index).context("词形编号越界")?.push(row);
        }
        // 昂贵的分词、证据摘要和详情编码按块并行，最后按稳定词序分配句子编号。
        let terms = terms
            .into_par_iter()
            .enumerate()
            .map(|(offset, lines)| -> Result<_> {
                let mut term = Term::default();
                for row in lines {
                    term.add(serde_json::from_str(row)?)?;
                }
                let i = base + offset;
                ensure!(!term.key.is_empty(), "词形编号不连续 {i}");
                if let Some(reviewed) = reviews.get(&term.key).cloned() {
                    term.review(reviewed, &inactive)?;
                }
                let mut records = Vec::with_capacity(term.examples.len());
                let keys = term.index(&mut records)?;
                term.compact_examples()?;
                for (i, (owners, sample)) in term.examples.iter_mut().enumerate() {
                    index
                        .compact(&term.evidence, i, owners, sample)
                        .with_context(|| format!("词条例句 {} 第 {} 条", term.key, i + 1))?;
                }
                let key = serde_json::to_string(&term.key)?;
                term.senses.shrink_to_fit();
                term.listings.shrink_to_fit();
                for members in &mut term.listings {
                    members.shrink_to_fit();
                }
                let listing = Listing(
                    term.word,
                    term.readings.join(", "),
                    term.senses,
                    term.listings,
                    u8::from(!term.registers.is_empty()),
                );
                let row = serde_json::to_string(&(
                    term.readings,
                    term.examples,
                    term.registers,
                    term.evidence,
                    term.sources,
                    keys,
                ))?;
                Ok((term.key, listing, records, format!("{key}:{row}")))
            })
            .collect::<Result<Vec<_>>>()?;
        for (key, listing, records, row) in terms {
            reviews.remove(&key);
            for record in records {
                sentences.append(record)?;
            }
            listings.push(listing);
            parts[bucket(&key, n_defs)].push(row);
        }
    }
    drop(index);
    for (word, review) in reviews {
        for row in array(&review)? {
            for owner in array(&row[0])? {
                ensure!(inactive.contains(string(owner)?), "校对词形未收录 {word}");
            }
        }
    }
    let registry = sentences.write(&root, &examples, n_examples, verify)?;
    crate::release_workspaces();
    let rows = listings
        .into_iter()
        .map(Listing::into_value)
        .collect::<Vec<_>>();
    for row in &rows {
        let key = crate::spelling(string(&row[0])?);
        dir[bucket(&key, n_catalogue)].push(serde_json::to_string(row)?);
    }
    let mut updated = shards::Folders::new();
    for (folder, versions, rows, open, close) in [
        (WORDS, defs, parts, "{", "}"),
        (CATALOGUE, catalogue, dir, "[", "]"),
    ] {
        let files = rows
            .into_par_iter()
            .enumerate()
            .map(|(i, mut items)| -> Result<_> {
                js_sort(&mut items);
                let body = format!("{open}\n{}\n{close}", items.join(",\n"));
                let name = format!("{i}.js");
                if matches!(mode, Output::Publish { incremental: true })
                    && let Some(hash) = shards::matching_version(
                        &root,
                        &versions,
                        folder,
                        &i.to_string(),
                        body.as_bytes(),
                    )?
                {
                    return Ok((name, Some(hash)));
                }
                let text = crate::definitions::encode(&body)?;
                if matches!(mode, Output::Publish { .. })
                    && !root.join(folder).join(&name).try_exists()?
                {
                    return shards::hashed(false, &root, folder, &i.to_string(), &text);
                }
                shards::emit(verify, &root, &versions, folder, &i.to_string(), &text)?;
                Ok((name, None))
            })
            .collect::<Result<Versions>>()?;
        if matches!(mode, Output::Publish { .. }) {
            updated.insert(folder.into(), files);
        }
    }
    Ok(Assembly {
        folders: updated,
        rows,
        registry,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn elided_example_keeps_both_spellings_only_for_its_headword() -> Result<()> {
        let mut sentences = Sentences::default();
        let en = "He was ’sposed to tell 'em.";
        let data = json!([sha(en.as_bytes()), crate::tokens::words(en)]);
        for head in ["tell", "sposed", "sposed"] {
            let reference = json!([head, "sample"]);
            let item = IndexedSentence::prepare(&data, &reference, &reference)?.for_headword(head);
            sentences.append(item)?;
        }
        assert_eq!(sentences.postings["'sposed"], [0]);
        assert_eq!(sentences.postings["sposed"], [0]);
        assert_eq!(sentences.postings["'em"], [0]);
        assert!(!sentences.postings.contains_key("em"));
        assert_eq!(sentences.refs[0].len(), 2);
        let both = json!(["hash", ["'sposed", "sposed"]]);
        let item = IndexedSentence::prepare(&both, &both, &both)?.for_headword("sposed");
        assert_eq!(item.tokens, ["'sposed", "sposed"]);
        Ok(())
    }
    #[test]
    fn publish_only_local_references() {
        let mut term = Term::default();
        for sample in [
            json!([
                "游戏画面原文",
                "a",
                "甲",
                null,
                null,
                null,
                [
                    "街道",
                    "招牌",
                    ["来源", "https://example.org"],
                    "image",
                    ["a b"]
                ]
            ]),
            json!([
                "语言表原文",
                "b",
                "乙",
                null,
                null,
                null,
                ["任务", "本站补译", ["来源", "link"]]
            ]),
            json!([
                "游戏原文",
                null,
                null,
                null,
                ["abc", ["id", 123, 14, 789, 8], "解释"]
            ]),
            json!(["用法例句", "c", "丙", [1, "作者", false]]),
        ] {
            term.examples.push((vec![], sample));
        }
        term.compact_examples().unwrap();
        let rows = term.examples;
        assert_eq!(rows[0].1[6], json!(["街道", "招牌", ["a b"]]));
        assert_eq!(rows[1].1[6], json!(["任务", "本站补译"]));
        assert_eq!(rows[2].1[4], json!(["abc", ["id", 123], "解释"]));
        assert_eq!(rows[3].1[3], json!([1, "作者", false]));
    }

    #[test]
    fn stable_owners_and_dedup() {
        let mut values = vec![];
        for id in ["gta", "gta", "other"] {
            assert_eq!(insert(&mut values, json!("甲"), id), 0);
        }
        assert_eq!(values[0].0, ["gta", "other"]);
        let mut sentences = Sentences::default();
        let item = json!("The cat");
        sentences.register(sha(b"previous")).unwrap();
        for _ in 0..2 {
            sentences
                .append(IndexedSentence::prepare(&item, &item, &item).unwrap())
                .unwrap();
        }
        assert_eq!(sentences.refs[1].len(), 1);
        assert_eq!(sentences.postings["cat"], [1]);
        assert!(sentences.register(sha(b"previous")).is_err());
    }
}
