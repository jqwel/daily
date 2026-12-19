//! 发布器的写入边界。清单按给定的顺序生成，入口切换与回收仍由持锁方统一执行。
use crate::inventory::{digest, safe_path};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs::{self, File},
    io::{self, Read, Write},
    path::{Path, PathBuf},
};
use tempfile::NamedTempFile;

pub(crate) fn under(root: &Path, relative: &str) -> Result<PathBuf> {
    ensure!(safe_path(relative), "非法的相对路径 {relative}");
    let path = root.join(relative);
    ensure!(
        path.canonicalize()?.starts_with(root),
        "目录越界 {relative}"
    );
    Ok(path)
}

// 按字节处理跨块 CRLF，孤立的 CR 与普通字节原样保留。
fn transfer(mut reader: impl Read, mut writer: impl Write) -> Result<String> {
    let mut hash = Sha256::new();
    let mut bytes = [0u8; 65537];
    let mut carry = 0;
    loop {
        let n = reader.read(&mut bytes[carry..])?;
        let end = carry + n;
        if end == 0 {
            break;
        }
        carry = usize::from(n != 0 && bytes[end - 1] == b'\r');
        let end = end - carry;
        let data = &mut bytes[..end];
        let mut len = end;
        if data.contains(&b'\r') {
            let first = data.iter().position(|&b| b == b'\r').unwrap();
            len = first;
            for j in first..end {
                if data[j] == b'\r' && data.get(j + 1) == Some(&b'\n') {
                    continue;
                }
                data[len] = data[j];
                len += 1;
            }
        }
        hash.update(&data[..len]);
        writer.write_all(&data[..len])?;
        if carry == 1 {
            bytes[0] = b'\r'
        }
    }
    Ok(crate::collect::hex(&hash.finalize()[..12]))
}

pub fn file_hash(path: &Path) -> Result<String> {
    transfer(
        File::open(path).with_context(|| format!("读取 {}", path.display()))?,
        io::sink(),
    )
}

pub(crate) fn atomic(path: &Path, write: impl FnOnce(&mut File) -> Result<()>) -> Result<()> {
    let mut temp = NamedTempFile::new_in(path.parent().context("缺少目标目录")?)?;
    write(temp.as_file_mut())?;
    if path.try_exists()? {
        let meta = fs::symlink_metadata(path)?;
        ensure!(meta.is_file(), "目标不是普通文件 {}", path.display());
        temp.as_file().set_permissions(meta.permissions())?;
    } else {
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            // 此函数仅用于公开静态资源。
            temp.as_file()
                .set_permissions(fs::Permissions::from_mode(0o644))?;
        }
    }
    temp.flush()?;
    temp.as_file().sync_all()?;
    temp.persist(path)?;
    Ok(())
}

pub(crate) fn changed(path: &Path, text: &str) -> Result<()> {
    if path.try_exists()? && file_hash(path)? == digest(text) {
        return Ok(());
    }
    atomic(path, |file| Ok(file.write_all(text.as_bytes())?))
}

pub(crate) fn valid_stem(stem: &str) -> bool {
    !stem.is_empty()
        && stem
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}
pub(crate) fn valid_hash(hash: &str) -> bool {
    hash.len() == 24
        && hash
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
}

fn materialize(dir: &Path, name: &str, version: Option<&str>) -> Result<String> {
    let stem = name.strip_suffix(".js").context("分片扩展名无效")?;
    ensure!(valid_stem(stem), "分片名无效 {name}");
    let output = dir.join("hashed");
    let source = dir.join(name);
    let hash = if let Some(hash) = version {
        ensure!(valid_hash(hash), "摘要无效 {name}");
        hash.to_owned()
    } else {
        ensure!(
            fs::symlink_metadata(&source)?.is_file(),
            "不接受链接 {name}"
        );
        file_hash(&source)?
    };
    let asset = output.join(format!("{stem}.{hash}.js"));
    if version.is_some() || asset.try_exists()? {
        ensure!(
            fs::symlink_metadata(&asset)?.is_file() && file_hash(&asset)? == hash,
            "发布分片内容损坏 {}",
            asset.display()
        );
    } else {
        atomic(&asset, |file| {
            ensure!(
                transfer(File::open(&source)?, file)? == hash,
                "发布时源内容发生变化 {name}"
            );
            Ok(())
        })?;
    }
    Ok(hash)
}

use crate::shards::Versions as Manifest;
pub(super) fn prepare(root: &Path, folder: &str, files: &Manifest) -> Result<Value> {
    ensure!(
        folder.starts_with("shared/") || folder.starts_with("games/"),
        "未注册的发布路径"
    );
    let dir = under(root, folder)?;
    let output = under(root, &format!("{folder}/hashed"))?;
    ensure!(fs::symlink_metadata(&output)?.is_dir(), "分片目录异常");
    let entries = files.iter().collect::<Vec<_>>();
    let results = std::thread::scope(|scope| -> Result<Vec<_>> {
        let n = std::thread::available_parallelism()?.get().min(8);
        let mut jobs = Vec::new();
        for chunk in entries.chunks(entries.len().div_ceil(n).max(1)) {
            let dir = &dir;
            jobs.push(scope.spawn(move || {
                chunk
                    .iter()
                    .map(|&(name, version)| Ok((name, materialize(dir, name, version.as_deref())?)))
                    .collect::<Result<Vec<_>>>()
            }));
        }
        let mut result = Vec::new();
        for job in jobs {
            result.extend(
                job.join()
                    .map_err(|_| anyhow::anyhow!("分片工作线程异常"))??,
            )
        }
        Ok(result)
    })?;
    let index = results.into_iter().collect::<BTreeMap<_, _>>();
    let text = format!(
        "document.currentScript.records = {};\n",
        serde_json::to_string(&index)?
    );
    let hash = if folder.contains("/local-source/") {
        changed(&output.join("index.js"), &text)?;
        None
    } else {
        let hash = digest(&text);
        let path = output.join(format!("index.{hash}.js"));
        if path.try_exists()? {
            ensure!(file_hash(&path)? == hash, "发布清单损坏 {folder}");
        } else {
            atomic(&path, |out| Ok(out.write_all(text.as_bytes())?))?;
        }
        Some(hash)
    };
    Ok(json!({"index":index,"hash":hash}))
}

/// 在锁内逐片校验并准备不可变清单。暂不切换页面入口。
pub(super) fn prepare_all(
    root: &Path,
    input: crate::shards::Folders,
) -> Result<BTreeMap<String, Value>> {
    input
        .into_iter()
        .map(|(folder, files)| {
            let data = prepare(root, &folder, &files).with_context(|| folder.clone())?;
            Ok((folder, data))
        })
        .collect()
}

pub fn run(root: &Path, input: impl Read, output: impl Write) -> Result<()> {
    let result = prepare_all(&root.canonicalize()?, serde_json::from_reader(input)?)?;
    let mut out = io::BufWriter::new(output);
    serde_json::to_writer(&mut out, &result)?;
    out.flush()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn boundary_crlf_and_lone_cr() {
        for text in [
            "".to_string(),
            "abc\r\n\r\r\nx\r".into(),
            format!("{}\r\n中文\r", "a".repeat(65535)),
        ] {
            let mut out = Vec::new();
            assert_eq!(transfer(text.as_bytes(), &mut out).unwrap(), digest(&text));
            assert_eq!(out, text.replace("\r\n", "\n").as_bytes());
        }
    }
    #[test]
    fn malformed_or_traversing_assets() {
        assert!(!valid_stem("../input"));
        assert!(!valid_hash("../../manifest"));
        assert!(!valid_stem(""));
        assert!(valid_stem("reviewed-12"));
    }
}
