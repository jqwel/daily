//! 逐定义分片转换出处。常驻数据仅为定位整数、原文编号和稀疏的同句/译文表。
use crate::shards::{self, Folders, bucket, key_rank, payload, read};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rayon::prelude::*;
use serde::{Serialize, Serializer, ser::SerializeSeq};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    io::{Read, Write},
    path::Path,
};

const GROUPS: &str = "shared/game-source-groups";
pub const OUTPUT: &str = "shared/source-pages";
const DEFINITIONS: &str = "shared/game-words";
const GTA: &str = "games/gta-vi/lexicon/occurrences";
pub type Listings = Vec<(String, Vec<(String, String)>, bool)>;
type Input = (Folders, Listings, usize, usize);

fn array(v: &Value) -> Result<&[Value]> {
    v.as_array().map(Vec::as_slice).context("缺少出处数组")
}
fn text(v: &Value) -> Result<&str> {
    v.as_str().context("缺少文本")
}
fn number(v: &Value) -> Result<usize> {
    Ok(usize::try_from(v.as_u64().context("缺少出处计数")?)?)
}

// region:Evidence
pub fn offsets(encoded: &str) -> Result<Vec<u32>> {
    let mut result = Vec::new();
    let (mut value, mut shift) = (0u64, 0);
    for byte in STANDARD.decode(encoded)? {
        ensure!(shift <= 28, "游戏出处偏移溢出");
        value += u64::from(byte & 127) << shift;
        if byte & 128 != 0 {
            shift += 7;
        } else {
            result.push(u32::try_from(value)?);
            shift = 0;
        }
    }
    ensure!(shift == 0, "游戏出处偏移被截断");
    Ok(result)
}

#[derive(Default)]
struct Evidence {
    ids: Vec<String>,
    positions: HashMap<String, Vec<u32>>,
    channels: HashMap<String, Vec<usize>>,
    groups: HashMap<String, String>,
    gta_rows: HashMap<u32, (bool, Option<String>)>,
    default: Option<bool>,
    overrides: HashMap<String, Option<bool>>,
}
impl Evidence {
    fn load(root: &Path, folders: &Folders, id: &str) -> Result<Self> {
        let mut table = Self::default();
        let dir = if id == "gta" {
            GTA.to_owned()
        } else {
            let path = crate::publish::under(root, &format!("games/{id}/source-ids.js"))?;
            table.ids = serde_json::from_str(payload(&std::fs::read_to_string(path)?)?)?;
            format!("games/{id}/evidence")
        };
        let status = read(root, folders, GROUPS, &format!("{id}-translations.js"))?;
        let mut status: Value = serde_json::from_str(payload(&status)?)?;
        table.default = serde_json::from_value(
            status
                .get_mut("default")
                .context("缺少默认译文状态")?
                .take(),
        )?;
        if id == "gta" {
            // GTA 使用整数偏移。按偏移合并两张稀疏表，避免在每次引用时格式化十进制编号。
            let states: HashMap<u32, Option<bool>> =
                serde_json::from_value(status["overrides"].take())?;
            table.gta_rows = states
                .into_iter()
                .map(|(offset, state)| (offset, (state.unwrap_or(false), None)))
                .collect();
        } else {
            table.overrides = serde_json::from_value(status["overrides"].take())?;
        }
        for name in folders[&dir].keys() {
            if id == "gta" {
                let data = read(root, folders, &dir, name)?;
                let terms: HashMap<String, Vec<String>> = serde_json::from_str(payload(&data)?)?;
                for (term, sets) in terms {
                    let mut positions = Vec::new();
                    let mut counts = Vec::new();
                    for encoded in sets {
                        let list = offsets(&encoded)?;
                        counts.push(list.len());
                        positions.extend(list);
                    }
                    table.channels.insert(term.clone(), counts);
                    table.add_gta(term, positions, name)?;
                }
            } else {
                let terms = shards::evidence(root, folders, &dir, name)?;
                for (term, deltas) in terms {
                    let mut positions = Vec::with_capacity(deltas.len());
                    let mut n = 0u32;
                    for entry in deltas {
                        n = n.checked_add_signed(entry).context("出处位置溢出")?;
                        ensure!((n as usize) < table.ids.len(), "原文编号越界 {id}/{term}");
                        positions.push(n);
                    }
                    ensure!(
                        table.positions.insert(term, positions).is_none(),
                        "定位重复"
                    );
                }
            }
        }
        Ok(table)
    }
    fn add_gta(&mut self, term: String, positions: Vec<u32>, name: &str) -> Result<()> {
        ensure!(
            format!("{}.js", bucket(&term, 256)) == name
                || (name.starts_with("hot-")
                    && format!("{}.js", crate::occurrences::stem(&term)) == name),
            "定位分片错位 {term}/{name}"
        );
        ensure!(self.positions.insert(term, positions).is_none(), "定位重复");
        Ok(())
    }
    fn status(&self, key: &str) -> Option<bool> {
        self.overrides.get(key).copied().unwrap_or(self.default)
    }
}

// 只读已发布或刚生成的定位分片，无需额外数据库。跨作品同句保留原始摘要，
// 其他重复项使用词条内的短编号。独立校验和正常发布共用此入口。
fn ink_groups(root: &Path, folders: &Folders) -> Result<HashSet<String>> {
    let dir = crate::textpacks::DIR;
    let versions = folders.get(dir).context("缺少站内原文清单")?;
    let files = versions
        .keys()
        .filter(|file| file.starts_with("ink-"))
        .collect::<Vec<_>>();
    ensure!(!files.is_empty(), "缺少对话定位分片");
    files
        .par_iter()
        .map(|name| {
            let raw = read(root, folders, dir, name)?;
            let data = crate::textpacks::decode_block(payload(&raw)?)?;
            read_ink_groups(&data)
        })
        .try_reduce(HashSet::new, |mut left, right| {
            left.extend(right);
            Ok(left)
        })
}

fn read_ink_groups(input: &[u8]) -> Result<HashSet<String>> {
    let data: HashMap<usize, Vec<&serde_json::value::RawValue>> = serde_json::from_slice(input)?;
    let mut keys = HashSet::new();
    for raw in data.into_values().flatten() {
        if raw.get().starts_with('[') {
            let (_, key): (u32, String) = serde_json::from_str(raw.get())?;
            keys.insert(key);
        } else {
            serde_json::from_str::<u32>(raw.get())?;
        }
    }
    Ok(keys)
}

fn tables(root: &Path, folders: &Folders) -> Result<HashMap<String, Evidence>> {
    let ids = folders
        .keys()
        .filter_map(|folder| {
            if folder == GTA {
                Some("gta")
            } else {
                folder.strip_prefix("games/")?.strip_suffix("/evidence")
            }
        })
        .collect::<Vec<_>>();
    let mut tables = ids
        .into_par_iter()
        .map(|id| -> Result<_> {
            Ok((
                id.to_owned(),
                Evidence::load(root, folders, id).with_context(|| format!("读取作品 {id}"))?,
            ))
        })
        .collect::<Result<HashMap<_, _>>>()?;
    for file in folders[GROUPS].keys() {
        let Some((id, suffix)) = file.trim_end_matches(".js").rsplit_once('-') else {
            continue;
        };
        let Ok(shard) = suffix.parse::<u32>() else {
            continue;
        };
        let raw = read(root, folders, GROUPS, file)?;
        let groups: HashMap<String, String> = serde_json::from_str(payload(&raw)?)?;
        for (key, group) in groups {
            let position = match id {
                "gta" => {
                    let offset = key.parse::<u32>()?;
                    ensure!(
                        offset / 1048576 == shard && offset.to_string() == key,
                        "同句分片错位 {file}"
                    );
                    if let Some(table) = tables.get_mut(id) {
                        let state = table
                            .gta_rows
                            .entry(offset)
                            .or_insert((table.default.unwrap_or(false), None));
                        ensure!(state.1.replace(group).is_none(), "同句重复 {file}");
                    }
                    continue;
                }
                "missions" => 0,
                _ => key.chars().map(u32::from).sum::<u32>() % 16,
            };
            ensure!(position == shard, "同句分片错位 {file}");
            if let Some(table) = tables.get_mut(id) {
                ensure!(table.groups.insert(key, group).is_none(), "同句重复 {file}");
            }
        }
    }
    Ok(tables)
}
// endregion

// region:Grouping
#[derive(Default)]
struct Part {
    length: usize,
    translated: Vec<usize>,
    other: Vec<usize>,
    duplicates: BTreeMap<usize, Value>,
    first: BTreeMap<usize, String>,
}
impl Part {
    fn append(&mut self, translated: bool) {
        let spans = if translated {
            &mut self.translated
        } else {
            &mut self.other
        };
        if spans.last() == Some(&self.length) {
            spans.pop();
        } else {
            spans.push(self.length);
        }
        self.length += 1;
        spans.push(self.length);
    }
}

// 下标稠密时省掉十进制键。空位编码为 null，与合法的分组 0 和原文位置 0 区分。
// 直接写入序列化器，避免为高频词的每一个空位创建 Value。
struct Slots<'a, T>(&'a BTreeMap<usize, T>, usize);
impl<T: Serialize> Serialize for Slots<'_, T> {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let Self(rows, limit) = self;
        let Some((&last, _)) = rows.last_key_value() else {
            return rows.serialize(serializer);
        };
        if rows.len() < 4 || last >= rows.len().saturating_mul(*limit) || last >= 200_000 {
            return rows.serialize(serializer);
        }
        let mut seq = serializer.serialize_seq(Some(last + 1))?;
        let mut next = 0;
        for (&index, value) in *rows {
            for _ in next..index {
                seq.serialize_element(&())?;
            }
            seq.serialize_element(value)?;
            next = index + 1;
        }
        seq.end()
    }
}
impl Serialize for Part {
    fn serialize<S: Serializer>(&self, serializer: S) -> Result<S::Ok, S::Error> {
        let mut row = serializer.serialize_seq(None)?;
        row.serialize_element(&self.length)?;
        row.serialize_element(&self.translated)?;
        row.serialize_element(&self.other)?;
        if !self.duplicates.is_empty() || !self.first.is_empty() {
            row.serialize_element(&Slots(&self.duplicates, 16))?;
        }
        if !self.first.is_empty() {
            row.serialize_element(&Slots(&self.first, 2))?;
        }
        row.end()
    }
}
#[derive(Default)]
struct Plan<'a> {
    parts: Vec<Part>,
    seen: HashMap<&'a str, (usize, usize, usize)>,
    ink: Option<&'a HashSet<String>>,
}
impl<'a> Plan<'a> {
    fn append(&mut self, translated: bool, group: Option<&'a String>) {
        let i = self.parts.len() - 1;
        let offset = self.parts[i].length;
        self.parts[i].append(translated);
        let Some(group) = group else { return };
        if self.ink.is_some_and(|keys| keys.contains(group)) {
            self.parts[i].duplicates.insert(offset, json!(group));
        } else if let Some(&(first, at, n)) = self.seen.get(group.as_str()) {
            // 对话独立记录使用非负整数，负数与这些编号及跨作字符串均不相交。
            let key = if self.ink.is_some() {
                json!(-1 - (n as i64))
            } else {
                json!(n)
            };
            self.parts[first]
                .duplicates
                .entry(at)
                .or_insert_with(|| key.clone());
            self.parts[i].duplicates.insert(offset, key);
        } else {
            self.seen.insert(group, (i, offset, self.seen.len()));
        }
    }
}
fn feed<'a>(
    plan: &mut Plan<'a>,
    table: &'a Evidence,
    word: &str,
    refs: &Value,
    examples: &[Value],
    id: &str,
    folders: &Folders,
) -> Result<()> {
    let positions = table
        .positions
        .get(word)
        .with_context(|| format!("缺少定位 {word}"))?;
    if id == "gta" {
        let counts = &table.channels[word];
        let refs = array(refs)?;
        ensure!(
            counts.len() <= refs.len()
                && counts
                    .iter()
                    .zip(refs)
                    .all(|(&n, r)| r.as_u64() == Some(n as u64)),
            "GTA 出处数量不一致 {word}"
        );
        let fallback = (table.default.unwrap_or(false), None);
        for offset in positions {
            let (translated, key) = table
                .gta_rows
                .get(offset)
                .map_or(fallback, |(status, key)| (*status, key.as_ref()));
            plan.append(translated, key);
        }
        return Ok(());
    }
    let mut samples = Vec::new();
    for row in array(refs)? {
        let key = text(&row[0])?;
        let index = number(&row[3])?;
        let item = examples.get(index).context("例句下标越界")?;
        let sample = &item[1];
        let (clipped, has) = if sample[1].is_array() {
            ensure!(array(&item[0])? == [id], "例句归属不符");
            let files = folders.get(crate::textpacks::DIR).context("缺少原文清单")?;
            (
                sample[1][3] == true,
                crate::definitions::validate_link(files, id, refs, index, &sample[1])?,
            )
        } else {
            (
                crate::definitions::clipped(text(&sample[1])?),
                crate::definitions::sample_translated(sample),
            )
        };
        samples.push((key, clipped, has, false));
    }
    for clipped in [false, true] {
        for &(key, cut, has, _) in &samples {
            if cut == clipped {
                plan.append(
                    if cut {
                        table.status(key).unwrap_or(has)
                    } else {
                        has
                    },
                    table.groups.get(key),
                );
            }
        }
    }
    // 长词条的首屏直接携带记录编号。按译文优先顺序选取，保留原偏移以便跨作品排序。
    let mut first = [Vec::new(), Vec::new()];
    for &offset in positions {
        let key = &table.ids[offset as usize];
        let mut found = false;
        for sample in &mut samples {
            if sample.0 == key {
                sample.3 = true;
                found = true;
            }
        }
        if !found {
            let translated = table.status(key).unwrap_or(false);
            let tier = &mut first[usize::from(!translated)];
            if positions.len() > 20 && tier.len() < 20 {
                tier.push((plan.parts.last().unwrap().length, key));
            }
            plan.append(translated, table.groups.get(key));
        }
    }
    ensure!(samples.iter().all(|s| s.3), "例句无对应的原文 {word}");
    let part = plan.parts.last_mut().unwrap();
    part.first.extend(
        first
            .into_iter()
            .flatten()
            .take(20)
            .map(|(n, key)| (n, key.clone())),
    );
    Ok(())
}
// endregion

pub fn run(root: &Path, input: impl Read, output: impl Write) -> Result<()> {
    plan(root, input)?.stage(root, output, false, false)
}

pub struct PageSet {
    versions: shards::Versions,
    parts: Vec<Vec<(u32, String)>>,
    count: usize,
    links: usize,
}

// 保留标准输入协议供独立对照工具使用。
pub fn plan(root: &Path, mut input: impl Read) -> Result<PageSet> {
    let root = root.canonicalize()?;
    let mut bytes = Vec::new();
    input.read_to_end(&mut bytes)?;
    let (folders, listings, definitions, pages): Input = serde_json::from_slice(&bytes)?;
    drop(bytes);
    compute(&root, &folders, listings, definitions, pages)
}

// 直接接收同一快照的目录，避免在 Rust 模块之间重复序列化。
pub fn compute(
    root: &Path,
    folders: &Folders,
    listings: Listings,
    definitions: usize,
    pages: usize,
) -> Result<PageSet> {
    ensure!(
        pages > 256 && pages <= 4096 && definitions <= 65536 && folders.contains_key(GROUPS),
        "出处分片配置无效"
    );
    ensure!(definitions > 0, "词条分片数不能为零");
    let workers = std::thread::available_parallelism()?.get().min(6);
    let chunk = definitions.div_ceil(workers);
    let mut blocks = (0..definitions.div_ceil(chunk))
        .map(|_| HashMap::new())
        .collect::<Vec<_>>();
    for (term, owners, ink) in listings {
        let block = bucket(&term, definitions) / chunk;
        ensure!(
            blocks[block].insert(term, (owners, ink)).is_none(),
            "词形重复"
        );
    }
    let has_ink = blocks
        .iter()
        .any(|block| block.values().any(|(_, ink)| *ink));
    let (tables, shared) = rayon::join(
        || tables(root, folders),
        || {
            if has_ink {
                ink_groups(root, folders)
            } else {
                Ok(HashSet::new())
            }
        },
    );
    let (tables, shared) = (tables?, shared?);
    let mut parts = vec![Vec::new(); pages];
    let (mut count, mut links) = (0, 0);
    std::thread::scope(|scope| -> Result<()> {
        let jobs = blocks
            .into_iter()
            .enumerate()
            .map(|(i, block)| {
                let range = i * chunk..((i + 1) * chunk).min(definitions);
                let tables = &tables;
                let shared = &shared;
                scope.spawn(move || process(root, folders, tables, shared, block, range, pages))
            })
            .collect::<Vec<_>>();
        // 并行读取互不重叠的词条分片，按原始编号顺序归并。
        for job in jobs {
            let result = job
                .join()
                .map_err(|_| anyhow::anyhow!("出处处理线程异常"))??;
            links += result.links;
            count += result.count;
            for (part, rows) in parts.iter_mut().zip(result.parts) {
                part.extend(rows);
            }
        }
        Ok(())
    })?;
    drop(tables);
    Ok(PageSet {
        versions: folders[OUTPUT].clone(),
        parts,
        count,
        links,
    })
}

impl PageSet {
    pub fn stage(
        self,
        root: &Path,
        mut output: impl Write,
        verify: bool,
        incremental: bool,
    ) -> Result<()> {
        let root = root.canonicalize()?;
        let Self {
            versions,
            parts,
            count,
            links,
        } = self;
        parts
            .into_par_iter()
            .enumerate()
            .try_for_each(|(i, mut part)| -> Result<()> {
                part.sort_by_key(|x| x.0);
                let body = part.into_iter().map(|x| x.1).collect::<Vec<_>>().join(",");
                let body = format!("{{{body}}}");
                if incremental
                    && shards::matching_version(
                        &root,
                        &versions,
                        OUTPUT,
                        &i.to_string(),
                        body.as_bytes(),
                    )?
                    .is_some()
                {
                    return Ok(());
                }
                shards::emit(
                    verify,
                    &root,
                    &versions,
                    OUTPUT,
                    &i.to_string(),
                    &crate::definitions::encode(&body)?,
                )
            })?;
        writeln!(
            output,
            "{}",
            json!({"sourcePageWords":count,"links":links,"verify":verify})
        )?;
        Ok(())
    }
}

type Terms = HashMap<String, (Vec<(String, String)>, bool)>;
struct Block {
    parts: Vec<Vec<(u32, String)>>,
    count: usize,
    links: usize,
}
fn process(
    root: &Path,
    folders: &Folders,
    tables: &HashMap<String, Evidence>,
    shared: &HashSet<String>,
    mut listings: Terms,
    range: std::ops::Range<usize>,
    pages: usize,
) -> Result<Block> {
    let mut parts = vec![Vec::new(); pages];
    let (mut count, mut links) = (0usize, 0usize);
    for i in range {
        let raw = read(root, folders, DEFINITIONS, &format!("{i}.js"))?;
        let data: Value = serde_json::from_str(payload(&raw)?)?;
        let mut rows = data
            .as_object()
            .context("词条分片无效")?
            .iter()
            .collect::<Vec<_>>();
        rows.sort_by_key(|(word, _)| key_rank(word));
        for (term, row) in rows {
            let (owners, ink) = listings
                .remove(term)
                .with_context(|| format!("词形缺失或重复 {term}"))?;
            let examples = array(&row[1])?;
            let meta = &row[4];
            let mut plan = Plan {
                ink: ink.then_some(shared),
                ..Default::default()
            };
            let mut ids = Vec::new();
            for (id, word) in owners {
                let n = number(&meta[&id][1])?;
                if n == 0
                    || examples
                        .iter()
                        .filter(|e| {
                            matches!(e[1][0].as_str(), Some("游戏画面原文" | "语言表原文"))
                                && e[0].as_array().is_some_and(|v| v.iter().any(|p| p == &id))
                        })
                        .count()
                        == n
                {
                    continue;
                }
                plan.parts.push(Part::default());
                feed(
                    &mut plan,
                    tables.get(&id).context("作品未加载")?,
                    &word,
                    &row[3][&id],
                    examples,
                    &id,
                    folders,
                )
                .with_context(|| format!("出处定位 {id}/{term}"))?;
                ensure!(
                    plan.parts.last().unwrap().length == n,
                    "出处条数不符 {term}/{id}"
                );
                links = links.checked_add(n).context("出处条数溢出")?;
                ids.push(id);
            }
            if ids.is_empty() {
                continue;
            }
            let total = meta
                .as_object()
                .context("缺少出处归属")?
                .values()
                .try_fold(0usize, |n, r| {
                    n.checked_add(number(&r[1])?).context("总数溢出")
                })?;
            let bucket = if total > 2000 {
                256 + bucket(term, pages - 256)
            } else {
                bucket(term, 256)
            };
            let mut encoded = Vec::new();
            serde_json::to_writer(&mut encoded, term)?;
            encoded.push(b':');
            serde_json::Serializer::new(&mut encoded)
                .collect_map(ids.into_iter().zip(plan.parts))?;
            parts[bucket].push((key_rank(term), String::from_utf8(encoded)?));
            count += 1;
        }
    }
    ensure!(listings.is_empty(), "存在未转换的词形");

    Ok(Block {
        parts,
        count,
        links,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn malformed_and_multibyte() {
        assert_eq!(
            offsets(&STANDARD.encode([0, 1, 128, 1])).unwrap(),
            [0, 1, 129]
        );
        for raw in [&[128][..], &[255, 255, 255, 255, 31], &[128; 6]] {
            assert!(offsets(&STANDARD.encode(raw)).is_err());
        }
    }
    #[test]
    fn preserve_cross_game_groups_and_disjoint_local_numbers() -> Result<()> {
        let keys = read_ink_groups(br#"{"0":[0,2,[3,"shared"],[5,"shared"]]}"#)?;
        assert_eq!(keys.len(), 1);
        assert!(read_ink_groups(br#"{"0":[[1]]}"#).is_err());
        assert!(read_ink_groups(br#"{"0":[false]}"#).is_err());
        let (a, b, c) = ("shared".to_owned(), "single".to_owned(), "other".to_owned());
        let mut plan = Plan {
            ink: Some(&keys),
            ..Plan::default()
        };
        plan.parts.push(Part::default());
        plan.append(true, Some(&a));
        plan.append(true, Some(&b));
        plan.append(false, Some(&c));
        plan.parts.push(Part::default());
        plan.append(true, Some(&c));
        plan.append(false, Some(&c));
        let rows = plan
            .parts
            .into_iter()
            .map(|p| serde_json::to_value(p).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(rows[0][3], json!({"0":"shared","2":-2}));
        assert_eq!(rows[1][3], json!({"0":-2,"1":-2}));
        Ok(())
    }
    #[test]
    fn compact_slots_keep_zero_and_gaps_but_bound_sparse_growth() {
        let mut entries = BTreeMap::from([(0, 0), (2, -1), (3, -1), (7, 0)]);
        assert_eq!(
            json!(Slots(&entries, 2)),
            json!([0, null, -1, -1, null, null, null, 0])
        );
        assert_eq!(json!(Slots(&entries, 1)), json!(entries));
        entries.insert(200_000, 99);
        assert!(json!(Slots(&entries, usize::MAX)).is_object());
    }

    #[test]
    fn duplicates_and_status_runs() {
        let (a, b) = ("a".to_owned(), "b".to_owned());
        let mut plan = Plan::default();
        plan.parts.push(Part::default());
        plan.append(true, Some(&a));
        plan.append(true, Some(&b));
        plan.append(false, None);
        plan.parts.push(Part::default());
        plan.append(false, Some(&b));
        let rows = plan
            .parts
            .into_iter()
            .map(|p| serde_json::to_value(p).unwrap())
            .collect::<Vec<_>>();
        assert_eq!(
            rows,
            [json!([3,[0,2],[2,3],{"1":1}]), json!([1,[],[0,1],{"0":1}])]
        );
    }
}
