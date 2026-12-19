//! Date Everything! 定位表。以完整的路径和场景为键，保留每次引用的原始顺序。
use crate::{
    compression, games,
    publish::{atomic, under},
    store::{Store, arr, num, read},
};
use anyhow::{Context, Result, ensure};
use indexmap::IndexSet;
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::{Path, PathBuf},
};

pub const DIR: &str = "games/date-everything/locations";
pub const FILE: &str = "games/date-everything/locations/index.json.z";
const LIMIT: usize = 64 * 1024 * 1024;
type Row = [String; 2];

#[derive(Debug, Deserialize, Serialize, PartialEq)]
#[serde(deny_unknown_fields)]
pub struct Locations {
    version: u8,
    size: usize,
    rows: Vec<Row>,
    positions: Vec<u32>,
}

// region:Lookup
impl Locations {
    fn decode(bytes: &[u8]) -> Result<Self> {
        let raw = compression::decode(bytes, LIMIT)?;
        let index: Self = serde_json::from_slice(&raw)?;
        ensure!(
            index.version == 1 && index.size > 0 && !index.positions.is_empty(),
            "定位表版本或长度无效"
        );
        ensure!(
            index.rows.iter().all(|r| r.iter().all(|s| !s.is_empty()))
                && index
                    .positions
                    .iter()
                    .all(|&i| (i as usize) < index.rows.len()),
            "定位表含空字段或越界引用"
        );
        Ok(index)
    }

    pub fn get(&self, position: usize, size: usize) -> Result<(&str, &str)> {
        ensure!(size == self.size, "原文分页宽度不一致");
        let i = *self.positions.get(position).context("原文位置越界")?;
        let [id, scene] = self.rows.get(i as usize).context("定位编号越界")?;
        Ok((id, scene))
    }

    pub fn len(&self) -> usize {
        self.positions.len()
    }

    // 每个唯一路径只解析一次，按引用序号恢复原始次序，避免重复查表和克隆译注。
    pub fn project<T>(
        &self,
        size: usize,
        mut resolve: impl FnMut(&str) -> Result<T>,
    ) -> Result<(Vec<T>, &[u32])> {
        ensure!(size == self.size, "原文分页宽度不一致");
        let rows = self
            .rows
            .iter()
            .map(|[id, _]| resolve(id))
            .collect::<Result<Vec<_>>>()?;
        Ok((rows, &self.positions))
    }

    pub fn open(s: &Store) -> Result<Self> {
        let pages = staged(&s.root)?;
        if !pages.is_empty() {
            return from_pages(s, &pages);
        }
        Self::decode(&fs::read(under(&s.root, FILE)?)?).context(FILE)
    }

    fn page(&self, n: usize) -> Result<String> {
        let start = n.checked_mul(self.size).context("定位页越界")?;
        let end = start.saturating_add(self.size).min(self.len());
        ensure!(start < end, "定位页不存在");
        let rows = self.positions[start..end]
            .iter()
            .map(|&i| &self.rows[i as usize])
            .collect::<Vec<_>>();
        Ok(format!(
            "document.currentScript.records = {};\n",
            serde_json::to_string(&rows)?
        ))
    }
}

// endregion

// region:Migration
fn staged(root: &Path) -> Result<BTreeMap<usize, PathBuf>> {
    let dir = under(root, DIR)?;
    ensure!(fs::symlink_metadata(&dir)?.is_dir(), "定位目录不能是链接");
    let mut pages = BTreeMap::new();
    for item in fs::read_dir(&dir)? {
        let item = item?;
        let name = item
            .file_name()
            .into_string()
            .map_err(|_| anyhow::anyhow!("无效定位文件名"))?;
        if let Some(n) = name.strip_suffix(".js") {
            let page = n.parse::<usize>().context("定位分片名无效")?;
            ensure!(
                item.file_type()?.is_file() && n == page.to_string(),
                "定位分片不是普通文件或名称不规范"
            );
            pages.insert(page, item.path());
        }
    }
    Ok(pages)
}

fn parse_page(text: &str) -> Result<Vec<Row>> {
    let json = text
        .strip_prefix("document.currentScript.records = ")
        .and_then(|s| s.strip_suffix(";\n"))
        .context("定位分片格式错误")?;
    let rows: Vec<Row> = serde_json::from_str(json)?;
    ensure!(
        rows.iter().all(|r| r.iter().all(|v| !v.is_empty())),
        "定位信息不完整"
    );
    Ok(rows)
}

fn from_pages(s: &Store, pages: &BTreeMap<usize, PathBuf>) -> Result<Locations> {
    let (size, terms) = games::date_entries(s)?;
    let mut total = 0usize;
    for term in arr(&terms)? {
        ensure!(num(&term[7])? == total, "词条位置不连续");
        total = total.checked_add(num(&term[8])?).context("定位总数越界")?;
    }
    let count = total.div_ceil(size);
    ensure!(
        total > 0 && pages.keys().all(|&i| i < count),
        "定位表有冗余页或缺少词条"
    );
    let old = if pages.len() < count {
        let index = Locations::decode(&fs::read(under(&s.root, FILE)?)?)?;
        ensure!(
            index.len() == total && index.size == size,
            "定位范围变化后需重新生成全部分页"
        );
        Some(index)
    } else {
        None
    };
    let mut rows = IndexSet::new();
    let mut positions = Vec::new();
    for page in 0..count {
        let expected = size.min(total - positions.len());
        if let Some(file) = pages.get(&page) {
            let records = parse_page(&read(file)?).with_context(|| file.display().to_string())?;
            ensure!(records.len() == expected, "第 {page} 页定位数量不符");
            for record in records {
                positions.push(u32::try_from(rows.insert_full(record).0)?);
            }
        } else {
            let old = old.as_ref().context("缺少定位页")?;
            for &i in &old.positions[positions.len()..positions.len() + expected] {
                positions.push(u32::try_from(
                    rows.insert_full(old.rows[i as usize].clone()).0,
                )?);
            }
        }
    }
    Ok(Locations {
        version: 1,
        size,
        rows: rows.into_iter().collect(),
        positions,
    })
}

// 在发布锁内先逐页比对原文，再原子切换。中断后剩余的普通页仍可覆盖已压缩的同一版本。
pub fn compact(s: &Store) -> Result<()> {
    if !s.active("date-everything") || !s.root.join(DIR).try_exists()? {
        return Ok(());
    }
    let pages = staged(&s.root)?;
    if pages.is_empty() {
        return Ok(());
    }
    let index = from_pages(s, &pages)?;
    let raw = serde_json::to_vec(&index)?;
    ensure!(raw.len() <= LIMIT, "定位表过大");
    let bytes = compression::encode(&raw, 9)?;
    for (&n, file) in &pages {
        ensure!(read(file)? == index.page(n)?, "回读定位不符，保留 {n}.js");
    }
    let target = s.root.join(FILE);
    if !target.try_exists()? || fs::read(under(&s.root, FILE)?)? != bytes {
        atomic(&target, |out| Ok(out.write_all(&bytes)?))?;
    }
    ensure!(
        Locations::decode(&fs::read(under(&s.root, FILE)?)?)? == index,
        "定位表落盘校验失败"
    );
    for (&n, file) in &pages {
        ensure!(
            fs::symlink_metadata(file)?.is_file() && read(file)? == index.page(n)?,
            "切换后定位分片有新改动 {n}"
        );
        fs::remove_file(file)?;
    }
    eprintln!(
        "Date Everything! · {} 页 · {} 个位置 · {} 个引用 · {} 字节",
        pages.len(),
        index.rows.len(),
        index.len(),
        bytes.len()
    );
    Ok(())
}

// endregion

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn partial_edit_and_failed_conversion_preserve_other_pages() -> Result<()> {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local-game-inputs");
        fs::create_dir_all(&base)?;
        let work = tempfile::tempdir_in(base)?;
        let s = Store {
            incremental: false,
            verify: false,
            root: work.path().canonicalize()?,
            folders: Default::default(),
            counts: Default::default(),
            profiles: Default::default(),
            inactive: Default::default(),
        };
        let dir = s.root.join(DIR);
        fs::create_dir_all(&dir)?;
        fs::write(
            dir.parent().unwrap().join("data.js"),
            "const dateEverythingLocationBlockSize = 2;\nconst dateEverythingEntries = [[0,0,0,0,0,0,0,0,3]];\n",
        )?;
        let first = "document.currentScript.records = [[\"a\",\"对白\"],[\"b\",\"选项\"]];\n";
        let second = "document.currentScript.records = [[\"a\",\"对白\"]];\n";
        fs::write(dir.join("0.js"), first)?;
        fs::write(dir.join("1.js"), second)?;
        compact(&s)?;
        let file = s.root.join(FILE);
        let old = fs::read(&file)?;
        assert!(!dir.join("0.js").exists());
        fs::write(dir.join("1.js"), "damaged")?;
        assert!(compact(&s).is_err());
        assert_eq!(fs::read(&file)?, old);
        assert_eq!(read(&dir.join("1.js"))?, "damaged");
        fs::write(dir.join("1.js"), second.replace("对白", "选项"))?;
        compact(&s)?;
        let index = Locations::open(&s)?;
        assert_eq!(index.page(0)?, first);
        assert_eq!(index.get(2, 2)?, ("a", "选项"));
        Ok(())
    }

    #[test]
    fn preserves_order_and_scene_and_rejects_invalid_indices() {
        let mut index = Locations {
            version: 1,
            size: 2,
            rows: vec![["a".into(), "对白".into()], ["a".into(), "选项".into()]],
            positions: vec![1, 0, 1],
        };
        let encode =
            |v: &Locations| compression::encode(&serde_json::to_vec(v).unwrap(), 7).unwrap();
        assert_eq!(Locations::decode(&encode(&index)).unwrap(), index);
        assert_eq!(
            parse_page(&index.page(0).unwrap()).unwrap(),
            vec![index.rows[1].clone(), index.rows[0].clone()]
        );
        assert_eq!(
            parse_page(&index.page(1).unwrap()).unwrap(),
            vec![index.rows[1].clone()]
        );
        let (rows, order) = index.project(2, |id| Ok(id.to_string())).unwrap();
        assert_eq!(order, &[1, 0, 1]);
        assert_eq!(rows, ["a", "a"]);
        assert!(index.get(0, 3).is_err());
        assert!(index.get(3, 2).is_err());
        index.positions.push(2);
        assert!(Locations::decode(&encode(&index)).is_err());
        assert!(parse_page("document.currentScript.records = [[\"x\"]];\n").is_err());
    }
}
