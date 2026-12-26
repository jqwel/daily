//! 按全站词库的原顺序读取分片，同时检查归属、内容和版本。
use crate::{
    collect::{Collections, hash},
    shards::{bucket, payload},
    spelling,
    store::*,
};
use anyhow::{Context, Result, ensure};
use serde_json::Value;

use sha2::{Digest, Sha256};
use std::collections::{HashMap, HashSet};

// region:Library
fn check_exclusions(excluded: &[usize], len: usize) -> Result<()> {
    ensure!(
        excluded.iter().all(|&i| i < len) && excluded.windows(2).all(|v| v[0] < v[1]),
        "随机排除位置无效"
    );
    Ok(())
}
pub fn scope(text: &str) -> Result<Vec<Vec<Value>>> {
    scope_rows(text)
}
pub fn scope_rows<T: serde::de::DeserializeOwned>(text: &str) -> Result<Vec<T>> {
    let decoded = crate::definitions::payload(text)?;
    if let std::borrow::Cow::Owned(data) = decoded {
        let (rows, excluded): (Vec<T>, Vec<usize>) = serde_json::from_str(&data)?;
        check_exclusions(&excluded, rows.len())?;
        return Ok(rows);
    }
    let raw = decoded.as_ref();
    let rows = if let Some(s) = raw.strip_prefix("Object.assign(") {
        s.rsplit_once(",{randomExcluded:")
            .context("词库随机范围无效")?
            .0
    } else {
        raw
    };
    Ok(serde_json::from_str(rows)?)
}
pub fn read(s: &Store) -> Result<(Collections, Vec<Value>)> {
    read_with(s, |path| s.text(path))
}
fn read_with(
    s: &Store,
    mut load: impl FnMut(&str) -> Result<String>,
) -> Result<(Collections, Vec<Value>)> {
    let metadata = load("shared/word-index.js")?;
    let mut c = Collections {
        projects: assignment(&metadata, "const wordProjects = ")?,
        games: assignment(&metadata, "const gameWordProjects = ")?,
        profiles: assignment(&metadata, "const gameProfiles = ")?,
        ..Default::default()
    };
    let files = assignment(&metadata, "const lookupScopeFiles = ")?;
    for (id, file) in obj(&files)? {
        let name = string(file)?;
        ensure!(
            name == format!("{}.js", crate::links::file_key(id)),
            "项目文件名错误"
        );
        c.rows.insert(
            id.clone(),
            scope(&load(&format!("shared/lookup-scopes/{name}"))?)?,
        );
    }
    let mut catalog = HashMap::new();
    let parts = num(&s.counts["catalogue"])?;
    for i in 0..parts {
        let rows: Vec<Value> = serde_json::from_str(payload(&load(&format!("{CAT}/{i}.js"))?)?)?;
        for row in rows {
            let k = spelling(string(&row[0])?);
            ensure!(
                bucket(&k, parts) == i && catalog.insert(k, row).is_none(),
                "词库分片错位或词形重复"
            );
        }
    }
    let mut rows = Vec::new();
    for (id, terms) in &c.rows {
        if c.games.get(id).is_some() {
            for term in terms {
                let k = spelling(string(&term[0])?);
                if let Some(row) = catalog.remove(&k) {
                    rows.push(row);
                }
            }
        }
    }
    ensure!(catalog.is_empty(), "存在无归属词条");
    owners(&c, &rows)?;
    Ok((c, rows))
}
fn owners(c: &Collections, rows: &[Value]) -> Result<()> {
    let mut seen = HashSet::new();
    let mut expected = rows.iter();
    let mut links = HashSet::new();
    for row in rows {
        let key = spelling(string(&row[0])?);
        for m in arr(&row[3])? {
            links.insert((string(&m[0])?, key.clone()));
        }
    }
    for (id, terms) in &c.rows {
        if c.games.get(id).is_some() {
            for r in terms {
                let key = spelling(string(&r[0])?);
                ensure!(
                    links.remove(&(id.as_str(), key.clone())),
                    "词条归属错误 {id}/{key}"
                );
                if seen.insert(key.clone()) {
                    let next = expected.next().context("多余词条")?;
                    ensure!(spelling(string(&next[0])?) == key, "顺序错误 {id}/{key}");
                }
            }
        }
    }
    ensure!(
        links.is_empty() && expected.next().is_none(),
        "词库归属不完整"
    );
    Ok(())
}
pub fn verify(s: &Store, c: &Collections, rows: &[Value]) -> Result<()> {
    let (ownership, tables) = rayon::join(
        || owners(c, rows),
        || rayon::join(|| verify_scopes(s, c), || verify_catalogue(s, rows)),
    );
    ownership?;
    tables.0?;
    tables.1
}

fn verify_scopes(s: &Store, c: &Collections) -> Result<()> {
    use rayon::prelude::*;
    let meta = s.text("shared/word-index.js")?;
    let files = assignment(&meta, "const lookupScopeFiles = ")?;
    ensure!(
        obj(&files)?.keys().eq(c.rows.keys())
            && assignment(&meta, "const gameWordProjects = ")? == c.games,
        "项目顺序错误"
    );
    obj(&files)?
        .iter()
        .collect::<Vec<_>>()
        .par_iter()
        .try_for_each(|(id, file)| -> Result<()> {
            let file = string(file)?;
            let raw = s.text(&format!("shared/lookup-scopes/{file}"))?;
            let decoded = crate::definitions::payload(&raw)?;
            let expected = &c.rows[*id];
            let actual = if let std::borrow::Cow::Owned(data) = &decoded {
                let (rows, excluded): (&serde_json::value::RawValue, Vec<usize>) =
                    serde_json::from_str(data)?;
                check_exclusions(&excluded, expected.len())?;
                rows.get()
            } else if decoded.starts_with("Object.assign(") {
                ensure!(scope(&raw)? == *expected, "项目内容错误 {id}");
                return Ok(());
            } else {
                decoded.as_ref()
            };
            ensure!(
                actual == serde_json::to_string(expected)?,
                "项目内容错误 {id}"
            );
            Ok(())
        })
}

fn verify_catalogue(s: &Store, rows: &[Value]) -> Result<()> {
    use rayon::prelude::*;
    let parts = num(&s.counts["catalogue"])?;
    let mut groups = vec![Vec::new(); parts];
    for row in rows {
        let k = spelling(string(&row[0])?);
        groups[bucket(&k, parts)].push(row);
    }
    groups
        .into_par_iter()
        .enumerate()
        .try_for_each(|(i, expected)| -> Result<()> {
            let mut expected = expected
                .into_iter()
                .map(|r| Ok((spelling(string(&r[0])?), r)))
                .collect::<Result<HashMap<_, _>>>()?;
            let actual = s.load(&format!("{CAT}/{i}.js"))?;
            for row in arr(&actual)? {
                let key = spelling(string(&row[0])?);
                ensure!(expected.remove(&key) == Some(row), "目录内容变化 {key}");
            }
            ensure!(expected.is_empty(), "目录分片缺行 {i}");
            Ok(())
        })
}

// endregion
pub fn version(s: &Store, c: &Collections, rows: &[Value]) -> Result<String> {
    let mut lookup = Sha256::new();
    lookup.update("const dailyLookupCollections = {\n");
    for (n, (id, items)) in c.rows.iter().enumerate() {
        if n > 0 {
            lookup.update(",\n");
        }
        lookup.update(serde_json::to_vec(id)?);
        lookup.update(":[");
        for (i, r) in items.iter().enumerate() {
            if i > 0 {
                lookup.update(",\n");
            }
            lookup.update(serde_json::to_vec(r)?);
        }
        lookup.update("]");
    }
    lookup.update("\n};\n");
    let mut games = Sha256::new();
    games.update("const gameCatalogueRows = [\n");
    for (i, row) in rows.iter().enumerate() {
        if i > 0 {
            games.update(",\n");
        }
        games.update(serde_json::to_vec(row)?);
    }
    games.update("\n];\n");
    Ok(hash(&serde_json::to_string(&(
        format!("{:x}", lookup.finalize()),
        format!("{:x}", games.finalize()),
        version_parts(s)?,
    ))?))
}
fn version_parts(s: &Store) -> Result<Vec<(String, &String)>> {
    let mut parts = Vec::new();
    for dir in [EX, DEF] {
        for (name, version) in &s.folders[dir] {
            if dir == EX && !name.starts_with("words-") && !name.starts_with("sentences-") {
                continue;
            }
            parts.push((
                format!("{dir}/{name}"),
                version.as_ref().context("语料转换前请先发布暂存分片")?,
            ));
        }
    }
    Ok(parts)
}

// 记录首次解析的确切输入。复核时仍通过分片读取器校验发布摘要和内容，
// 只有文件或清单变化时才重新解析整份词库，沿用原有语义版本判断。
pub struct Snapshot {
    pub version: String,
    count: usize,
    parts: String,
    files: Vec<(String, [u8; 32])>,
}
impl Snapshot {
    fn matches(
        &self,
        count: usize,
        parts: &str,
        mut load: impl FnMut(&str) -> Result<String>,
    ) -> Result<bool> {
        if self.count != count || self.parts != parts {
            return Ok(false);
        }
        for (name, digest) in &self.files {
            let now: [u8; 32] = Sha256::digest(load(name)?.as_bytes()).into();
            if &now != digest {
                return Ok(false);
            }
        }
        Ok(true)
    }
    pub fn verify(&self, s: &Store) -> Result<()> {
        let parts = hash(&serde_json::to_string(&version_parts(s)?)?);
        if !self.matches(num(&s.counts["catalogue"])?, &parts, |name| s.text(name))? {
            let (c, rows) = read(s)?;
            ensure!(
                version(s, &c, &rows)? == self.version,
                "检查期间发布版本发生变化"
            );
        }
        Ok(())
    }
}
pub fn catalogue(s: &Store) -> Result<(std::sync::Arc<Snapshot>, Vec<Value>)> {
    let mut files = Vec::new();
    let (c, rows) = read_with(s, |path| {
        let body = s.text(path)?;
        files.push((path.to_owned(), Sha256::digest(body.as_bytes()).into()));
        Ok(body)
    })?;
    let snapshot = Snapshot {
        version: version(s, &c, &rows)?,
        count: num(&s.counts["catalogue"])?,
        parts: hash(&serde_json::to_string(&version_parts(s)?)?),
        files,
    };
    Ok((std::sync::Arc::new(snapshot), rows))
}

#[test]
fn snapshot_checks_every_input_even_if_lengths_match() -> Result<()> {
    let s = Snapshot {
        version: "v".into(),
        count: 2,
        parts: "parts".into(),
        files: ["first", "second"]
            .into_iter()
            .map(|name| (name.to_owned(), Sha256::digest(name.as_bytes()).into()))
            .collect(),
    };
    let same = |name: &str| Ok(name.to_owned());
    assert!(s.matches(2, "parts", same)?);
    assert!(!s.matches(1, "parts", same)?);
    assert!(!s.matches(2, "other", same)?);
    assert!(!s.matches(2, "parts", |name| Ok(name.replace("second", "SECOND")))?);
    assert!(
        s.matches(2, "parts", |_| anyhow::bail!("读取失败"))
            .is_err()
    );
    Ok(())
}
