//! 词频排名、稳定槽位、分类与检索位置分片。
use crate::{
    collect::{Collections, hash, ratings},
    definitions,
    inventory::digest,
    shards::{bucket, key_rank},
    spelling,
    store::*,
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use indexmap::{IndexMap, IndexSet};
use rayon::prelude::*;
use regex::Regex;
use serde::de::IgnoredAny;
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet},
    fmt::Write,
};

const DIR: &str = "shared/game-titles";
fn pack(s: &Store, file: &str, value: impl serde::Serialize) -> Result<()> {
    let json = serde_json::to_string(&value)?;
    let path = format!("{DIR}/{file}.js");
    if file.starts_with("browse/") {
        definitions::write_packed(s, &path, &json, browse_record)
    } else {
        s.write(
            &path,
            &format!("document.currentScript.records = {json};\n"),
        )
    }
}
// 排序流已用增量编码，短表或熵较高的流再压缩可能变大，按实际发布字节取小。
fn browse_record(json: &str) -> Result<String> {
    let packed = definitions::encode(json)?;
    if packed.len() < "document.currentScript.records = ;\n".len() + json.len() {
        Ok(packed)
    } else {
        Ok(format!("document.currentScript.records = {json};\n"))
    }
}

#[test]
fn browse_tables_only_compress_when_smaller() {
    for table in [
        json!({}),
        json!({"words":"AQAB".repeat(90)}),
        json!("BCEF".repeat(300)),
    ] {
        let raw = format!("document.currentScript.records = {table};\n");
        let published = browse_record(&table.to_string()).unwrap();
        assert!(published.len() <= raw.len());
        assert_eq!(published == raw, table == json!({}));
        assert_eq!(data(&published).unwrap(), table);
    }
}
fn deltas(values: &[usize], signed: bool) -> String {
    let mut bytes = Vec::new();
    let mut prev = 0i64;
    for &n in values {
        let d = n as i64 - prev;
        prev = n as i64;
        let mut v = if signed {
            ((d << 1) ^ (d >> 63)) as u64
        } else {
            d as u64
        };
        while v >= 128 {
            bytes.push(128 | (v as u8 & 127));
            v >>= 7;
        }
        bytes.push(v as u8);
    }
    STANDARD.encode(bytes)
}
fn order(s: &Store, folder: &str, name: &str, ids: &[usize]) -> Result<String> {
    let enc = deltas(ids, true);
    pack(s, &format!("{folder}/{name}"), &enc)?;
    Ok(format!("{name}.js?v={}", digest(&enc)))
}
pub fn collator() -> Result<icu_collator::CollatorBorrowed<'static>> {
    icu_collator::Collator::try_new(Default::default(), Default::default())
        .map_err(|e| anyhow::anyhow!("加载英文排序规则失败 {e}"))
}
fn owner(id: &str) -> &str {
    if id == "missions" { "gta" } else { id }
}

struct Item<'a> {
    word: &'a str,
    key: String,
    ipa: &'a str,
    gloss: Cow<'a, str>,
    senses: Vec<&'a str>,
    members: Vec<&'a Value>,
    scenes: Vec<&'a Value>,
}
impl<'a> Item<'a> {
    fn new(v: &'a Value, priority: &HashMap<&str, usize>) -> Result<Self> {
        let word = string(&v[0])?;
        let senses = arr(&v[2])?
            .iter()
            .map(|r| string(&r[1]))
            .collect::<Result<Vec<_>>>()?;
        let mut members = Vec::<&Value>::new();
        let mut scenes = Vec::new();
        for r in arr(&v[3])? {
            ensure!(priority.contains_key(string(&r[0])?), "未登记作品 {}", r[0]);
            if !r[3].as_str().unwrap_or_default().is_empty() {
                scenes.push(r)
            }
            if !members.iter().any(|m| m[0] == r[0]) {
                members.push(r);
            }
        }
        members.sort_by_key(|r| priority[r[0].as_str().unwrap()]);
        Ok(Self {
            word,
            key: spelling(word),
            ipa: string(&v[1])?,
            gloss: match senses.as_slice() {
                [single] => Cow::Borrowed(*single),
                _ => Cow::Owned(senses.join("　")),
            },
            senses,
            members,
            scenes,
        })
    }
}
#[test]
fn catalogue_gloss_borrows_only_single_senses() -> Result<()> {
    let priority = HashMap::new();
    let one = json!(["word", "wɝd", [[[], "单词"]], []]);
    let many = json!(["word", "wɝd", [[[], "单词"], [[], "承诺"]], []]);
    assert!(matches!(
        Item::new(&one, &priority)?.gloss,
        Cow::Borrowed("单词")
    ));
    assert_eq!(Item::new(&many, &priority)?.gloss, "单词　承诺");
    Ok(())
}
struct Ranked<'a> {
    item: &'a Item<'a>,
    count: usize,
    ids: Box<[&'a str]>,
}
fn ranked<'a>(items: &'a [Item<'a>], scope: &str) -> Result<Vec<Ranked<'a>>> {
    let mut rows = Vec::new();
    for item in items {
        let mut ids = Vec::new();
        let mut count = 0;
        for r in &item.members {
            let id = string(&r[0])?;
            if scope == "games" || scope == owner(id) {
                count += num(&r[1])?;
                ids.push(id);
            }
        }
        if !ids.is_empty() {
            rows.push(Ranked {
                item,
                count,
                ids: ids.into_boxed_slice(),
            });
        }
    }
    let cmp = collator()?;
    rows.par_sort_by(|a, b| {
        b.count
            .cmp(&a.count)
            .then_with(|| cmp.compare(a.item.word, b.item.word))
    });
    Ok(rows)
}
fn slots(s: &Store, scope: &str, rows: &[Ranked]) -> Result<IndexSet<String>> {
    let file = format!("{DIR}/browse/{scope}/slots.json");
    let pool = format!("{DIR}/pools/{scope}.js");
    let prev: Vec<String> = if s.root.join(&file).try_exists()? {
        serde_json::from_str(&s.text(&file)?).with_context(|| file.clone())?
    } else if s.root.join(&pool).try_exists()? {
        serde_json::from_value(s.load(&pool)?).with_context(|| pool.clone())?
    } else {
        Vec::new()
    };
    let mut ids = IndexSet::with_capacity(prev.len().max(rows.len()));
    for v in prev {
        ensure!(ids.insert(spelling(&v)), "词典位置重复 {scope}");
    }
    ids.extend(rows.iter().map(|r| r.item.key.clone()));
    s.write(&file, &format!("{}\n", serde_json::to_string(&ids)?))?;
    Ok(ids)
}

// region:Search
fn meanings(s: &Store, rows: &[Ranked]) -> Result<()> {
    let han = Regex::new(r"^\p{Han}+$")?;
    let chinese = Regex::new(r"\p{Han}")?;
    let mut exact = IndexMap::<&str, Vec<usize>>::new();
    let mut exceptions = json!({});
    for (rank, row) in rows.iter().enumerate() {
        for &sense in &row.item.senses {
            if han.is_match(sense) {
                let list = exact.entry(sense).or_default();
                if list.last() != Some(&rank) {
                    list.push(rank);
                }
            }
        }
        if chinese.is_match(row.item.word) {
            exceptions[rank.to_string()] = json!(row.item.senses);
        }
    }
    let version = digest(&serde_json::to_string(
        &rows.iter().map(|r| r.item.word).collect::<Vec<_>>(),
    )?);
    pack(
        s,
        "meaning-index",
        json!({"exact":exact,"exceptions":exceptions,"poolVersion":version}),
    )
}
fn text_version(s: &Store, stride: usize) -> Result<String> {
    use sha2::{Digest, Sha256};
    let mut h = Sha256::new();
    h.update(stride.to_string());
    for i in 0..=256 {
        let path = if i == 0 {
            format!("{DIR}/text-baseline.json")
        } else {
            format!("{DIR}/text/{}.js", i - 1)
        };
        if !s.root.join(&path).is_file() {
            return Ok(String::new());
        }
        h.update(s.text(&path)?);
    }
    Ok(format!("{:x}", h.finalize())[..24].to_owned())
}
// 二元组可能只包含一个代理码元。保留该码元，另一侧仍须执行 NFKC、大小写和边界空格规则。
fn broken_gram(seq: &[u16]) -> Result<(String, u32)> {
    let mut raw = String::from("\"");
    let mut h = 0u32;
    for item in char::decode_utf16(seq.iter().copied()) {
        match item {
            Ok(c) => {
                let escaped = serde_json::to_string(&c)?;
                raw.push_str(&escaped[1..escaped.len() - 1]);
                for unit in spelling(&c.to_string()).chars() {
                    h = h.wrapping_mul(31).wrapping_add(unit as u32);
                }
            }
            Err(e) => {
                let u = e.unpaired_surrogate();
                write!(raw, "\\u{u:04x}")?;
                h = h.wrapping_mul(31).wrapping_add(u.into());
            }
        }
    }
    raw.push('"');
    Ok((raw, h))
}
#[test]
fn surrogate_next_to_wide_punctuation() {
    let (raw, h) = broken_gram(&[0xde94, '；' as u16]).unwrap();
    assert_eq!(raw, r#""\ude94；""#);
    assert_eq!(h % 256, 39);
    assert_eq!(broken_gram(&[32, 0xd800]).unwrap().1, 0xd800);
}
fn rebuild(s: &Store, texts: &[(usize, String, String)], sig: &[Value]) -> Result<Value> {
    let stride = texts
        .iter()
        .map(|(_, w, g)| w.encode_utf16().count() + g.encode_utf16().count() + 2)
        .max()
        .context("词库为空")?;
    let mut lines = Vec::new();
    for t in texts {
        serde_json::to_writer(&mut lines, t)?;
        lines.push(b'\n');
    }
    let mut parts = vec![Vec::new(); 256];
    for (gram, encoded) in crate::index::build(lines.as_slice(), stride as u64)? {
        let units = [(gram >> 16) as u16, gram as u16];
        let seq = if gram > 65535 {
            &units[..]
        } else {
            &units[1..]
        };
        let (key, h, rank) = if let Ok(v) = String::from_utf16(seq) {
            (
                serde_json::to_string(&v)?,
                bucket(&spelling(&v), 256) as u32,
                key_rank(&v),
            )
        } else {
            let (key, h) = broken_gram(seq)?;
            (key, h, u32::MAX)
        };
        parts[h as usize % 256].push((rank, format!("{key}:\"{encoded}\"")));
    }
    for (i, mut rows) in parts.into_iter().enumerate() {
        rows.sort_by_key(|r| r.0);
        let fields = rows.into_iter().map(|r| r.1).collect::<Vec<_>>().join(",");
        s.write(
            &format!("{DIR}/text/{i}.js"),
            &format!("document.currentScript.records = {{{fields}}};\n"),
        )?;
    }
    s.write(
        &format!("{DIR}/text-baseline.json"),
        &format!("{}\n", serde_json::to_string_pretty(sig)?),
    )?;
    Ok(json!({"stride":stride,"searchUpdates":null,"textVersion":text_version(s,stride)?}))
}
fn search(s: &Store, rows: &[Ranked], ids: &IndexSet<String>) -> Result<Value> {
    let mut texts = rows
        .iter()
        .map(|r| {
            (
                ids.get_index_of(&r.item.key).unwrap(),
                js_key(&r.item.key),
                r.item.gloss.to_lowercase(),
            )
        })
        .collect::<Vec<_>>();
    texts.sort_unstable_by_key(|t| t.0);
    let mut sig = vec![Value::Null; texts.last().context("缺少搜索词")?.0 + 1];
    for (id, w, g) in &texts {
        sig[*id] = json!(&hash(&serde_json::to_string(&(w, g))?)[..32]);
    }
    let file = format!("{DIR}/front/games.js");
    if s.root.join(&file).is_file() {
        let previous = s.load(&file)?;
        let stride = num(&previous["stride"])?;
        let version = text_version(s, stride)?;
        if !version.is_empty() && previous["textVersion"] == version {
            let old = s.json(&format!("{DIR}/text-baseline.json"))?;
            let updates = texts
                .iter()
                .filter(|t| old[t.0] != sig[t.0])
                .collect::<Vec<_>>();
            let payload = serde_json::to_string(&updates)?;
            if updates.is_empty()
                || (updates.len() * 10 < texts.len() && payload.len() < 512 * 1024)
            {
                let url = if updates.is_empty() {
                    Value::Null
                } else {
                    pack(s, "search-updates", updates)?;
                    json!(format!("{DIR}/search-updates.js?v={}", digest(&payload)))
                };
                return Ok(json!({"stride":stride,"searchUpdates":url,"textVersion":version}));
            }
        }
    }
    rebuild(s, &texts, &sig)
}
// endregion

// region:Browse
// 已发布页保留初次写入的星级，显示时按最新阈值换算。只回读词形与旧星级。
type PriorRow = (
    String,
    IgnoredAny,
    IgnoredAny,
    IgnoredAny,
    Option<usize>,
    IgnoredAny,
);

fn browse_page(
    previous: Option<&str>,
    page: &[Option<usize>],
    rows: &[Ranked],
    scale: &HashMap<usize, usize>,
) -> Result<String> {
    let old: Vec<Option<PriorRow>> = match previous {
        Some(raw) => serde_json::from_str(&definitions::payload(raw)?)?,
        None => Vec::new(),
    };
    let compact = page
        .iter()
        .enumerate()
        .map(|(i, slot)| {
            let r = &rows[(*slot)?];
            let item = r.item;
            let rating = match old.get(i).and_then(Option::as_ref) {
                Some(row) if row.0 == item.word => row.4,
                _ => scale.get(&r.count).copied(),
            };
            Some((item.word, item.ipa, &item.gloss, r.count, rating, &r.ids))
        })
        .collect::<Vec<_>>();
    browse_record(&serde_json::to_string(&compact)?)
}

#[test]
fn browse_rows_preserve_empty_slots_and_historical_ratings() {
    let item = Item {
        word: "water",
        key: "water".into(),
        ipa: "wɔtɚ",
        gloss: "水".into(),
        senses: vec![],
        members: vec![],
        scenes: vec![],
    };
    let rows = [Ranked {
        item: &item,
        count: 6,
        ids: Box::new(["gta"]),
    }];
    let scale = HashMap::from([(6, 32)]);
    let encode = |before: Option<&str>| browse_page(before, &[None, Some(0)], &rows, &scale);
    let old = r#"document.currentScript.records = [null,["water","","",2,21,[]]];"#;
    let packed = encode(Some(old)).unwrap();
    assert_eq!(
        data(&packed).unwrap(),
        json!([null, ["water", "wɔtɚ", "水", 6, 21, ["gta"]]])
    );
    assert_eq!(encode(Some(&packed)).unwrap(), packed);
    assert_eq!(data(&encode(None).unwrap()).unwrap()[1][4], 32);
    assert_eq!(
        encode(Some(&old.replace("water", "ice"))).unwrap(),
        encode(None).unwrap()
    );
    assert!(encode(Some(&packed[..packed.len() - 4])).is_err());
    assert!(encode(Some("")).is_err());
}

fn scope(
    s: &Store,
    c: &Collections,
    id: &str,
    rows: &[Ranked],
    ids: &IndexSet<String>,
    global: &IndexSet<String>,
    layout: &Value,
) -> Result<()> {
    let folder = format!("browse/{id}");
    let all = id == "games";
    let scale = ratings(rows.iter().map(|r| r.count).filter(|&n| n != 0));
    // 只有 GTA 的旧拼写需要与正式词头排重。
    let canonical = if id == "gta" {
        rows.iter()
            .map(|r| r.item.key.as_str())
            .collect::<HashSet<_>>()
    } else {
        HashSet::new()
    };
    let mut facets: [IndexMap<String, Vec<usize>>; 3] = Default::default();
    let mut scenes = IndexSet::new();
    let mut routes = json!({});
    let mut old = json!({});
    let mut aliases = json!({});
    let mut minima = IndexMap::new();
    let mut slots = vec![None; ids.len()];
    let mut positions = Vec::new();
    let mut front = Vec::new();
    for (rank, row) in rows.iter().enumerate() {
        let item = row.item;
        let rating = scale.get(&row.count);
        if let Some(&r) = rating {
            minima.insert(r, row.count);
        }
        let mut add = |axis: usize, name: &str| {
            let list = facets[axis].entry(name.to_owned()).or_default();
            if list.last() != Some(&rank) {
                list.push(rank);
            }
        };
        for m in &item.scenes {
            let project = string(&m[0])?;
            if !all && owner(project) != id {
                continue;
            }
            let name = string(&m[3])?;
            scenes.insert(name);
            add(0, "场景选录");
            add(0, name);
            if project == "missions" {
                if let Some(k) = m[5].as_str().filter(|k| routes.get(*k).is_none()) {
                    routes[k] = json!(name);
                }
                if let Some(k) = m[6].as_str().filter(|k| old.get(*k).is_none()) {
                    old[k] = json!(item.word);
                }
            }
        }
        for m in &item.members {
            let project = string(&m[0])?;
            if !all && owner(project) != id {
                continue;
            }
            if all {
                add(1, owner(project));
            } else {
                let mut mask = num(&m[4])?;
                while mask > 0 {
                    let bit = 1usize << mask.trailing_zeros();
                    add(1, &bit.to_string());
                    mask -= bit;
                }
            }
            if id == "gta"
                && project == "gta"
                && let Some(k) = m[5].as_str()
                && !canonical.contains(k)
                && aliases.get(k).is_none()
            {
                aliases[k] = json!(item.word);
            }
        }
        if item.word.contains(' ') {
            add(2, "phrase");
        }
        if c.registers.contains(&item.key) {
            add(2, "register");
        }
        let pos = ids.get_index_of(&item.key).context("未分配槽位")?;
        positions.push(pos);
        slots[pos] = Some(rank);
        if rank < 100 {
            front.push(json!([
                item.word, item.ipa, item.gloss, row.count, rating, row.ids
            ]));
        }
    }
    for (name, mut table) in ["scene", "channel", "type"].into_iter().zip(facets) {
        table.sort_by_cached_key(|k, _| key_rank(k));
        let entries = table
            .into_iter()
            .map(|(k, v)| (k, deltas(&v, false)))
            .collect::<IndexMap<_, _>>();
        pack(s, &format!("{folder}/{name}"), entries)?;
    }
    let local = order(s, &folder, "order", &positions)?;
    let order = if all {
        local.clone()
    } else {
        order(
            s,
            &folder,
            "global-ids",
            &rows
                .iter()
                .map(|r| global.get_index_of(&r.item.key).unwrap())
                .collect::<Vec<_>>(),
        )?
    };
    slots
        .par_chunks(100)
        .enumerate()
        .try_for_each(|(i, page)| -> Result<()> {
            let file = format!("{DIR}/{folder}/{i}.js");
            let before = s
                .root
                .join(&file)
                .try_exists()?
                .then(|| s.text(&file))
                .transpose()?;
            let content = browse_page(before.as_deref(), page, rows, &scale)
                .with_context(|| format!("生成浏览分页 {file}"))?;
            if before.as_deref() != Some(&content) {
                s.write(&file, &content)?;
            }
            Ok(())
        })?;
    let pool = rows.iter().map(|r| r.item.word).collect::<Vec<_>>();
    pack(s, &format!("pools/{id}"), pool)?;
    let ratings = minima.into_iter().map(|(r, n)| [n, r]).collect::<Vec<_>>();
    pack(
        s,
        &format!("front/{id}"),
        json!({"total":rows.len(),"scenes":scenes,"ratings":ratings,"pool":format!("{DIR}/pools/{id}.js"),"dir":format!("{DIR}/{folder}/"),"pageSize":100,"stride":layout["stride"],"searchUpdates":layout["searchUpdates"],"textVersion":layout["textVersion"],"order":local,"globalOrder":order,"sceneRoutes":routes,"oldWords":old,"aliases":aliases,"rows":front}),
    )
}
pub fn build(s: &Store, c: &Collections, catalogue: &[Value]) -> Result<()> {
    let priority = obj(&c.profiles)?
        .keys()
        .enumerate()
        .map(|(i, k)| (k.as_str(), i))
        .collect::<HashMap<_, _>>();
    let items = catalogue
        .par_iter()
        .map(|v| Item::new(v, &priority))
        .collect::<Result<Vec<_>>>()?;
    let all = ranked(&items, "games")?;
    let global = slots(s, "games", &all)?;
    let (meanings, layout) = rayon::join(|| meanings(s, &all), || search(s, &all, &global));
    meanings?;
    let layout = layout?;
    // 全局槽位固定后，总目录和单作目录写入互不重叠的文件。共用线程池限制工作区数量。
    let projects = obj(&c.profiles)?
        .keys()
        .filter(|id| *id != "missions")
        .collect::<Vec<_>>();
    let (catalogue, games) = rayon::join(
        || scope(s, c, "games", &all, &global, &global, &layout),
        || {
            projects.into_par_iter().try_for_each(|id| {
                let rows = ranked(&items, id)?;
                let ids = slots(s, id, &rows)?;
                scope(s, c, id, &rows, &ids, &global, &layout)
            })
        },
    );
    catalogue?;
    games
}
// endregion
