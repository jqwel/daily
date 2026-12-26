//! 单机与静态站共用原文分片。原文编译和词条生成并行执行，发布时逐片回读验证。
use crate::{
    corpus,
    inventory::digest,
    publish::under,
    shards::{self, Versions},
    store::*,
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rayon::prelude::*;
use rusqlite::Connection;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    time::UNIX_EPOCH,
};

pub const DIR: &str = "shared/game-text";
pub const RECORD_BUCKETS: usize = 512;
const DATE: &str = "date-everything";

// region:Encoding
fn encode_block(bytes: &[u8]) -> Result<String> {
    let compressed = crate::compression::encode(bytes, 7)?;
    Ok(format!(
        "document.currentScript.records = \"{}\";\n",
        STANDARD.encode(compressed)
    ))
}

pub fn decode_block(raw: &str) -> Result<Vec<u8>> {
    let encoded: &str = serde_json::from_str(raw)?;
    crate::compression::decode(&STANDARD.decode(encoded)?, crate::definitions::LIMIT)
}

type Part = (String, Option<String>);
fn emit(s: &Store, stem: &str, bytes: &[u8]) -> Result<Part> {
    if s.incremental
        && let Some(versions) = s.folders.get(DIR)
        && let Some(hash) = shards::matching_version(&s.root, versions, DIR, stem, bytes)?
    {
        return Ok((format!("{stem}.js"), Some(hash)));
    }
    shards::hashed(s.verify, &s.root, DIR, stem, &encode_block(bytes)?)
}

// 只在当前 SQLite 行有效期内借用原文。两类分片共用四列正文和可选的第五列译注。
struct Record<'a> {
    en: &'a str,
    zh: &'a str,
    label: &'a str,
    place: &'a str,
    note: Option<[String; 2]>,
}

impl Record<'_> {
    fn append(&self, block: &mut Vec<u8>) -> Result<()> {
        if let Some(note) = &self.note {
            serde_json::to_writer(block, &(self.en, self.zh, self.label, self.place, note))?;
        } else {
            serde_json::to_writer(block, &(self.en, self.zh, self.label, self.place))?;
        }
        Ok(())
    }
}

fn emit_blocks(s: &Store, id: &str, blocks: Vec<Vec<u8>>, close: u8) -> Result<Versions> {
    blocks
        .into_par_iter()
        .enumerate()
        .map(|(i, mut data)| {
            data.push(close);
            emit(s, &format!("{id}-{i}"), &data)
        })
        .collect()
}

// 同一条原文可以被多条例句共用，偏移 0 也是有效位置。
fn referenced_ids(examples: &Value) -> Result<HashMap<usize, &str>> {
    let mut keys = HashMap::new();
    for (word, row) in obj(examples)? {
        let row = arr(row)?;
        if row.len() == 2 {
            continue;
        }
        ensure!(row.len() >= 5, "例句定位损坏 {word}");
        let id = string(&row[0])?;
        let offset = num(&row[1])?;
        ensure!(
            keys.insert(offset, id).is_none_or(|old| old == id),
            "GTA 例句冲突 {word}"
        );
    }
    Ok(keys)
}

// 例句分片也要展示原文上的校注。只解析被引用的行，独立例句没有词频索引行。
fn sample_notes(raw: &str, wanted: &[(usize, &str)]) -> Result<Vec<(usize, Value)>> {
    let index: HashMap<usize, &serde_json::value::RawValue> =
        serde_json::from_str(shards::payload(raw)?)?;
    let mut notes = Vec::new();
    for &(offset, id) in wanted {
        let Some(line) = index.get(&offset) else {
            continue;
        };
        let row: Value = serde_json::from_str(line.get())?;
        ensure!(
            matches!(arr(&row)?.len(), 5 | 6) && row[0] == id,
            "GTA 例句版本不符 {id} / {offset}"
        );
        if !row[5].is_null() && !string(&row[5])?.is_empty() {
            notes.push((offset, row[5].clone()));
        }
    }
    Ok(notes)
}

pub fn gta_examples(s: &Store, examples: &mut Value) -> Result<()> {
    let mut pages = HashMap::<usize, Vec<_>>::new();
    for (offset, id) in referenced_ids(examples)? {
        pages.entry(offset / 65536).or_default().push((offset, id));
    }
    let notes: HashMap<usize, Value> = pages
        .into_par_iter()
        .map(|(page, wanted)| {
            let file = format!("{}/{page}.js", crate::gta_index::DIR);
            sample_notes(&s.text(&file)?, &wanted).with_context(|| file)
        })
        .collect::<Result<Vec<_>>>()?
        .into_iter()
        .flatten()
        .collect();
    inherit_notes(examples, &notes)
}

fn inherit_notes(examples: &mut Value, notes: &HashMap<usize, Value>) -> Result<()> {
    for row in examples
        .as_object_mut()
        .context("GTA 例句表无效")?
        .values_mut()
    {
        let fields = row.as_array_mut().context("GTA 例句无效")?;
        if fields.len() >= 5
            && fields.get(5).is_none_or(Value::is_null)
            && let Some(note) = notes.get(&num(&fields[1])?)
        {
            // 例句专属译注优先，不能覆盖第七列的本站例句。
            if fields.len() == 5 {
                fields.push(note.clone());
            } else {
                fields[5] = note.clone();
            }
        }
    }
    Ok(())
}

// 未进入词频索引的独立例句只用于例句配对，不参与出处分页或计数。
fn standalone_example<'a>(local: &'a Value, word: &str, id: &str) -> Result<&'a Value> {
    let pair = &local[word];
    ensure!(
        arr(pair)?.len() == 3 && pair[0] == id && pair[1].is_string() && pair[2].is_string(),
        "独立例句版本不符 {word}"
    );
    Ok(pair)
}

// GTA 的偏移沿用原有 64 KiB 分区，单次请求取得英中原句、分类和可选校注。
fn gta(s: &Store) -> Result<Versions> {
    let dir = crate::gta_index::DIR;
    let files = s.folders.get(dir).context("缺少 GTA 出处清单")?;
    let examples = s.load(&format!("{GTA}/extra-examples.js"))?;
    let keys = referenced_ids(&examples)?;
    let mut citations = HashMap::<usize, BTreeMap<usize, &str>>::new();
    for (word, row) in obj(&examples)? {
        if arr(row)?.len() > 2 {
            let offset = num(&row[1])?;
            let page = offset / 65536;
            ensure!(
                files.contains_key(&format!("{page}.js")),
                "例句所在分区缺失 {word}"
            );
            citations.entry(page).or_default().insert(offset, word);
        }
    }
    let local = s.load(&format!("{GTA}/local-game-examples.js"))?;
    files
        .par_iter()
        .map(|(name, _)| {
            let n: usize = name
                .strip_suffix(".js")
                .context("GTA 原文分片名无效")?
                .parse()?;
            let index = s.load(&format!("{dir}/{name}"))?;
            let mut source = s.load(&format!("{GTA}/local-source/chunks/{name}"))?;
            let mut block = serde_json::Map::new();
            for (offset, loc) in obj(&index)? {
                let at = offset.parse::<usize>()?;
                ensure!(at / 65536 == n, "GTA 原文位置越界");
                let mut pair = source[offset].take();
                let pair = pair.as_array_mut().context("缺少 GTA 英中配对")?;
                ensure!(
                    pair.len() == 3
                        && pair[0] == loc[0]
                        && pair[1].is_string()
                        && pair[2].is_string(),
                    "GTA 原文不符 {offset}"
                );
                // 只有例句配对需要在浏览器再次核验 ID。完整编号仍保存在离线索引。
                if let Some(id) = keys.get(&at) {
                    ensure!(pair[0] == *id, "GTA 例句版本不符 {offset}");
                } else {
                    pair[0] = Value::Null;
                }
                pair.push(loc[2].clone());
                if !loc[5].is_null() {
                    pair.push(loc[5].clone());
                }
                block.insert(offset.clone(), Value::Array(std::mem::take(pair)));
            }
            if let Some(rows) = citations.get(&n) {
                for (&offset, &word) in rows {
                    let key = offset.to_string();
                    if !block.contains_key(&key) {
                        let pair = standalone_example(&local, word, keys[&offset])?;
                        block.insert(key, pair.clone());
                    }
                }
            }
            emit(s, &format!("gta-{n}"), &serde_json::to_vec(&block)?)
        })
        .collect()
}

fn records(
    db: &Connection,
    id: &str,
    mut accept: impl FnMut(String, Record<'_>) -> Result<()>,
) -> Result<usize> {
    let mut query =
        db.prepare("SELECT id,en,zh,label,place,note FROM records WHERE project=? ORDER BY id")?;
    let mut cursor = query.query([id])?;
    let mut count = 0;
    while let Some(r) = cursor.next()? {
        let key: String = r.get(0)?;
        let en = r.get_ref(1)?.as_str()?;
        ensure!(
            !key.is_empty() && !en.trim().is_empty(),
            "原文缺失 {id}#{key}"
        );
        let note = r
            .get_ref(5)?
            .as_str_or_null()?
            .filter(|&v| v != "null")
            .map(serde_json::from_str)
            .transpose()
            .with_context(|| format!("译注损坏 {id}#{key}"))?;
        accept(
            key,
            Record {
                en,
                zh: r.get_ref(2)?.as_str()?,
                label: r.get_ref(3)?.as_str()?,
                place: r.get_ref(4)?.as_str()?,
                note,
            },
        )?;
        count += 1;
    }
    ensure!(count != 0, "同构语料库缺少 {id}");
    Ok(count)
}

fn by_id(s: &Store, db: &Connection, id: &str) -> Result<Versions> {
    // SQLite 已按 id 排序。直接顺序追加到分片，避免常驻整部作品的 JSON 树。
    let mut blocks = vec![vec![b'{']; RECORD_BUCKETS];
    let mut keys = HashSet::new();
    let count = records(db, id, |key, row| {
        let part = &mut blocks[shards::bucket(&key, RECORD_BUCKETS)];
        if part.len() > 1 {
            part.push(b',');
        }
        serde_json::to_writer(&mut *part, &key)?;
        part.push(b':');
        row.append(part)?;
        ensure!(keys.insert(key), "原文编号重复 {id}");
        Ok(())
    })?;
    {
        let ids: Vec<String> = serde_json::from_str(shards::payload(
            &s.text(&format!("games/{id}/source-ids.js"))?,
        )?)?;
        use std::sync::atomic::{AtomicBool, Ordering};
        // 各分片只将标记从 false 置为 true，在线程池汇合后再统一读取。
        let used = (0..ids.len())
            .map(|_| AtomicBool::new(false))
            .collect::<Vec<_>>();
        let folder = format!("games/{id}/evidence");
        s.folders[&folder]
            .keys()
            .collect::<Vec<_>>()
            .into_par_iter()
            .try_for_each(|name| -> Result<()> {
                let part = shards::evidence(&s.root, &s.folders, &folder, name)?;
                for deltas in part.values() {
                    let mut offset = 0u32;
                    for &delta in deltas {
                        offset = offset.checked_add_signed(delta).context("出处位置越界")?;
                        used.get(offset as usize)
                            .context("出处位置不存在")?
                            .store(true, Ordering::Relaxed);
                    }
                }
                Ok(())
            })?;
        for (key, used) in ids.iter().zip(used) {
            if !used.into_inner() {
                continue;
            }
            ensure!(keys.contains(key), "本机语料未同步 {id}#{key}");
        }
    }
    eprintln!("{id} · {count} 条原文");
    drop(keys);
    emit_blocks(s, id, blocks, b'}')
}
// endregion

// region:Ink
type InkRefs = HashMap<String, (usize, String)>;

// 整作刷新第一次打包时，新增路径还没有库内编号。只读涉及这些路径的分片，
// 原文、场景与译注沿用正式导入的读取规则。相同路径的每份副本必须一致。
fn pending_ink(
    locations: &crate::locations::Locations,
    size: usize,
    terms: &[Value],
    refs: &InkRefs,
    mut read: impl FnMut(&str, usize) -> Result<Vec<crate::import::Source>>,
) -> Result<BTreeMap<String, crate::import::Source>> {
    let (missing, order) = locations.project(size, |id| Ok(!refs.contains_key(id)))?;
    let mut pending = BTreeMap::new();
    if !missing.contains(&true) {
        return Ok(pending);
    }
    for term in terms {
        let start = num(&term[7])?;
        let count = num(&term[8])?;
        let end = start.checked_add(count).context("原文定位溢出")?;
        let indices = order.get(start..end).context("定位表引用不足")?;
        if !indices.iter().any(|&i| missing[i as usize]) {
            continue;
        }
        let rows = read(string(&term[0])?, start)?;
        ensure!(rows.len() == count, "新增对话分片数量不一致");
        for (i, row) in rows.into_iter().enumerate() {
            let (id, place) = locations.get(start + i, size)?;
            ensure!(
                row.0 == id && row.4 == place && !row.1.trim().is_empty(),
                "新增对话定位或正文不符 {id}"
            );
            if missing[indices[i] as usize] {
                if let Some(prev) = pending.get(id) {
                    ensure!(prev == &row, "新增对话内容冲突 {id}");
                } else {
                    pending.insert(id.to_owned(), row);
                }
            }
        }
    }
    Ok(pending)
}

// 词条仅引用稠密序号。跨作或同作重复的英文句子额外保留共享分组键。
fn ink_locator(refs: &InkRefs, shared: &HashSet<String>, id: &str) -> Result<Value> {
    let (locator, key) = refs.get(id).with_context(|| {
        format!(
            "对话未同步 {DATE}#{id}。请运行 daily review refresh {DATE}，同批修改的其他作品也要一并指定。"
        )
    })?;
    Ok(if shared.contains(key) {
        json!([locator, key])
    } else {
        json!(locator)
    })
}

fn ink(s: &Store, db: &Connection, importing: bool) -> Result<Versions> {
    let dir = "shared/game-source-groups";
    let mut shared = HashSet::new();
    for file in s.folders[dir]
        .keys()
        .filter(|f| f.as_str() != "usage.js" && !f.ends_with("-translations.js"))
    {
        let data = s.load(&format!("{dir}/{file}"))?;
        for k in obj(&data)?.values() {
            shared.insert(string(k)?.to_owned());
        }
    }
    let mut seen = HashSet::new();
    let mut refs = HashMap::new();
    let mut pages = Vec::<Vec<u8>>::new();
    let mut append = |refs: &mut InkRefs, id: String, mut row: Record<'_>| {
        let normalized = crate::tokens::normalized(row.en);
        let key = digest(&normalized)[..16].to_owned();
        if !seen.insert(key.clone()) {
            shared.insert(key.clone());
        }
        let translated = std::iter::once(row.zh)
            .chain(row.note.as_ref().map(|note| note[1].as_str()))
            .any(crate::tokens::has_chinese_text);
        let rank = refs.len();
        ensure!(rank <= (u32::MAX >> 1) as usize, "对话编号超出浏览器范围");
        ensure!(
            refs.insert(id, (rank * 2 + usize::from(translated), key))
                .is_none(),
            "对话原文编号重复"
        );
        if rank.is_multiple_of(256) {
            pages.push(vec![b'[']);
        }
        row.place = row
            .place
            .split_once(" · ")
            .map_or(row.place, |(name, _)| name);
        let page = pages.last_mut().context("缺少对话分片")?;
        if page.len() > 1 {
            page.push(b',');
        }
        row.append(page)
    };
    records(db, DATE, |id, row| append(&mut refs, id, row))?;
    let (size, terms) = crate::games::date_entries(s)?;
    let locations = crate::locations::Locations::open(s)?;
    if importing {
        let mut reader = None;
        let pending = pending_ink(&locations, size, arr(&terms)?, &refs, |key, start| {
            if reader.is_none() {
                reader = Some(crate::sources::Reader::ink_files(s, DATE)?);
            }
            reader
                .as_ref()
                .context("未载入对话分片")?
                .ink(s, DATE, key, start, size, &locations)
        })?;
        for (id, (_, en, zh, label, place, note)) in pending {
            append(
                &mut refs,
                id,
                Record {
                    en: &en,
                    zh: &zh,
                    label: &label,
                    place: &place,
                    note,
                },
            )?;
        }
    }
    let count = refs.len();
    drop(seen);
    // 先核对本批定位，避免在发现未同步的对话前写出无效分片。
    let (items, order) = locations.project(size, |id| ink_locator(&refs, &shared, id))?;
    drop((refs, shared));
    let mut files = emit_blocks(s, DATE, pages, b']')?;
    let mut links = BTreeMap::<usize, BTreeMap<usize, Vec<&Value>>>::new();
    let mut cursor = 0usize;
    for term in arr(&terms)? {
        let start = num(&term[7])?;
        let n = num(&term[8])?;
        ensure!(start == cursor, "原文位置不连续");
        cursor = cursor.checked_add(n).context("原文定位溢出")?;
        let group = order
            .get(start..cursor)
            .context("定位表引用不足")?
            .iter()
            .map(|&i| &items[i as usize])
            .collect();
        ensure!(
            links
                .entry(start / 4096)
                .or_default()
                .insert(start, group)
                .is_none(),
            "原文起点重复"
        );
    }
    ensure!(cursor == locations.len(), "定位表有多余引用");
    let groups = links
        .into_par_iter()
        .map(|(part, items)| emit(s, &format!("ink-{part}"), &serde_json::to_vec(&items)?))
        .collect::<Result<Vec<_>>>()?;
    files.extend(groups);
    eprintln!("{DATE} · {count} 条原文，{cursor} 个引用");
    Ok(files)
}
// endregion

// region:Publication
fn signature(s: &Store) -> Result<Option<String>> {
    let database = crate::sync::database_inputs(s)?;
    if database.is_empty() {
        return Ok(None);
    }
    let mut files = BTreeMap::new();
    for data in [
        "games/date-everything/data.js",
        "games/gta-vi/lexicon/extra-examples.js",
        "games/gta-vi/lexicon/local-game-examples.js",
    ] {
        if s.root.join(data).try_exists()? {
            let meta = fs::metadata(under(&s.root, data)?)?;
            files.insert(
                data.to_owned(),
                (
                    meta.len(),
                    meta.modified()?.duration_since(UNIX_EPOCH)?.as_nanos(),
                ),
            );
        }
    }
    for dir in [
        "games/gta-vi/lexicon/local-source/chunks",
        crate::locations::DIR,
    ] {
        if !s.root.join(dir).is_dir() {
            continue;
        }
        for item in fs::read_dir(under(&s.root, dir)?)? {
            let item = item?;
            let meta = item.metadata()?;
            if meta.is_file()
                && item
                    .path()
                    .extension()
                    .is_some_and(|v| v == "js" || v == "z")
            {
                files.insert(
                    format!("{dir}/{}", item.file_name().to_string_lossy()),
                    (
                        meta.len(),
                        meta.modified()?.duration_since(UNIX_EPOCH)?.as_nanos(),
                    ),
                );
            }
        }
    }
    let maps = s
        .folders
        .iter()
        .filter(|(k, _)| {
            k.ends_with("/evidence")
                || k.ends_with("/source-index/chunks")
                || k.ends_with("/local-source/chunks")
                || k.as_str() == "shared/game-source-groups"
        })
        .collect::<Vec<_>>();
    Ok(Some(digest(&serde_json::to_string(&(
        database,
        files,
        maps,
        &s.inactive,
    ))?)))
}

pub fn plan(s: &Store) -> Result<Versions> {
    plan_for_import(s, &[])
}

pub(crate) fn plan_for_import(s: &Store, imports: &[String]) -> Result<Versions> {
    let current = s.folders.get(DIR);
    let Some(version) = signature(s)? else {
        return current
            .cloned()
            .context("首次生成站内全文前请运行 daily import --all");
    };
    let path = s.root.join(DIR).join("hashed");
    if !s.verify {
        fs::create_dir_all(&path)?;
    }
    ensure!(path.canonicalize()? == path, "原文目录不能使用链接");
    let mut files = Versions::new();
    let start = std::time::Instant::now();
    std::thread::scope(|scope| -> Result<()> {
        let gta = s.active("gta").then(|| scope.spawn(|| gta(s)));
        corpus::snapshot(&s.root, |db, states| {
            ensure!(states == &s.inactive, "作品状态不一致");
            for (id, profile) in obj(&s.profiles)? {
                if s.active(id) && profile["fieldbookNotes"] == true {
                    files.extend(by_id(s, db, id)?);
                }
            }
            if s.active(DATE) {
                files.extend(ink(
                    s,
                    db,
                    !s.verify && imports.iter().any(|id| id == DATE),
                )?);
            }
            Ok(Value::Null)
        })?;
        if let Some(task) = gta {
            files.extend(
                task.join()
                    .map_err(|_| anyhow::anyhow!("GTA 原文打包线程异常"))??,
            );
        }
        Ok(())
    })?;
    ensure!(
        signature(s)?.as_ref() == Some(&version),
        "生成时语料发生变化"
    );
    if s.verify {
        ensure!(current == Some(&files), "站内原文与同构库不一致");
    }
    eprintln!(
        "站内原文 · {} 片 · {:.2} 秒",
        files.len(),
        start.elapsed().as_secs_f64()
    );
    Ok(files)
}
// endregion

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ink_locator_requires_synced_paths_and_preserves_shared_keys() -> Result<()> {
        let refs = InkRefs::from([("known".into(), (0, "group".into()))]);
        let mut shared = HashSet::new();
        let error = ink_locator(&refs, &shared, "new.path")
            .unwrap_err()
            .to_string();
        assert!(error.contains("date-everything#new.path"));
        assert!(error.contains("daily review refresh date-everything"));
        assert_eq!(ink_locator(&refs, &shared, "known")?, json!(0));
        shared.insert("group".into());
        assert_eq!(ink_locator(&refs, &shared, "known")?, json!([0, "group"]));
        Ok(())
    }
    #[test]
    fn pending_ink_reads_only_new_paths_and_checks_every_copy() -> Result<()> {
        let locations = serde_json::from_value(json!({
            "version":1, "size":2, "rows":[["a","对白"],["b","选项"]], "positions":[0,0,1,1]
        }))?;
        let terms = [
            json!(["old", 0, 0, 0, 0, 0, 0, 0, 1]),
            json!(["mixed", 0, 0, 0, 0, 0, 0, 1, 2]),
            json!(["new", 0, 0, 0, 0, 0, 0, 3, 1]),
        ];
        let mut refs = InkRefs::from([("a".into(), (1, "a".into()))]);
        let src = |id: &str, place: &str| -> crate::import::Source {
            (
                id.into(),
                "Yes.".into(),
                "好的。".into(),
                "游戏简中".into(),
                place.into(),
                None,
            )
        };
        let read = |_: &str, start| {
            Ok(match start {
                1 => vec![src("a", "对白"), src("b", "选项")],
                3 => vec![src("b", "选项")],
                _ => panic!("不应重复读取旧分片"),
            })
        };
        let pending = pending_ink(&locations, 2, &terms, &refs, read)?;
        assert_eq!(pending, BTreeMap::from([("b".into(), src("b", "选项"))]));
        for index in 0..4 {
            assert!(
                pending_ink(&locations, 2, &terms, &refs, |key, start| {
                    let mut rows = read(key, start)?;
                    if start == 3 {
                        match index {
                            0 => rows[0].2 = "不行".into(),
                            1 => rows[0].4 = "对白".into(),
                            2 => rows[0].1.clear(),
                            _ => rows.clear(),
                        }
                    }
                    Ok(rows)
                })
                .is_err()
            );
        }
        refs.insert("b".into(), (3, "b".into()));
        assert!(pending_ink(&locations, 2, &terms, &refs, |_, _| unreachable!())?.is_empty());
        Ok(())
    }
    #[test]
    fn gta_notes_are_shared_by_record_and_preserve_specific_examples() -> Result<()> {
        let raw = r#"document.currentScript.records = {"0":["a",0,0,0,1,"说明"],"1":["b",0,0,0,1],"2":["c",0,0,0,1,null]};"#;
        let wanted = [(0, "a"), (1, "b"), (2, "c"), (3, "independent")];
        let notes = sample_notes(raw, &wanted)?.into_iter().collect();
        assert_eq!(notes, HashMap::from([(0, json!("说明"))]));
        assert!(sample_notes(raw, &[(0, "different")]).is_err());
        let mut entries = json!({"a":["a",0,0,0,1],"b":["a",0,0,0,1,null,["en","中文"]],"c":["a",0,0,0,1,"专属"],"d":["en","译"]});
        inherit_notes(&mut entries, &notes)?;
        assert_eq!(entries["a"][5], "说明");
        assert_eq!(entries["b"][5], "说明");
        assert_eq!(entries["b"][6], json!(["en", "中文"]));
        assert_eq!(entries["c"][5], "专属");
        assert_eq!(entries["d"], json!(["en", "译"]));
        Ok(())
    }
    #[test]
    fn source_ids_are_preserved_for_all_paired_examples() {
        let local = json!({"phrase":["record","Hi","你好"]});
        assert_eq!(
            standalone_example(&local, "phrase", "record").unwrap()[2],
            "你好"
        );
        assert!(standalone_example(&local, "phrase", "stale").is_err());
        assert!(standalone_example(&local, "missing", "record").is_err());
        let rows = json!({"a":["one",0,1,2,3], "b":["one",0,1,2,3], "c":["hi","你好"]});
        assert_eq!(referenced_ids(&rows).unwrap(), HashMap::from([(0, "one")]));
        assert!(referenced_ids(&json!({"a":["one",0,1,2,3],"b":["two",0,1,2,3]})).is_err());
        assert!(referenced_ids(&json!({"a":["one",1,2]})).is_err());
    }
    #[test]
    fn compressed_scripts_preserve_bilingual_quotes() {
        let bytes = serde_json::to_vec(&json!(["a\nb", "你好", "</script>"])).unwrap();
        let text = encode_block(&bytes).unwrap();
        assert!(!text.contains("</script>"));
        let data: String = serde_json::from_str(shards::payload(&text).unwrap()).unwrap();
        let compressed = STANDARD.decode(data).unwrap();
        assert_eq!(
            crate::compression::decode(&compressed, bytes.len()).unwrap(),
            bytes
        );
    }
    #[test]
    fn records_reject_empty_or_malformed_content() {
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE records(project,id,en,zh,label,place,note); INSERT INTO records VALUES('a','id','hello','你好','简中','对白','null')").unwrap();
        assert_eq!(
            records(&db, "a", |id, row| {
                assert_eq!(id, "id");
                let mut bytes = Vec::new();
                row.append(&mut bytes)?;
                assert_eq!(
                    serde_json::from_slice::<Value>(&bytes)?,
                    json!(["hello", "你好", "简中", "对白"])
                );
                Ok(())
            })
            .unwrap(),
            1
        );
        assert!(records(&db, "missing", |_, _| Ok(())).is_err());
        db.execute("UPDATE records SET note=?1", [r#"["本站","补译"]"#])
            .unwrap();
        records(&db, "a", |_, row| {
            let mut bytes = Vec::new();
            row.append(&mut bytes)?;
            assert_eq!(
                serde_json::from_slice::<Value>(&bytes)?,
                json!(["hello", "你好", "简中", "对白", ["本站", "补译"]])
            );
            Ok(())
        })
        .unwrap();
        db.execute("UPDATE records SET note='bad'", []).unwrap();
        assert!(records(&db, "a", |_, _| Ok(())).is_err());
    }
}
