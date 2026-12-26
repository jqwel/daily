//! GTA VI 离线索引。沿用 64 KiB 英文偏移分区和版本清单，压缩层只处理原始静态数据。
use crate::{
    compression,
    inventory::digest,
    publish::{changed, under, valid_stem},
    shards::{self, Versions},
    store::{Store, read},
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rayon::prelude::*;
use serde::Deserialize;
use serde_json::Value;
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::Path,
};

pub const DIR: &str = "games/gta-vi/lexicon/source-index/chunks";
const PREFIX: &str = "document.currentScript.records = \"z1:";
const LIMIT: usize = 4 * 1024 * 1024;

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Annotation {
    offset: u32,
    id: String,
    en: String,
    zh: String,
    old: String,
    note: String,
}

fn group_notes(raw: &str) -> Result<BTreeMap<u32, Vec<Annotation>>> {
    let edits: Vec<Annotation> = serde_json::from_str(raw)?;
    ensure!(!edits.is_empty(), "缺少 GTA 校注");
    let mut ids = HashSet::new();
    let mut offsets = HashSet::new();
    for e in &edits {
        ensure!(
            ids.insert(&e.id) && offsets.insert(e.offset),
            "重复 GTA 校注 {}",
            e.id
        );
    }
    let mut groups = BTreeMap::new();
    for e in edits {
        groups
            .entry(e.offset / 65536)
            .or_insert_with(Vec::new)
            .push(e);
    }
    Ok(groups)
}

// 偏移只用于定位，原文、简中和两表中的编号都须吻合。一个分片一次原子替换。
fn patch_notes(index: &mut Value, local: &Value, edits: &[Annotation]) -> Result<usize> {
    let mut count = 0;
    for e in edits {
        let key = e.offset.to_string();
        let pair = &local[&key];
        let row = index
            .get_mut(&key)
            .and_then(Value::as_array_mut)
            .context("缺少 GTA 出处")?;
        ensure!(
            !e.id.is_empty()
                && !e.en.is_empty()
                && crate::sources::chinese(&e.note)
                && e.note != e.old,
            "无效或重复的校注 {}",
            e.id
        );
        ensure!(
            matches!(row.len(), 5 | 6)
                && row[0] == e.id
                && pair[0] == e.id
                && pair[1] == e.en
                && pair[2] == e.zh,
            "GTA 原文或定位已变化 {}",
            e.id
        );
        let current = match row.get(5) {
            None | Some(Value::Null) => "",
            Some(v) => v.as_str().context("GTA 原校注格式错误")?,
        };
        if current != e.note {
            ensure!(current == e.old, "GTA 校注已变化 {}", e.id);
            row.truncate(5);
            row.push(Value::String(e.note.clone()));
            count += 1;
        }
    }
    Ok(count)
}

fn refresh_ids(groups: &BTreeMap<u32, Vec<Annotation>>, mut ids: Vec<String>) -> Vec<String> {
    ids.extend(groups.values().flatten().map(|e| format!("gta#{}", e.id)));
    ids.sort_unstable();
    ids.dedup();
    ids
}

pub struct Notes {
    changes: Vec<(u32, String, String, String)>,
    summary: Value,
}

pub fn prepare_notes(
    s: &Store,
    raw: &str,
    apply: bool,
    sources: Vec<String>,
) -> Result<(Vec<String>, Notes)> {
    let groups = group_notes(raw)?;
    let ids = refresh_ids(&groups, sources);
    let mut count = 0;
    let mut changes = Vec::new();
    for (&part, edits) in &groups {
        let file = format!("{DIR}/{part}.js");
        let before = s.text(&file)?;
        let mut index = crate::store::data(&before)?;
        let local = s.load(&format!(
            "{}/local-source/chunks/{part}.js",
            crate::store::GTA
        ))?;
        let changed = patch_notes(&mut index, &local, edits).with_context(|| file.clone())?;
        if changed > 0 {
            let out = format!("document.currentScript.records = {index};\n");
            ensure!(expand(encode(&out)?)? == out, "GTA 校注压缩回读失败");
            count += changed;
            if apply {
                changes.push((part, file, digest(&before), out));
            }
        }
    }
    let summary = serde_json::json!({
        "part": if groups.len() == 1 {groups.keys().next()} else {None},
        "parts": groups.len(), "changed": count, "applied": apply
    });
    Ok((ids, Notes { changes, summary }))
}

impl Notes {
    // 与同批例句一起预检后才写暂存稿。重试时已写入的同版校注也要参与同步。
    pub fn finish(self, s: &Store) -> Result<()> {
        for (part, file, hash, out) in self.changes {
            ensure!(digest(&s.text(&file)?) == hash, "GTA 出处分片已变化 {file}");
            s.stage(DIR, &part.to_string(), &out)?;
            ensure!(s.text(&file)? == out, "GTA 出处暂存回读失败 {file}");
        }
        println!("{}", self.summary);
        Ok(())
    }
}

fn encode(raw: &str) -> Result<String> {
    ensure!(
        raw.len() <= LIMIT
            && raw.starts_with("document.currentScript.records = {")
            && raw.ends_with("};\n"),
        "GTA 出处格式不正确"
    );
    let bytes = compression::encode(raw.as_bytes(), 9)?;
    Ok(format!("{PREFIX}{}\";\n", STANDARD.encode(bytes)))
}
pub fn expand(text: String) -> Result<String> {
    let Some(data) = text.strip_prefix(PREFIX) else {
        ensure!(
            text.starts_with("document.currentScript.records = {"),
            "未知 GTA 出处格式"
        );
        return Ok(text);
    };
    let data = data
        .trim_end()
        .strip_suffix("\";")
        .context("GTA 出处分片被截断")?;
    ensure!(data.len() <= LIMIT * 2, "GTA 压缩分片过大");
    let raw = String::from_utf8(compression::decode(&STANDARD.decode(data)?, LIMIT)?)?;
    ensure!(
        raw.starts_with("document.currentScript.records = {") && raw.ends_with("};\n"),
        "GTA 出处内容错误"
    );
    Ok(raw)
}

// 旧版明文和新增的校对暂存稿都从当前逻辑清单读取。新文件经发布器回读后才切换入口。
pub fn prepare(s: &Store, files: &mut Versions) -> Result<()> {
    let folder = under(&s.root, &format!("{DIR}/hashed"))?;
    ensure!(fs::symlink_metadata(&folder)?.is_dir(), "GTA 索引目录异常");
    files
        .par_iter_mut()
        .try_for_each(|(name, version)| -> Result<()> {
            let stem = name.strip_suffix(".js").context("GTA 分片扩展名")?;
            ensure!(valid_stem(stem), "GTA 分片名无效");
            let raw = if version.is_none() {
                read(&under(&s.root, &format!("{DIR}/{name}"))?)?
            } else {
                shards::read(&s.root, &s.folders, DIR, name)?
            };
            if raw.starts_with(PREFIX) && version.is_some() {
                return Ok(());
            }
            let raw = expand(raw)?.replace("\r\n", "\n");
            let packed = encode(&raw)?;
            ensure!(
                expand(packed.clone())? == raw,
                "GTA 出处压缩回读失败 {name}"
            );
            let hash = digest(&packed);
            changed(&folder.join(format!("{stem}.{hash}.js")), &packed)?;
            *version = Some(hash);
            Ok(())
        })
}

// 清理暂存稿前用已切换的压缩版本逐字比对，避免误删发布期间的校对更新。
pub fn matches(folder: &Path, name: &str, hash: &str) -> Result<bool> {
    let stem = name.strip_suffix(".js").context("分片名无效")?;
    let public = read(&folder.join("hashed").join(format!("{stem}.{hash}.js")))?;
    Ok(digest(&public) == hash && expand(public)? == expand(read(&folder.join(name))?)?)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn group_across_boundary_without_duplicate_locators() -> Result<()> {
        let make = |id: &str, offset: u32| serde_json::json!({"id":id,"offset":offset,"en":"x","zh":"原译","old":"","note":"说明"});
        let plan = |id: &str, offset: u32| {
            serde_json::json!([make("a", 65535), make("b", 65536), make(id, offset)]).to_string()
        };
        let groups = group_notes(&plan("c", 65537))?;
        assert_eq!(groups[&0].len(), 1);
        assert_eq!(groups[&1].len(), 2);
        assert_eq!(refresh_ids(&groups, vec![]), ["gta#a", "gta#b", "gta#c"]);
        assert_eq!(
            refresh_ids(
                &groups,
                vec!["gta#b".into(), "the-sims#b".into(), "the-sims#b".into()]
            ),
            ["gta#a", "gta#b", "gta#c", "the-sims#b"]
        );
        assert!(group_notes(&plan("a", 65537)).is_err());
        assert!(group_notes(&plan("c", 65535)).is_err());
        assert!(group_notes("[]").is_err());
        Ok(())
    }
    #[test]
    fn notes_bind_to_both_tables_and_preserve_original_fields() -> Result<()> {
        use serde_json::json;
        let local = json!({"0":["a","text","原译"]});
        let mut index = json!({"0":["a",1,0,0,2],"10":["b",2,0,8,9,"保留"]});
        let mut edits = vec![Annotation {
            offset: 0,
            id: "a".into(),
            en: "text".into(),
            zh: "原译".into(),
            old: String::new(),
            note: "补充".into(),
        }];
        assert_eq!(patch_notes(&mut index, &local, &edits)?, 1);
        assert_eq!(patch_notes(&mut index, &local, &edits)?, 0);
        assert_eq!(
            index,
            json!({"0":["a",1,0,0,2,"补充"],"10":["b",2,0,8,9,"保留"]})
        );
        edits[0].note = "更新".into();
        assert!(patch_notes(&mut index, &local, &edits).is_err());
        edits[0].old = "补充".into();
        assert!(patch_notes(&mut index, &json!({"0":["a","text","新译"]}), &edits).is_err());
        assert!(patch_notes(&mut index, &json!({"0":["b","text","原译"]}), &edits).is_err());
        assert_eq!(patch_notes(&mut index, &local, &edits)?, 1);
        assert_eq!(index["0"][5], "更新");
        Ok(())
    }
    #[test]
    fn preserves_locators_notes_and_zero_offsets() {
        let raw = "document.currentScript.records = {\"0\":[\"a/b\",5,0,0,8],\"10\":[\"x\",13,3,56,21,\"补译\"]};\n";
        assert_eq!(expand(raw.into()).unwrap(), raw);
        let packed = encode(raw).unwrap();
        assert_eq!(expand(packed.clone()).unwrap(), raw);
        assert!(expand(packed[..packed.len() - 4].to_string()).is_err());
        assert!(expand(format!("{PREFIX}eA==\";\n")).is_err());
        assert!(expand("document.currentScript.records = \"z2:abc\";\n".into()).is_err());
    }
}
