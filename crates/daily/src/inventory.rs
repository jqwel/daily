use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    fs,
    io::{BufWriter, Write},
    path::{Component, Path},
    time::UNIX_EPOCH,
};

// 通过目录项取元数据，不打开几万份未变化的私有语料。
pub fn inventory(root: &Path, output: impl Write) -> Result<()> {
    let files = snapshot(root)?;
    let mut out = BufWriter::with_capacity(128 * 1024, output);
    serde_json::to_writer(&mut out, &files)?;
    out.flush()?;
    Ok(())
}
pub fn snapshot(root: &Path) -> Result<BTreeMap<String, String>> {
    let mut files = BTreeMap::new();
    visit(root, "", &mut files)?;
    Ok(files)
}

fn visit(root: &Path, parent: &str, files: &mut BTreeMap<String, String>) -> Result<()> {
    for entry in fs::read_dir(root.join(parent))? {
        let entry = entry?;
        let name = entry
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("路径必须使用 UTF-8"))?;
        let key = if parent.is_empty() {
            name.clone()
        } else {
            format!("{parent}/{name}")
        };
        let kind = entry.file_type()?;
        if kind.is_dir() {
            if !name.starts_with('.')
                && !matches!(
                    name.as_str(),
                    "node_modules"
                        | "target"
                        | "test-results"
                        | "playwright-report"
                        | "__pycache__"
                        | "todo"
                        | "assets"
                        | "fonts"
                )
            {
                visit(root, &key, files)?;
            }
        } else if !name.starts_with("test-")
            && !name.starts_with("bench.")
            && ([".js", ".mjs", ".json", ".html", ".wasm"]
                .iter()
                .any(|ext| name.ends_with(ext))
                || key == crate::locations::FILE
                || name == ".retire-shards.tmp")
        {
            ensure!(kind.is_file(), "非普通输入文件 {key}");
            let data = entry.metadata()?;
            crate::push_preview::check_input(root, &key, data.len())?;
            let time = data.modified()?.duration_since(UNIX_EPOCH)?.as_nanos();
            let created = data
                .created()
                .ok()
                .and_then(|v| v.duration_since(UNIX_EPOCH).ok())
                .map(|d| d.as_nanos());
            files.insert(key, format!("{time}:{}:{created:?}", data.len()));
        }
    }
    Ok(())
}

pub(crate) fn safe_path(name: &str) -> bool {
    !name.contains('\\')
        && name
            .split('/')
            .all(|s| !s.is_empty() && s != "." && s != "..")
        && Path::new(name)
            .components()
            .all(|p| matches!(p, Component::Normal(_)))
}

pub(crate) fn digest(text: &str) -> String {
    let mut hash = Sha256::new();
    if text.contains("\r\n") {
        hash.update(text.replace("\r\n", "\n"));
    } else {
        hash.update(text);
    }
    crate::collect::hex(&hash.finalize()[..12])
}

// 输入是发布器解析并验证过的逻辑文件名及摘要，实际内容仍独立回读。
pub fn verify(root: &Path, files: &BTreeMap<String, String>) -> Result<()> {
    let entries = files.iter().collect::<Vec<_>>();
    let threads = std::thread::available_parallelism()?.get().min(8);
    std::thread::scope(|scope| -> Result<()> {
        let jobs: Vec<_> = entries
            .chunks(entries.len().div_ceil(threads).max(1))
            .map(|chunk| {
                scope.spawn(move || -> Result<()> {
                    for &(file, hash) in chunk {
                        ensure!(
                            safe_path(file)
                                && file.ends_with(".js")
                                && hash.len() == 24
                                && hash.bytes().all(|c| c.is_ascii_hexdigit()),
                            "无效清单 {file}"
                        );
                        let (folder, base) = file.rsplit_once('/').context("清单路径缺少目录")?;
                        let path = root
                            .join(folder)
                            .join("hashed")
                            .join(format!("{}.{hash}.js", base.strip_suffix(".js").unwrap()));
                        let actual = crate::publish::file_hash(&path)
                            .with_context(|| format!("无法读取 {file}"))?;
                        ensure!(actual == *hash, "发布分片内容损坏 {file}");
                    }
                    Ok(())
                })
            })
            .collect();
        for job in jobs {
            job.join().map_err(|_| anyhow::anyhow!("校验线程异常"))??;
        }
        Ok(())
    })
}

// 缓存以相对路径和内容为准。目录只跨一层并发，避免大量小文件抢占句柄。
pub fn fingerprint(root: &Path, files: &[String]) -> Result<String> {
    fn list(root: &Path, name: &str, entries: &mut Vec<(String, bool)>) -> Result<()> {
        ensure!(safe_path(name), "无效的缓存路径 {name}");
        let path = root.join(name);
        if !path.try_exists()? {
            entries.push((name.to_owned(), false));
            return Ok(());
        }
        let meta = fs::symlink_metadata(&path)?;
        if meta.is_file() {
            entries.push((name.to_owned(), true));
            return Ok(());
        }
        ensure!(meta.is_dir(), "缓存目录不允许链接 {name}");
        for child in fs::read_dir(path)? {
            let child = child?;
            let base = child
                .file_name()
                .into_string()
                .map_err(|_| anyhow::anyhow!("无效文件名"))?;
            if child.file_type()?.is_symlink()
                || base.ends_with(".tmp")
                || (base == "hashed" && name != "shared/example-words")
            {
                continue;
            }
            list(root, &format!("{name}/{base}"), entries)?;
        }
        Ok(())
    }
    let mut entries = Vec::new();
    for file in files {
        list(root, file, &mut entries)?;
    }
    entries.sort_unstable();
    let workers = std::thread::available_parallelism()?.get().min(8);
    let rows = std::thread::scope(|scope| -> Result<Vec<_>> {
        let jobs = entries
            .chunks(entries.len().div_ceil(workers).max(1))
            .map(|chunk| {
                scope.spawn(move || -> Result<Vec<_>> {
                    chunk
                        .iter()
                        .map(|(name, exists)| {
                            let hash = if *exists {
                                Some(crate::publish::file_hash(&root.join(name))?)
                            } else {
                                None
                            };
                            Ok((name.as_str(), hash))
                        })
                        .collect()
                })
            })
            .collect::<Vec<_>>();
        let mut rows = Vec::new();
        for job in jobs {
            rows.extend(
                job.join()
                    .map_err(|_| anyhow::anyhow!("缓存读取线程异常"))??,
            );
        }
        Ok(rows)
    })?;
    fingerprint_rows(&rows)
}

// 调用方已按相对路径排序。写入方可直接用核对过的输出生成相同的指纹。
pub(crate) fn fingerprint_rows(rows: &[(&str, Option<String>)]) -> Result<String> {
    Ok(format!("{:x}", Sha256::digest(serde_json::to_vec(rows)?)))
}

pub fn audit(root: &Path) -> Result<Value> {
    let start = std::time::Instant::now();
    let loader = fs::read_to_string(root.join("shared/words.js"))?;
    let line = loader
        .lines()
        .find_map(|s| s.trim().strip_prefix("const shardIndexes = Object.freeze("))
        .and_then(|s| s.strip_suffix(");"))
        .context("未找到发布清单")?;
    let revisions: BTreeMap<String, String> = serde_json::from_str(line)?;
    ensure!(!revisions.is_empty(), "发布清单为空");
    let readers: BTreeMap<String, String> = serde_json::from_str(
        loader
            .lines()
            .find_map(|s| {
                s.trim()
                    .strip_prefix("const readerVersions = Object.freeze(")
            })
            .and_then(|s| s.strip_suffix(");"))
            .context("未找到页面脚本清单")?,
    )?;
    ensure!(!readers.is_empty(), "页面脚本清单为空");
    verify(root, &readers)?;
    let version = digest(&loader);
    verify(
        root,
        &BTreeMap::from([("shared/words.js".to_string(), version)]),
    )?;
    let mut files = BTreeMap::new();
    for (folder, hash) in &revisions {
        ensure!(
            safe_path(folder) && hash.len() == 24 && hash.bytes().all(|b| b.is_ascii_hexdigit()),
            "无效路径 {folder}"
        );
        let text = fs::read_to_string(root.join(folder).join(format!("hashed/index.{hash}.js")))?;
        ensure!(digest(&text) == *hash, "清单摘要不一致 {folder}");
        let json = text
            .trim()
            .strip_prefix("document.currentScript.records = ")
            .and_then(|s| s.strip_suffix(';'))
            .context("清单格式不符")?;
        for (file, version) in serde_json::from_str::<BTreeMap<String, String>>(json)? {
            ensure!(!file.contains('/'), "非法分片名 {file}");
            files.insert(format!("{folder}/{file}"), version);
        }
    }
    verify(root, &files)?;
    ensure!(
        loader == fs::read_to_string(root.join("shared/words.js"))?,
        "校验期间版本已变化"
    );
    Ok(
        json!({"folders":revisions.len(),"files":files.len(),"readers":readers.len(),"ms":start.elapsed().as_millis()}),
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn manifest_paths_are_relative() {
        assert!(safe_path("shared/game-words/1.js"));
        for name in ["../x", "/outside", "a//b", "x\\..\\y", "a/./b"] {
            assert!(!safe_path(name));
        }
    }
    #[test]
    fn normalized_content_hash() {
        assert_eq!(digest("a\r\nb"), digest("a\nb"));
        assert_ne!(digest("a"), digest("a\n"));
    }
}
