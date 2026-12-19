//! 同一构建的逻辑目录快照。普通文件优先，未改动的批量数据从已验证清单回读。
use crate::{
    inventory::{digest, safe_path},
    publish::{changed, under, valid_hash, valid_stem},
    shards::{self, Folders, Versions},
};
use anyhow::{Context, Result, ensure};
use percent_encoding::{AsciiSet, NON_ALPHANUMERIC, utf8_percent_encode};
use serde_json::Value;
use std::{
    collections::BTreeMap,
    fs,
    path::{Path, PathBuf},
};
use unicode_normalization::{UnicodeNormalization, char::is_combining_mark};

pub const GTA: &str = "games/gta-vi/lexicon";
pub const EX: &str = "shared/example-words";
pub const CAT: &str = "shared/game-catalogue";
pub const DEF: &str = "shared/game-words";

// region:Parsing
pub fn string(v: &Value) -> Result<&str> {
    v.as_str().with_context(|| format!("需要文本，收到 {v}"))
}
pub fn arr(v: &Value) -> Result<&[Value]> {
    v.as_array().map(Vec::as_slice).context("需要数组")
}
pub fn num(v: &Value) -> Result<usize> {
    v.as_u64()
        .filter(|n| *n <= 9_007_199_254_740_991)
        .and_then(|n| n.try_into().ok())
        .context("需要可精确表示的非负整数")
}
pub fn obj(v: &Value) -> Result<&serde_json::Map<String, Value>> {
    v.as_object().context("需要对象")
}
pub fn js_key(k: &str) -> String {
    if k.is_ascii() {
        k.to_owned()
    } else {
        k.nfkd().filter(|c| !is_combining_mark(*c)).collect()
    }
}
pub fn encode(k: &str) -> String {
    const COMPONENT: &AsciiSet = &NON_ALPHANUMERIC
        .remove(b'-')
        .remove(b'_')
        .remove(b'.')
        .remove(b'!')
        .remove(b'~')
        .remove(b'*')
        .remove(b'\'')
        .remove(b'(')
        .remove(b')');
    utf8_percent_encode(k, COMPONENT).to_string()
}
pub fn assignment(raw: &str, marker: &str) -> Result<Value> {
    let rest = raw
        .split_once(marker)
        .with_context(|| format!("缺少静态数据 {marker}"))?
        .1;
    serde_json::Deserializer::from_str(rest)
        .into_iter::<Value>()
        .next()
        .context("缺少数据")?
        .with_context(|| format!("读取 {marker}"))
}
pub fn data(raw: &str) -> Result<Value> {
    let body = crate::definitions::payload(raw)?;
    serde_json::from_str(&body)
        .or_else(|_| json5::from_str(&body))
        .context("静态数据格式不正确")
}
pub fn read(path: &Path) -> Result<String> {
    let text = fs::read_to_string(path).with_context(|| format!("读取 {}", path.display()))?;
    Ok(if text.contains('\r') {
        text.replace("\r\n", "\n")
    } else {
        text
    })
}
pub fn shard_file(dir: &str, name: &str) -> bool {
    let Some(stem) = name.strip_suffix(".js") else {
        return false;
    };
    let numeric = |v: &str| !v.is_empty() && v.bytes().all(|c| c.is_ascii_digit());
    match dir {
        EX => stem
            .split_once('-')
            .is_some_and(|(p, s)| matches!(p, "words" | "dictionary" | "sentences") && numeric(s)),
        crate::textpacks::DIR => stem
            .rsplit_once('-')
            .is_some_and(|(p, n)| valid_stem(p) && numeric(n)),
        "shared/game-source-groups" => {
            stem == "usage"
                || stem
                    .rsplit_once('-')
                    .is_some_and(|(p, s)| valid_stem(p) && (s == "translations" || numeric(s)))
        }
        d if d.ends_with("/source-packs") => stem
            .split_once('-')
            .is_some_and(|(p, s)| matches!(p, "ids" | "reviewed") && numeric(s)),
        DEF | CAT | "shared/word-links" | "shared/source-pages" | crate::gta_index::DIR => {
            numeric(stem)
        }
        crate::occurrences::DIR => {
            numeric(stem)
                || stem.strip_prefix("hot-").is_some_and(|hex| {
                    !hex.is_empty() && hex.bytes().all(|b| b.is_ascii_hexdigit())
                })
        }
        d if d.ends_with("/evidence") => numeric(stem),
        _ => false,
    }
}
pub fn manifest(root: &Path, dir: &str, hash: &str) -> Result<Versions> {
    ensure!(valid_hash(hash) && safe_path(dir), "清单路径无效 {dir}");
    let text = read(&under(root, &format!("{dir}/hashed/index.{hash}.js"))?)?;
    ensure!(digest(&text) == hash, "清单摘要不一致 {dir}");
    let map: Versions = serde_json::from_str(shards::payload(&text)?)?;
    for (name, h) in &map {
        ensure!(
            name.strip_suffix(".js").is_some_and(valid_stem)
                && h.as_deref().is_some_and(valid_hash),
            "清单条目无效 {dir}/{name}"
        );
    }
    Ok(map)
}
// endregion
#[derive(Clone)]
pub struct Store {
    pub verify: bool,
    pub incremental: bool,
    pub root: PathBuf,
    pub folders: Folders,
    pub counts: Value,
    pub profiles: Value,
    pub inactive: Value,
}
impl Store {
    pub fn open(root: &Path) -> Result<Self> {
        let root = root.canonicalize()?;
        let loader = read(&root.join("shared/words.js"))?;
        let counts = assignment(&loader, "const shardCounts = Object.freeze(")?;
        for k in [
            "definitions",
            "catalogue",
            "examples",
            "links",
            "sourcePages",
        ] {
            ensure!((1..=65536).contains(&num(&counts[k])?), "无效分片数 {k}");
        }
        let inactive: Value =
            serde_json::from_str(&read(&root.join("shared/game-availability.json"))?)?;
        let mut profiles = serde_json::json!({});
        for file in fs::read_dir(root.join("games"))? {
            let file = file?;
            if !file.file_type()?.is_dir() || !file.path().join("project.json").is_file() {
                continue;
            }
            let p: Value = serde_json::from_str(&read(&file.path().join("project.json"))?)?;
            let id = string(&p["id"])?.to_owned();
            ensure!(
                id != "missions"
                    && id.bytes().next().is_some_and(|b| b.is_ascii_lowercase())
                    && id
                        .bytes()
                        .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-')
                    && file.file_name() == if id == "gta" { "gta-vi" } else { &id },
                "无效作品 {id}"
            );
            let channels = arr(&p["channels"])?;
            ensure!(
                channels.len() <= 31
                    && channels
                        .iter()
                        .enumerate()
                        .all(|(i, v)| v.as_str().is_some_and(|s| !s.trim().is_empty())
                            && !channels[..i].contains(v)),
                "无效筛选项 {id}"
            );
            for k in ["source", "authored"] {
                if let Some(f) = p.get(k) {
                    let path = string(f)?;
                    ensure!(
                        safe_path(path)
                            && path.starts_with("games/")
                            && (path.ends_with(".js") || path.ends_with(".json")),
                        "非法语料路径 {path}"
                    )
                }
            }
            ensure!(
                (p.get("fieldbookNotes").is_none()
                    || (p["fieldbookNotes"].is_boolean() && p["source"].is_string()))
                    && (p.get("localSource").is_none() || p["localSource"] == "ink"),
                "作品设置无效 {id}"
            );
            profiles[id] = p;
        }
        for (id, state) in obj(&inactive)? {
            ensure!(
                !profiles[id].is_null() && matches!(state.as_str(), Some("hidden" | "removed")),
                "无效清退状态 {id}"
            );
        }
        ensure!(
            obj(&profiles)?.len() > obj(&inactive)?.len(),
            "至少保留一款作品"
        );
        let mut revisions: BTreeMap<String, String> =
            serde_json::from_value(assignment(&loader, "const shardIndexes = Object.freeze(")?)?;
        for id in obj(&profiles)?.keys().filter(|id| inactive[*id].is_null()) {
            let dirs = if id == "gta" {
                vec![
                    format!("{GTA}/occurrences"),
                    crate::gta_index::DIR.to_owned(),
                ]
            } else if profiles[id]["fieldbookNotes"] == true {
                vec![
                    format!("games/{id}/evidence"),
                    format!("games/{id}/source-packs"),
                ]
            } else {
                continue;
            };
            for dir in dirs {
                if !revisions.contains_key(&dir) && root.join(&dir).join("hashed").is_dir() {
                    for file in fs::read_dir(root.join(&dir).join("hashed"))? {
                        let name = file?.file_name();
                        if let Some(hash) = name
                            .to_str()
                            .and_then(|s| s.strip_prefix("index."))
                            .and_then(|s| s.strip_suffix(".js"))
                            .filter(|h| valid_hash(h))
                        {
                            ensure!(
                                revisions.insert(dir.clone(), hash.to_owned()).is_none(),
                                "停用作品清单不唯一 {dir}"
                            )
                        }
                    }
                }
            }
        }
        let mut folders = Folders::new();
        for (dir, hash) in revisions {
            let mut versions = manifest(&root, &dir, &hash)?;
            let omit = root.join(&dir).join(".retire-shards.tmp");
            if omit.try_exists()? {
                for (name, hash) in serde_json::from_str::<Vec<(String, String)>>(&read(&omit)?)? {
                    if versions.get(&name).and_then(|v| v.as_ref()) == Some(&hash) {
                        versions.remove(&name);
                    }
                }
            }
            for item in fs::read_dir(root.join(&dir))? {
                let item = item?;
                let name = item.file_name().to_string_lossy().into_owned();
                if item.file_type()?.is_file() && shard_file(&dir, &name) {
                    versions.insert(name, None);
                }
            }
            folders.insert(dir, versions);
        }
        Ok(Self {
            verify: false,
            incremental: false,
            root,
            folders,
            profiles,
            inactive,
            counts,
        })
    }
    pub fn active(&self, id: &str) -> bool {
        self.inactive[if id == "missions" { "gta" } else { id }].is_null()
    }
    pub fn text(&self, file: &str) -> Result<String> {
        ensure!(safe_path(file), "非法文件路径 {file}");
        let (dir, name) = file.rsplit_once('/').unwrap_or(("", file));
        if matches!(dir, DEF | CAT | crate::pages::OUTPUT) && shard_file(dir, name) {
            return shards::read(&self.root, &self.folders, dir, name);
        }
        let raw = if self.root.join(file).is_file() {
            read(&under(&self.root, file)?)?
        } else {
            shards::read(&self.root, &self.folders, dir, name)?
        };
        if dir == crate::gta_index::DIR && shard_file(dir, name) {
            return crate::gta_index::expand(raw).with_context(|| file.to_owned());
        }
        Ok(raw)
    }
    pub fn json(&self, file: &str) -> Result<Value> {
        serde_json::from_str(&self.text(file)?).with_context(|| file.to_string())
    }
    pub fn load(&self, file: &str) -> Result<Value> {
        data(&self.text(file)?).with_context(|| file.to_string())
    }
    pub fn write(&self, file: &str, text: &str) -> Result<()> {
        ensure!(safe_path(file), "非法输出路径 {file}");
        if self.verify {
            ensure!(
                self.text(file)? == text,
                "生成内容与已发布文件不一致 {file}"
            );
            return Ok(());
        }
        let path = self.root.join(file);
        let parent = path.parent().context("缺少输出目录")?;
        fs::create_dir_all(parent)?;
        ensure!(
            parent.canonicalize()?.starts_with(&self.root),
            "输出目录越界"
        );
        changed(&path, text)
    }
    pub fn stage(&self, dir: &str, stem: &str, text: &str) -> Result<()> {
        shards::emit(
            self.verify,
            &self.root,
            self.folders.get(dir).context("缺少分片目录")?,
            dir,
            stem,
            text,
        )
    }
}

#[test]
fn static_data_only() {
    assert_eq!(
        data("const rows = {name:'词条',};").unwrap()["name"],
        "词条"
    );
    assert!(data("const rows = makeDictionary();").is_err());
    assert!(data("const rows = [1,2;").is_err());
    assert!(num(&serde_json::json!(9007199254740992u64)).is_err());
}
