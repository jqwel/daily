//! 只消费 shard-store 解析过的逻辑清单。普通暂存稿优先，哈希版逐片校验。
use crate::{
    inventory::digest,
    publish::{changed, under, valid_hash, valid_stem},
};
use anyhow::{Context, Result, ensure};
use std::{collections::BTreeMap, fs, path::Path};

/// 作品定位保存有符号增量。各读者在同一个边界核验分桶，不展开 JSON 数字对象。
pub fn evidence(
    root: &Path,
    folders: &Folders,
    folder: &str,
    name: &str,
) -> Result<std::collections::HashMap<String, Vec<i32>>> {
    let text = read(root, folders, folder, name)?;
    let rows: std::collections::HashMap<String, Vec<i32>> = serde_json::from_str(payload(&text)?)?;
    for word in rows.keys() {
        ensure!(
            format!("{}.js", bucket(word, 256)) == name,
            "来源分片错位 {word}"
        );
    }
    Ok(rows)
}

pub type Versions = BTreeMap<String, Option<String>>;
pub type Folders = BTreeMap<String, Versions>;

pub fn read(root: &Path, folders: &Folders, folder: &str, name: &str) -> Result<String> {
    read_file(
        root,
        folders
            .get(folder)
            .with_context(|| format!("缺少分片目录 {folder}"))?,
        folder,
        name,
    )
}

pub fn read_file(root: &Path, files: &Versions, folder: &str, name: &str) -> Result<String> {
    let stem = name.strip_suffix(".js").context("无效分片扩展名")?;
    ensure!(valid_stem(stem), "无效的分片名 {name}");
    let version = files
        .get(name)
        .with_context(|| format!("缺少分片 {folder}/{name}"))?;
    let relative = if let Some(hash) = version {
        ensure!(valid_hash(hash), "摘要无效 {folder}/{name}");
        format!("{folder}/hashed/{stem}.{hash}.js")
    } else {
        format!("{folder}/{name}")
    };
    let file = under(root, &relative)?;
    let text = fs::read_to_string(file)?;
    if let Some(hash) = version {
        ensure!(digest(&text) == *hash, "数据与清单不符 {relative}");
    }
    if folder.ends_with("/evidence")
        || matches!(
            folder,
            crate::store::DEF | crate::store::CAT | crate::pages::OUTPUT
        )
    {
        return crate::definitions::expand(text, folder).with_context(|| relative);
    }
    Ok(text)
}

pub fn payload(raw: &str) -> Result<&str> {
    let data = raw.split_once(" = ").context("未找到分片赋值")?.1.trim();
    Ok(data.strip_suffix(';').unwrap_or(data))
}

// 直接准备不可变分片。发布器切换入口之前会按新清单逐片回读文件。
pub fn hashed(
    verify: bool,
    root: &Path,
    dir: &str,
    stem: &str,
    text: &str,
) -> Result<(String, Option<String>)> {
    ensure!(valid_stem(stem), "非法分片名");
    let hash = digest(text);
    let folder = under(root, &format!("{dir}/hashed"))?;
    ensure!(
        fs::symlink_metadata(&folder)?.is_dir(),
        "分片目录异常 {dir}"
    );
    let path = folder.join(format!("{stem}.{hash}.js"));
    if verify {
        ensure!(
            crate::store::read(&path)? == text,
            "分片内容不一致 {dir}/{stem}"
        );
    } else if path.try_exists()? {
        ensure!(
            fs::symlink_metadata(&path)?.is_file(),
            "分片路径无效 {dir}/{stem}"
        );
    } else {
        changed(&path, text)?;
    }
    Ok((format!("{stem}.js"), Some(hash)))
}

// 调用方提供的文件夹、基本名均由构建器生成。只为发生变化的分片创建普通暂存稿。
pub fn emit(
    verify: bool,
    root: &Path,
    versions: &Versions,
    dir: &str,
    stem: &str,
    text: &str,
) -> Result<()> {
    if verify {
        let file = format!("{stem}.js");
        ensure!(
            versions.get(&file).and_then(Option::as_deref) == Some(&digest(text)),
            "生成内容与已发布分片不一致 {dir}/{file}"
        );
        Ok(())
    } else {
        stage(root, versions, dir, stem, text)
    }
}

fn stage(root: &Path, versions: &Versions, dir: &str, stem: &str, text: &str) -> Result<()> {
    ensure!(valid_stem(stem), "非法分片名");
    let directory = under(root, dir)?;
    let name = format!("{stem}.js");
    let path = directory.join(&name);
    if !path.try_exists()?
        && let Some(Some(hash)) = versions.get(&name)
        && valid_hash(hash)
        && digest(text) == *hash
        && directory
            .join("hashed")
            .join(format!("{stem}.{hash}.js"))
            .is_file()
    {
        // 持锁发布器在切换前统一流式回读所有复用版本。
        return Ok(());
    }
    changed(&path, text)
}

pub fn bucket(term: &str, count: usize) -> usize {
    term.chars()
        .fold(0u32, |h, ch| h.wrapping_mul(31).wrapping_add(ch as u32)) as usize
        % count
}

// Object.keys 先按数组下标升序，再按字符串插入顺序。
pub fn key_rank(word: &str) -> u32 {
    word.parse::<u32>()
        .ok()
        .filter(|n| n.to_string() == word)
        .unwrap_or(u32::MAX)
}

/// 增量重算原文与索引后，只有清单摘要正确、解压结果逐字节一致才保留现有编码。
/// 暂存稿、第一次构建、独立验收均走完整编码流程。
pub fn matching_version(
    root: &Path,
    versions: &Versions,
    dir: &str,
    stem: &str,
    expected: &[u8],
) -> Result<Option<String>> {
    let name = format!("{stem}.js");
    let Some(Some(hash)) = versions.get(&name) else {
        return Ok(None);
    };
    ensure!(valid_stem(stem) && valid_hash(hash), "无效的分片版本");
    let base = root.join(dir);
    if base.join(&name).try_exists()?
        || !base
            .join("hashed")
            .join(format!("{stem}.{hash}.js"))
            .try_exists()?
    {
        return Ok(None);
    }
    let text = read_file(root, versions, dir, &name)?;
    let raw = payload(&text)?;
    let equal = if dir == crate::textpacks::DIR {
        crate::textpacks::decode_block(raw)? == expected
    } else {
        raw.as_bytes() == expected
    };
    Ok(equal.then(|| hash.clone()))
}

#[test]
fn reuse_requires_exact_payload_and_valid_digest() -> Result<()> {
    let local = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local-game-inputs");
    fs::create_dir_all(&local)?;
    let temp = tempfile::tempdir_in(local)?;
    let root = temp.path().canonicalize()?;
    let dir = crate::store::CAT;
    fs::create_dir_all(root.join(dir).join("hashed"))?;
    let part = hashed(false, &root, dir, "0", &crate::definitions::encode("[1]")?)?;
    let versions = Versions::from([part]);
    let hash = matching_version(&root, &versions, dir, "0", b"[1]")?.context("未命中")?;
    assert!(matching_version(&root, &versions, dir, "0", b"[2]")?.is_none());
    fs::write(root.join(dir).join(format!("hashed/0.{hash}.js")), b"bad")?;
    assert!(matching_version(&root, &versions, dir, "0", b"[1]").is_err());
    fs::write(root.join(dir).join("0.js"), b"staged")?;
    assert!(matching_version(&root, &versions, dir, "0", b"[1]")?.is_none());
    Ok(())
}
