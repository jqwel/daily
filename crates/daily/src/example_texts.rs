//! 只在指定的例句文本列中用正整数引用共享正文。来源、署名、词义和译注仍属于各自记录。
use crate::store::{Store, arr, obj};
use anyhow::{Context, Result, bail, ensure};
use serde_json::{Value, json, value::RawValue};
use std::collections::{BTreeMap, HashMap};
pub mod revise;

const FILE: &str = "games/fieldbook/example-texts.json";

/// 旧版回填本站译文时只保留英文编号、作者和许可。残缺的双语署名不能按本站译文处理。
pub fn site_translation(credit: &Value) -> Option<bool> {
    match credit.as_array()?.as_slice() {
        [id, author, license]
            if id.as_u64()? > 0 && author.is_string() && matches!(license.as_u64()?, 0 | 1) =>
        {
            Some(true)
        }
        [_, _, _, zh_id, zh_author, _, ..] => {
            Some(zh_id.is_null() && (zh_author.is_null() || zh_author.as_str() == Some("")))
        }
        _ => None,
    }
}

#[derive(Clone, Copy)]
pub enum Layout {
    Field,
    Gta,
    Date,
    Dogs,
    Translations,
}

// region:Columns
impl Layout {
    fn visit(self, data: &mut Value, mut cell: impl FnMut(&mut Value) -> Result<()>) -> Result<()> {
        let mut pair = |v: &mut Value, start: usize| -> Result<()> {
            let fields = v
                .as_array_mut()
                .and_then(|a| a.get_mut(start..start + 2))
                .context("例句缺少英中字段")?;
            for field in fields {
                cell(field)?;
            }
            Ok(())
        };
        match self {
            Layout::Field => {
                for row in data.as_array_mut().context("词库需要数组")? {
                    pair(row.get_mut(3).context("缺少例句")?, 0)?;
                    for sample in row
                        .get_mut(6)
                        .and_then(Value::as_array_mut)
                        .context("缺少原文")?
                    {
                        pair(sample, 1)?;
                    }
                }
            }
            Layout::Date => {
                for row in data.as_array_mut().context("缺少词库")? {
                    pair(row, 3)?;
                }
            }
            Layout::Dogs => {
                for row in data
                    .get_mut("entries")
                    .and_then(Value::as_array_mut)
                    .context("缺少词条")?
                {
                    pair(row, 3)?;
                }
                for row in data
                    .get_mut("records")
                    .and_then(Value::as_object_mut)
                    .context("缺少出处")?
                    .values_mut()
                {
                    pair(row, 0)?;
                }
            }
            Layout::Gta => {
                for row in data
                    .get_mut("examples")
                    .and_then(Value::as_array_mut)
                    .context("缺少授权例句")?
                {
                    cell(row.get_mut(1).context("缺少英文")?)?;
                    if !row[4].is_null() {
                        cell(row[4].get_mut(1).context("缺少译文")?)?;
                    }
                }
            }
            Layout::Translations => {
                for value in data.as_object_mut().context("缺少翻译表")?.values_mut() {
                    cell(value)?;
                }
            }
        }
        Ok(())
    }
}
#[derive(Default)]
pub struct Texts(HashMap<u32, String>);
impl Texts {
    fn parse(raw: &str) -> Result<Self> {
        let rows: Vec<(u32, String)> = serde_json::from_str(raw)?;
        let mut map = HashMap::with_capacity(rows.len());
        for (key, body) in rows {
            ensure!(
                key != 0 && !body.is_empty() && map.insert(key, body).is_none(),
                "无效或重复的例句正文编号 {key}"
            );
        }
        Ok(Self(map))
    }
    pub fn open(s: &Store) -> Result<Self> {
        if !s.root.join(FILE).try_exists()? {
            return Ok(Self::default());
        }
        Self::parse(&s.text(FILE)?)
    }
    fn render(&self) -> Result<String> {
        let mut out = String::from("[\n");
        let ordered = self.0.iter().collect::<BTreeMap<_, _>>();
        for (i, row) in ordered.into_iter().enumerate() {
            if i != 0 {
                out.push_str(",\n");
            }
            out.push_str(&serde_json::to_string(&row)?);
        }
        out.push_str("\n]\n");
        Ok(out)
    }
    fn body<'a>(&'a self, field: &'a Value) -> Result<&'a str> {
        if let Some(s) = field.as_str() {
            return Ok(s);
        }
        let key = u32::try_from(field.as_u64().context("非法例句正文引用")?)?;
        self.0
            .get(&key)
            .map(String::as_str)
            .with_context(|| format!("例句正文编号不存在 {key}"))
    }
    pub fn resolve(&self, layout: Layout, data: &mut Value) -> Result<()> {
        layout.visit(data, |field| {
            if field.is_string() || field.is_null() {
                return Ok(());
            }
            *field = Value::String(self.body(field)?.to_owned());
            Ok(())
        })
    }
}
// endregion

// region:Migration
// 在原文件上仅替换目标 JSON 值，保留其余内容、排版和静态赋值。所有偏移均来自同一输入。
fn substitute(
    src: &str,
    old: &Value,
    new: &Value,
    raw: &RawValue,
    out: &mut String,
    pos: &mut usize,
) -> Result<()> {
    if old == new {
        return Ok(());
    }
    match old {
        Value::Array(values) => {
            let children: Vec<&RawValue> = serde_json::from_str(raw.get())?;
            let updated = arr(new)?;
            ensure!(
                values.len() == updated.len() && values.len() == children.len(),
                "例句记录数量变化"
            );
            for ((a, b), child) in values.iter().zip(updated).zip(children) {
                if a != b {
                    substitute(src, a, b, child, out, pos)?;
                }
            }
        }
        Value::Object(values) => {
            let children: HashMap<String, &RawValue> = serde_json::from_str(raw.get())?;
            ensure!(
                values.len() == obj(new)?.len() && values.len() == children.len(),
                "例句键冲突"
            );
            for (k, a) in values {
                if a != &new[k] {
                    substitute(
                        src,
                        a,
                        &new[k],
                        children.get(k).context("缺少例句键")?,
                        out,
                        pos,
                    )?;
                }
            }
        }
        Value::Number(_) | Value::String(_) => {
            let start = (raw.get().as_ptr() as usize)
                .checked_sub(src.as_ptr() as usize)
                .context("例句偏移越界")?;
            out.push_str(src.get(*pos..start).context("例句顺序不符")?);
            out.push_str(&new.to_string());
            *pos = start.checked_add(raw.get().len()).context("例句长度越界")?;
        }
        _ => bail!("例句数据类型不符"),
    }
    Ok(())
}
fn payload<'a>(path: &str, src: &'a str) -> Result<&'a RawValue> {
    let body = if path.ends_with(".js") {
        let marker = if path == "games/date-everything/data.js" {
            "const dateEverythingEntries = "
        } else {
            " = "
        };
        src.split_once(marker)
            .context("缺少静态赋值")?
            .1
            .trim_end()
            .strip_suffix(';')
            .context("静态数据未结束")?
    } else {
        src
    };
    Ok(serde_json::from_str(body)?)
}
fn rewrite(src: &str, raw: &RawValue, old: &Value, new: &Value) -> Result<String> {
    let mut out = String::with_capacity(src.len());
    let mut pos = 0;
    substitute(src, old, new, raw, &mut out, &mut pos)?;
    out.push_str(src.get(pos..).context("例句结尾越界")?);
    Ok(out)
}
fn files(s: &Store) -> Result<Vec<(String, Layout)>> {
    let mut list = vec![
        ("games/gta-vi/lexicon/data.js".into(), Layout::Gta),
        (
            "games/gta-vi/lexicon/example-translations.js".into(),
            Layout::Translations,
        ),
        ("games/date-everything/data.js".into(), Layout::Date),
        (
            "games/watch-dogs-legion/reviewed-corpus.json".into(),
            Layout::Dogs,
        ),
    ];
    for (id, profile) in obj(&s.profiles)? {
        if profile["fieldbookNotes"] == true {
            list.push((format!("games/{id}/data.js"), Layout::Field));
        }
    }
    list.sort_by(|a, b| a.0.cmp(&b.0));
    Ok(list)
}
// 手动预检始终读取完整输入。日常操作只复用已核对的例句正文版本，
// 校对凭证、词频和无关语料的变化不会触发二次解析。
const RECEIPT: &str = ".local-game-inputs/build-cache/example-texts-v1.sha256";

pub fn compact(s: &Store) -> Result<()> {
    let list = files(s)?;
    if s.root.join(RECEIPT).try_exists()? {
        let mut paths: Vec<_> = list.iter().map(|(p, _)| p.clone()).collect();
        paths.push(FILE.to_owned());
        if s.text(RECEIPT)? == format!("{}\n", crate::inventory::fingerprint(&s.root, &paths)?) {
            return Ok(());
        }
    }
    let stats = migrate_files(s, list, true, false)?;
    crate::release_workspaces();
    if stats.changed > 0 || stats.table_changed {
        eprintln!(
            "例句自动去重 · 改写 {} 份词库 · 共享表{} · {} → {} 字节",
            stats.changed,
            if stats.table_changed {
                "已更新"
            } else {
                "未变化"
            },
            stats.before,
            stats.after
        );
    }
    Ok(())
}

pub fn migrate(s: &Store, apply: bool, expand: bool) -> Result<()> {
    let write = apply || expand;
    let Stats {
        changed,
        table_changed,
        texts,
        refs,
        before,
        after,
    } = migrate_files(s, files(s)?, write, expand)?;
    println!(
        "{}",
        json!({"applied":write,"expanded":expand,"changed":changed,"tableChanged":table_changed,"texts":texts,"references":refs,"beforeBytes":before,"afterBytes":after})
    );
    Ok(())
}

struct Stats {
    // changed 沿用词库文件数，单独统计共享表，避免只回收孤立正文时误报无改动。
    changed: usize,
    table_changed: bool,
    texts: usize,
    refs: usize,
    before: usize,
    after: usize,
}

struct Input {
    path: String,
    layout: Layout,
    src: String,
    output: Option<String>,
}

impl Input {
    // 未改动的文件在首次统计时已核对全部引用，只对实际替换的文件做还原比对。
    fn rewrite(&mut self, texts: &Texts, ids: &HashMap<String, u32>, expand: bool) -> Result<()> {
        let raw = payload(&self.path, &self.src)?;
        let mut original: Value = serde_json::from_str(raw.get())?;
        let mut target = original.clone();
        if expand {
            texts.resolve(self.layout, &mut target)?;
        } else {
            self.layout.visit(&mut target, |field| {
                if !field.is_null()
                    && let Some(&id) = ids.get(texts.body(field)?)
                {
                    *field = json!(id);
                }
                Ok(())
            })?;
        }
        let out = rewrite(&self.src, raw, &original, &target)?;
        drop(target);
        texts.resolve(self.layout, &mut original)?;
        let mut reread: Value = serde_json::from_str(payload(&self.path, &out)?.get())?;
        texts.resolve(self.layout, &mut reread)?;
        ensure!(reread == original, "迁移改变了词库 {}", self.path);
        self.output = Some(out);
        Ok(())
    }
}

fn migrate_files(
    s: &Store,
    list: Vec<(String, Layout)>,
    write: bool,
    expand: bool,
) -> Result<Stats> {
    let old_table = if s.root.join(FILE).try_exists()? {
        Some(s.text(FILE)?)
    } else {
        None
    };
    let mut texts = old_table
        .as_deref()
        .map(Texts::parse)
        .transpose()?
        .unwrap_or_default();
    let mut ids = HashMap::<String, u32>::with_capacity(texts.0.len());
    for (&key, body) in &texts.0 {
        // 同文多号时固定沿用最小编号，避免哈希表遍历顺序影响结果。
        ids.entry(body.clone())
            .and_modify(|id| *id = (*id).min(key))
            .or_insert(key);
    }
    let mut inputs = Vec::with_capacity(list.len());
    let mut dirty = vec![false; list.len()];
    let mut used = std::collections::HashSet::new();
    let mut refs = 0usize;
    // 只统计尚未入表的字符串。已共享的正文不再逐条展开和克隆。
    let mut inline = HashMap::<String, Vec<usize>>::new();
    for (i, (path, layout)) in list.into_iter().enumerate() {
        let src = s.text(&path)?;
        let mut data: Value = serde_json::from_str(payload(&path, &src)?.get())?;
        layout
            .visit(&mut data, |value| {
                if value.is_null() {
                    return Ok(());
                }
                let text = texts.body(value)?;
                if expand {
                    dirty[i] |= !value.is_string();
                } else if let Some(&id) = ids.get(text) {
                    dirty[i] |= value.as_u64() != Some(u64::from(id));
                    used.insert(id);
                    refs += 1;
                } else if !text.is_empty() {
                    inline.entry(text.to_owned()).or_default().push(i);
                }
                Ok(())
            })
            .with_context(|| path.clone())?;
        inputs.push(Input {
            path,
            layout,
            src,
            output: None,
        });
    }
    let old_max = texts.0.keys().copied().max().unwrap_or(0);
    let mut last = old_max;
    let mut added: Vec<_> = inline
        .into_iter()
        .filter(|(_, occurrences)| occurrences.len() > 1)
        .collect();
    added.sort_unstable_by(|a, b| b.1.len().cmp(&a.1.len()).then(a.0.cmp(&b.0)));
    for (text, occurrences) in added {
        let key = last.checked_add(1).context("例句编号溢出")?;
        let count = occurrences.len();
        let len = serde_json::to_string(&text)?.len();
        let width = key.to_string().len();
        if count * len <= len + width + 5 + count * width {
            continue;
        }
        for i in occurrences {
            dirty[i] = true;
        }
        texts.0.insert(key, text.clone());
        ids.insert(text, key);
        used.insert(key);
        refs += count;
        last = key;
    }
    for (input, changed) in inputs.iter_mut().zip(dirty) {
        if changed {
            input.rewrite(&texts, &ids, expand)?;
        }
    }
    drop(ids);
    // 只在同时有新增及回收时才需要单独的过渡表。
    let staged = if write && !expand && used.len() != texts.0.len() && last != old_max {
        Some(texts.render()?)
    } else {
        None
    };
    texts.0.retain(|k, _| used.contains(k));
    let final_table = texts.render()?;
    let mut stats = Stats {
        changed: 0,
        table_changed: old_table.as_deref() != Some(final_table.as_str()),
        texts: used.len(),
        refs,
        before: old_table.as_ref().map_or(0, String::len),
        after: final_table.len(),
    };
    for input in &inputs {
        stats.changed += usize::from(input.output.is_some());
        stats.before += input.src.len();
        stats.after += input.output.as_ref().unwrap_or(&input.src).len();
    }
    if !write {
        return Ok(stats);
    }
    for input in &inputs {
        ensure!(
            s.text(&input.path)? == input.src,
            "词库已变化 {}",
            input.path
        );
    }
    ensure!(
        match old_table.as_ref() {
            Some(raw) => s.text(FILE)? == *raw,
            None => !s.root.join(FILE).try_exists()?,
        },
        "共享例句表已变化"
    );
    // 先发布兼容新旧引用的并集。任何一步中断后，已写和未写的文件都能读取、重试。
    if last != old_max {
        let union = staged.as_ref().unwrap_or(&final_table);
        s.write(FILE, union)?;
        ensure!(s.text(FILE)? == *union, "共享表过渡版本回读不一致");
    }
    for input in &inputs {
        if let Some(out) = &input.output {
            let path = &input.path;
            ensure!(s.text(path)? == input.src, "迁移期间词库变化 {path}");
            s.write(path, out)?;
            ensure!(s.text(path)? == *out, "例句回读不一致 {path}");
        }
    }
    if staged.is_some() || (last == old_max && stats.table_changed) {
        s.write(FILE, &final_table)?;
    }
    ensure!(Texts::open(s)?.0 == texts.0, "共享表回读不一致");
    if !expand {
        // 收据绑定实际比对过的输出，避免把迁移结束时的外部改动误记为已处理。
        let mut rows: Vec<_> = inputs
            .iter()
            .map(|input| {
                let text = input.output.as_ref().unwrap_or(&input.src);
                (input.path.as_str(), Some(crate::inventory::digest(text)))
            })
            .collect();
        rows.push((FILE, Some(crate::inventory::digest(&final_table))));
        rows.sort_unstable();
        s.write(
            RECEIPT,
            &format!("{}\n", crate::inventory::fingerprint_rows(&rows)?),
        )?;
    }
    Ok(stats)
}
// endregion
#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, path::Path};

    const OVERRIDES: &str = "games/gta-vi/lexicon/example-translations.js";
    const SAMPLE: &str = "games/test/data.js";

    fn fixture() -> Result<(tempfile::TempDir, Store)> {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local-game-inputs");
        fs::create_dir_all(&base)?;
        let dir = tempfile::tempdir_in(base)?;
        let s = Store {
            incremental: false,
            verify: false,
            root: dir.path().canonicalize()?,
            folders: Default::default(),
            counts: Default::default(),
            profiles: json!({"test":{"fieldbookNotes":true}}),
            inactive: json!({}),
        };
        for (path, body) in [
            (
                "games/gta-vi/lexicon/data.js",
                "const gta = {\"examples\":[[7,1,\"a\",1,null]]};\n",
            ),
            (OVERRIDES, "const zh = {\"7\":2};\n"),
            (
                "games/date-everything/data.js",
                "const dateEverythingEntries = [];\n",
            ),
            (
                "games/watch-dogs-legion/reviewed-corpus.json",
                "{\"entries\":[],\"records\":{}}\n",
            ),
            (
                SAMPLE,
                r#"const rows = [["w","ipa","义",[1,2,[7,"a",1,null,"",0]],1,"",[]]];"#,
            ),
            (FILE, r#"[[1,"Same."],[2,"原译"]]"#),
            (
                "games/fieldbook/example-translations.json",
                r#"{"7":"原译"}"#,
            ),
        ] {
            s.write(path, body)?;
        }
        Ok((dir, s))
    }

    #[test]
    fn review_compacts_only_changed_sources_and_reuses_verified_outputs() -> Result<()> {
        let (_dir, s) = fixture()?;
        let edit = r#"[{"id":7,"en":"Same.","old":"原译","zh":"需要在不同词库间共享的新译文"}]"#;
        let original = s.text(SAMPLE)?;
        revise::run(&s, edit, false)?;
        assert_eq!(s.text(SAMPLE)?, original);
        assert!(!s.root.join(RECEIPT).exists());
        compact(&s)?;
        let previous = s.text(RECEIPT)?;
        revise::run(&s, edit, true)?;
        let plan = migrate_files(&s, files(&s)?, false, false)?;
        assert_eq!((plan.changed, plan.refs), (2, 4));
        assert!(plan.after < plan.before);
        assert_eq!(s.text(RECEIPT)?, previous);
        compact(&s)?;
        let table = Texts::open(&s)?;
        assert_eq!(table.0.len(), 2);
        assert_eq!(table.body(&json!(1))?, "Same.");
        assert_eq!(table.body(&json!(3))?, "需要在不同词库间共享的新译文");
        assert_eq!(s.text(SAMPLE)?, original.replace("[1,2,", "[1,3,"));
        assert_eq!(s.text(OVERRIDES)?, "const zh = {\"7\":3};\n");
        assert_ne!(s.text(RECEIPT)?, previous);
        let paths = files(&s)?
            .into_iter()
            .map(|(p, _)| p)
            .chain([FILE.into()])
            .collect::<Vec<_>>();
        assert_eq!(
            s.text(RECEIPT)?,
            format!("{}\n", crate::inventory::fingerprint(&s.root, &paths)?)
        );
        let modified = fs::metadata(s.root.join(SAMPLE))?.modified()?;
        revise::run(&s, edit, true)?;
        compact(&s)?;
        assert_eq!(fs::metadata(s.root.join(SAMPLE))?.modified()?, modified);
        let plan = migrate_files(&s, files(&s)?, false, false)?;
        assert_eq!((plan.changed, plan.before), (0, plan.after));
        Ok(())
    }

    #[test]
    fn table_only_changes_are_visible_even_at_equal_size() -> Result<()> {
        let (_dir, s) = fixture()?;
        compact(&s)?;
        let original = s.text(FILE)?;
        let mut table = Texts::open(&s)?;
        table.0.insert(9, "已撤回的例句".into());
        let orphan = table.render()?;
        s.write(FILE, &orphan)?;
        let plan = migrate_files(&s, files(&s)?, false, false)?;
        assert_eq!(plan.changed, 0);
        assert!(plan.table_changed && plan.after < plan.before);
        assert_eq!(s.text(FILE)?, orphan);
        compact(&s)?;
        assert_eq!(s.text(FILE)?, original);
        let reordered = original.replacen("[\n", "[ ", 1);
        assert_ne!(original, reordered);
        s.write(FILE, &reordered)?;
        let applied = migrate_files(&s, files(&s)?, true, false)?;
        assert_eq!(applied.changed, 0);
        assert_eq!(applied.before, applied.after);
        assert!(applied.table_changed);
        assert_eq!(s.text(FILE)?, original);
        assert!(!migrate_files(&s, files(&s)?, false, false)?.table_changed);
        Ok(())
    }

    #[test]
    fn compact_handles_aliases_expansion_and_dangling_references() -> Result<()> {
        let (_dir, s) = fixture()?;
        compact(&s)?;
        let checked = s.text(RECEIPT)?;
        s.write(FILE, r#"[[1,"Same."]]"#)?;
        assert!(compact(&s).is_err());
        assert_eq!(s.text(RECEIPT)?, checked);
        assert_eq!(s.text(OVERRIDES)?, "const zh = {\"7\":2};\n");
        s.write(FILE, r#"[[1,"Same."],[2,"原译"],[4,"原译"]]"#)?;
        s.write(OVERRIDES, "const zh = {\"7\":4};\n")?;
        compact(&s)?;
        assert_eq!(s.text(OVERRIDES)?, "const zh = {\"7\":2};\n");
        assert_eq!(Texts::open(&s)?.0.len(), 2);
        migrate(&s, false, true)?;
        assert!(Texts::open(&s)?.0.is_empty());
        assert!(
            s.text(SAMPLE)?
                .contains(r#"["Same.","原译",[7,"a",1,null,"",0]]"#)
        );
        Ok(())
    }

    #[test]
    fn only_text_columns_expand() -> Result<()> {
        let table = Texts::parse(r#"[[1,"Same!"],[2,"一样！"]]"#)?;
        let mut rows = json!([[
            "word",
            "ipa",
            "释义",
            [1, 2, [1, "作者", 2]],
            2,
            "",
            [[1, 1, "另一种译文", "场景", false]]
        ]]);
        table.resolve(Layout::Field, &mut rows)?;
        assert_eq!(rows[0][3], json!(["Same!", "一样！", [1, "作者", 2]]));
        assert_eq!(
            rows[0][6][0],
            json!([1, "Same!", "另一种译文", "场景", false])
        );
        assert_eq!(rows[0][4], 2);
        let mut gta = json!({"examples":[[1,1,"作者",2,[2,2,"译者",1]]]});
        table.resolve(Layout::Gta, &mut gta)?;
        assert_eq!(
            gta["examples"][0],
            json!([1, "Same!", "作者", 2, [2, "一样！", "译者", 1]])
        );
        let mut dogs =
            json!({"entries":[["word","ipa","释义",1,2,[["1",1]]]],"records":{"1":[1,2,1]}});
        table.resolve(Layout::Dogs, &mut dogs)?;
        assert_eq!(dogs["records"]["1"], json!(["Same!", "一样！", 1]));
        for bad in [
            json!(0),
            json!(3),
            json!(-1),
            json!(4294967296u64),
            json!({}),
        ] {
            assert!(
                table
                    .resolve(Layout::Translations, &mut json!({"1":bad}))
                    .is_err()
            );
        }
        assert!(Texts::parse(r#"[[1,"a"],[1,"b"]]"#).is_err());
        Ok(())
    }
    #[test]
    fn preserves_format_and_reverses_edits() -> Result<()> {
        let name = "games/date-everything/data.js";
        let original = "const dateEverythingLocationBlockSize = 256;\nconst dateEverythingEntries = [\n  [\"字\", \"ipa\", \"释义\", \"a = b\", \"中文\", 1]\n];\n";
        let raw = payload(name, original)?;
        let data: Value = serde_json::from_str(raw.get())?;
        let mut compact = data.clone();
        Layout::Date.visit(&mut compact, |s| {
            *s = json!(if s == "中文" { 2 } else { 1 });
            Ok(())
        })?;
        let output = rewrite(original, raw, &data, &compact)?;
        assert_eq!(output, original.replace("\"a = b\", \"中文\"", "1, 2"));
        assert_eq!(
            rewrite(&output, payload(name, &output)?, &compact, &data)?,
            original
        );
        Ok(())
    }
}
