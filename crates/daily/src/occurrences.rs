//! 将高频词独立成片。文件名可从词形直接还原，离线读取和页面共用同一份清单。
use crate::{
    pages,
    shards::{self, Versions},
    store::Store,
};
use anyhow::{Context, Result, ensure};
use serde_json::Value;
use std::{collections::BTreeMap, fmt::Write};

pub const DIR: &str = "games/gta-vi/lexicon/occurrences";
const LIMIT: usize = 2000;

pub fn stem(word: &str) -> String {
    let mut name = String::from("hot-");
    for b in word.bytes() {
        write!(name, "{b:02x}").unwrap();
    }
    name
}

pub fn file(store: &Store, word: &str) -> String {
    let hot = format!("{}.js", stem(word));
    if store.folders.get(DIR).is_some_and(|v| v.contains_key(&hot)) {
        hot
    } else {
        format!("{}.js", shards::bucket(word, 256))
    }
}

fn split(raw: &str) -> Result<(String, BTreeMap<String, String>)> {
    let mut map: serde_json::Map<String, Value> = serde_json::from_str(shards::payload(raw)?)?;
    let mut hot = BTreeMap::new();
    for (key, groups) in &map {
        let mut count = 0;
        for v in crate::store::arr(groups)? {
            count += pages::offsets(crate::store::string(v)?)?.len();
        }
        if count > LIMIT {
            hot.insert(
                stem(key),
                format!(
                    "document.currentScript.records = {};\n",
                    serde_json::json!({(key):groups})
                ),
            );
        }
    }
    if hot.is_empty() {
        return Ok((raw.to_owned(), hot));
    }
    map.retain(|word, _| !hot.contains_key(&stem(word)));
    Ok((
        format!("document.currentScript.records = {};\n", Value::Object(map)),
        hot,
    ))
}

pub fn prepare(s: &Store, files: &mut Versions) -> Result<()> {
    let migrated = files.keys().any(|name| name.starts_with("hot-"));
    let mut extra = Versions::new();
    for (name, version) in files.iter_mut() {
        if name.starts_with("hot-") || (migrated && version.is_some()) {
            continue;
        }
        let data = shards::read(&s.root, &s.folders, DIR, name)?;
        let (body, hot) = split(&data)?;
        if hot.is_empty() {
            continue;
        }
        *version = shards::hashed(false, &s.root, DIR, name.trim_end_matches(".js"), &body)?.1;
        for (stem, row) in hot {
            let (file, hash) = shards::hashed(false, &s.root, DIR, &stem, &row)?;
            ensure!(extra.insert(file, hash).is_none(), "重复的 GTA 出处 {stem}");
        }
    }
    for (file, hash) in extra {
        ensure!(files.insert(file, hash).is_none(), "重复的 GTA 高频词");
    }
    Ok(())
}

pub fn matches(folder: &std::path::Path, name: &str, index: &Value) -> Result<bool> {
    let raw = crate::store::read(&folder.join(name))?;
    let (body, hot) = split(&raw)?;
    Ok(index[name] == crate::inventory::digest(&body)
        && hot
            .iter()
            .all(|(k, v)| index[format!("{k}.js")] == crate::inventory::digest(v)))
}

pub fn routes(index: &Value) -> Result<(Value, Value)> {
    let mut regular = serde_json::Map::new();
    let mut hot = BTreeMap::new();
    for (name, hash) in crate::store::obj(index)? {
        let Some(hex) = name.strip_prefix("hot-") else {
            regular.insert(name.clone(), hash.clone());
            continue;
        };
        let hex = hex.strip_suffix(".js").context("无效 GTA 分片名")?;
        ensure!(hex.len() % 2 == 0 && hex.is_ascii(), "无效 GTA 词形");
        let word = String::from_utf8(
            (0..hex.len())
                .step_by(2)
                .map(|i| u8::from_str_radix(&hex[i..i + 2], 16))
                .collect::<Result<Vec<_>, _>>()?,
        )?;
        ensure!(stem(&word) == format!("hot-{hex}"), "非规范 GTA 分片名");
        let hash = crate::store::string(hash)?;
        ensure!(crate::publish::valid_hash(hash), "GTA 位置版本无效");
        hot.insert(word, format!("hot-{hex}.{hash}.js"));
    }
    Ok((Value::Object(regular), serde_json::to_value(hot)?))
}

#[test]
fn split_only_above_limit_and_preserve_zero() {
    use base64::{Engine, engine::general_purpose::STANDARD};
    let raw = format!(
        "document.currentScript.records = {{\"a\":[\"{}\"],\"上\":[\"AA==\",\"{}\"]}};\n",
        STANDARD.encode([0; LIMIT]),
        STANDARD.encode([1; LIMIT])
    );
    let (base, hot) = split(&raw).unwrap();
    assert!(base.contains("\"a\"") && !base.contains('上'));
    assert!(hot[&stem("上")].contains("AA=="));
    assert!(split("bad").is_err());
}
