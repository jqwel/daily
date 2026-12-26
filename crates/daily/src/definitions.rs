//! 例句在索引和校对中保留原形。生成浏览器分片时再改用站内原文引用。
use crate::{
    compression,
    shards::{self, Versions},
    store::*,
    textpacks::DIR,
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rayon::prelude::*;
use serde::{Deserialize, de::IgnoredAny};
use serde_json::{Value, json};
use std::{
    borrow::Cow,
    collections::{HashMap, HashSet, hash_map::Entry},
    path::Path,
};

const PREFIX: &str = "document.currentScript.records = \"d1:";
pub const LIMIT: usize = 4 * 1024 * 1024;
const GTA_LABEL: &str = "游戏原文 · 游戏简中";

// region:Gta
// 引用仍保留原文 ID 用来检查版本。词头、作品和例句类型已由外层确定。
pub fn compact_gta(key: &str, owners: &[String], sample: &mut Value) -> Result<()> {
    if owners != ["gta"]
        || sample[0] != GTA_LABEL
        || sample[4][0] != key
        || arr(sample)?.len() != 5
        || !sample[1].is_null()
        || !sample[2].is_null()
        || !sample[3].is_null()
        || arr(&sample[4])?.len() != 3
    {
        return Ok(());
    }
    let pair = &sample[4][1];
    let offset = u32::try_from(num(&pair[1])?)?;
    let id = string(&pair[0])?;
    let mut data = vec![json!(offset), json!(id)];
    if !sample[4][2].is_null() {
        data.push(sample[4][2].clone());
    }
    *sample = Value::Array(data);
    Ok(())
}

fn restore_gta(key: &str, row: &mut Value) -> Result<()> {
    for item in row[1].as_array_mut().context("词条例句缺失")? {
        let sample = &item[1];
        if sample[0].is_number() {
            ensure!(
                arr(&item[0])? == ["gta"] && matches!(arr(sample)?.len(), 2 | 3),
                "游戏例句定位无效 {key}"
            );
            let offset = u32::try_from(num(&sample[0])?)?;
            item[1] = json!([
                GTA_LABEL,
                null,
                null,
                null,
                [key, [string(&sample[1])?, offset], sample[2]]
            ]);
        }
    }
    Ok(())
}
// endregion

// region:SourceBlocks
// 只解码引用可能使用的三列。校对按需读，构建按分片批量读，均先验证清单。
#[derive(Deserialize)]
struct Line(
    Box<str>,
    Box<str>,
    IgnoredAny,
    IgnoredAny,
    #[serde(default)] Option<[Box<str>; 2]>,
);
struct Block {
    hash: String,
    rows: HashMap<String, Line>,
}
fn name(id: &str, rid: &str) -> String {
    format!(
        "{id}-{}.js",
        shards::bucket(rid, crate::textpacks::RECORD_BUCKETS)
    )
}
fn version<'a>(files: &'a Versions, file: &str) -> Result<&'a str> {
    files
        .get(file)
        .and_then(Option::as_deref)
        .with_context(|| format!("缺少已核对原文 {file}"))
}
impl Block {
    fn read(root: &Path, files: &Versions, file: &str) -> Result<Self> {
        let hash = version(files, file)?.to_owned();
        let raw = shards::read_file(root, files, DIR, file)?;
        let bytes = crate::textpacks::decode_block(shards::payload(&raw)?)?;
        let rows = serde_json::from_slice(&bytes).with_context(|| format!("读取原文 {file}"))?;
        Ok(Self { hash, rows })
    }
    fn line(&self, rid: &str) -> Result<&Line> {
        self.rows
            .get(rid)
            .with_context(|| format!("原文缺少记录 {rid}"))
    }
}

#[derive(Default)]
pub struct Requests(HashMap<String, HashSet<String>>);
impl Requests {
    pub fn sample(&mut self, id: &str, rid: &str) {
        self.0
            .entry(name(id, rid))
            .or_default()
            .insert(rid.to_owned());
    }
    pub fn add(&mut self, id: &str, refs: &Value) -> Result<()> {
        for row in arr(refs)? {
            self.sample(id, string(&row[0])?);
        }
        Ok(())
    }
    pub fn load(self, root: &Path, files: &Versions) -> Result<Index> {
        let blocks = self
            .0
            .into_par_iter()
            .map(|(file, ids)| -> Result<_> {
                let mut block = Block::read(root, files, &file)?;
                if !ids.is_empty() {
                    block.rows.retain(|k, _| ids.contains(k));
                    ensure!(block.rows.len() == ids.len(), "原文缺失 {file}");
                    block.rows.shrink_to_fit();
                }
                Ok((file, block))
            })
            .collect::<Result<_>>()?;
        Ok(Index(blocks))
    }
    // 独立流式组装入口没有前置采集阶段，直接按在架作品读取。
    pub fn all(s: &Store) -> Result<Index> {
        let mut requests = Self::default();
        for (id, p) in obj(&s.profiles)? {
            if s.active(id) && p["fieldbookNotes"] == true {
                for i in 0..crate::textpacks::RECORD_BUCKETS {
                    requests.0.insert(format!("{id}-{i}.js"), HashSet::new());
                }
            }
        }
        requests.load(&s.root, s.folders.get(DIR).context("原文清单缺失")?)
    }
}
// endregion

// region:Fieldbook
fn translated(label: &Value, text: &Value) -> bool {
    label
        .as_str()
        .is_some_and(|s| s.contains('译') || s.contains("简中"))
        && text.as_str().is_some_and(crate::tokens::has_chinese_text)
}
pub fn sample_translated(sample: &Value) -> bool {
    translated(&sample[0], &sample[2]) || translated(&sample[5][0], &sample[5][1])
}
// 例句英文列改为 [本作证据下标, 正文分片摘要, 是否有译文]。
// 中文列 1、2 分别复用原译和校注，其余译文仍为原字符串。
// 原句自身也可能带省略号。全文完全一致时仍可引用，追加 true 保留原分页优先级。
pub struct Index(HashMap<String, Block>);
impl Index {
    pub fn compact(
        &self,
        evidence: &serde_json::Map<String, Value>,
        i: usize,
        owners: &[String],
        sample: &mut Value,
    ) -> Result<()> {
        let [id] = owners else { return Ok(()) };
        let Some(en) = sample[1].as_str() else {
            return Ok(());
        };
        if sample[0].is_number()
            || !sample[3].is_null()
            || !sample[4].is_null()
            || !sample[6].is_null()
        {
            return Ok(());
        }
        let Some((slot, row)) = evidence
            .get(id)
            .and_then(Value::as_array)
            .and_then(|refs| refs.iter().enumerate().find(|(_, r)| r[3] == i))
        else {
            return Ok(());
        };
        let rid = string(&row[0])?;
        let file = name(id, rid);
        let block = self
            .0
            .get(&file)
            .with_context(|| format!("缺少例句来源 {file}"))?;
        let line = block.line(rid)?;
        if en != &*line.0 {
            return Ok(());
        }
        let mut link = vec![
            json!(slot),
            json!(block.hash),
            json!(sample_translated(sample)),
        ];
        if clipped(en) {
            link.push(Value::Bool(true));
        }
        let zh = string(&sample[2])?;
        if zh == &*line.1 {
            sample[2] = json!(1);
        } else if line.4.as_ref().is_some_and(|note| zh == &*note[1]) {
            sample[2] = json!(2);
        }
        if let Some(note) = &line.4
            && sample[5].is_array()
            && sample[5][0] == *note[0]
            && sample[5][1] == *note[1]
            && arr(&sample[5])?.len() == 2
        {
            sample[5] = json!(1);
        }
        sample[1] = Value::Array(link);
        Ok(())
    }
}
pub fn clipped(en: &str) -> bool {
    en.starts_with('…') || en.ends_with('…')
}

// 预取和逐条例句还原必须采用同一条作品定位。
pub fn sample_source<'a>(
    item: &'a Value,
    evidence: &'a Value,
) -> Result<Option<(&'a str, &'a str)>> {
    let link = &item[1][1];
    if !link.is_array() {
        return Ok(None);
    }
    let id = string(&item[0][0])?;
    let rid = string(&evidence[id][num(&link[0])?][0])?;
    Ok(Some((id, rid)))
}

pub fn validate_link(
    files: &Versions,
    id: &str,
    refs: &Value,
    index: usize,
    link: &Value,
) -> Result<bool> {
    let row = &refs[num(&link[0])?];
    let rid = string(&row[0])?;
    ensure!(
        row[3] == index
            && (arr(link)?.len() == 3 || (arr(link)?.len() == 4 && link[3] == true))
            && version(files, &name(id, rid))? == string(&link[1])?,
        "例句与出处版本不一致 {id}#{rid}，请全量重建"
    );
    link[2].as_bool().context("例句译文标记无效")
}
fn expand_line(sample: &mut Value, line: &Line) -> Result<()> {
    sample[1] = json!(line.0);
    match sample[2].as_u64() {
        Some(1) => sample[2] = json!(line.1),
        Some(2) => sample[2] = json!(line.4.as_ref().context("原文缺少校注")?[1]),
        _ => {
            string(&sample[2])?;
        }
    }
    if sample[5] == 1 {
        sample[5] = json!(line.4.as_ref().context("例句缺少校注")?);
    }
    Ok(())
}

#[derive(Default)]
pub struct Cache(HashMap<String, Block>);
impl Cache {
    pub fn preload(s: &Store, requests: Requests) -> Result<Self> {
        if requests.0.is_empty() {
            return Ok(Self::default());
        }
        let files = s.folders.get(DIR).context("原文清单缺失")?;
        Ok(Self(requests.load(&s.root, files)?.0))
    }
    pub fn restore(&mut self, s: &Store, key: &str, row: &mut Value) -> Result<()> {
        restore_gta(key, row)?;
        let (head, tail) = row
            .as_array_mut()
            .context("缺少词条详情")?
            .split_at_mut_checked(3)
            .context("词条格式错误")?;
        let evidence = tail.first().context("词条缺少证据")?;
        for (i, item) in head[1]
            .as_array_mut()
            .context("例句缺失")?
            .iter_mut()
            .enumerate()
        {
            let Some((id, rid)) = sample_source(item, evidence)? else {
                continue;
            };
            let link = &item[1][1];
            let files = s.folders.get(DIR).context("原文清单缺失")?;
            let translated = validate_link(files, id, &evidence[id], i, link)?;
            let block = match self.0.entry(name(id, rid)) {
                Entry::Occupied(e) => e.into_mut(),
                Entry::Vacant(e) => {
                    let block = Block::read(&s.root, files, e.key())?;
                    e.insert(block)
                }
            };
            let line = block.line(rid)?;
            ensure!(
                clipped(&line.0) == (link[3] == true),
                "例句分页标记不一致 {key}"
            );
            expand_line(&mut item[1], line)?;
            ensure!(
                sample_translated(&item[1]) == translated,
                "译文状态不一致 {key}"
            );
        }
        Ok(())
    }
}
// endregion

pub fn write_packed(
    s: &Store,
    path: &str,
    data: &str,
    render: fn(&str) -> Result<String>,
) -> Result<()> {
    if s.incremental && s.root.join(path).try_exists()? {
        let old = s.text(path)?;
        if old.starts_with(PREFIX) && payload(&old)?.as_ref() == data {
            return Ok(());
        }
    }
    s.write(path, &render(data)?)
}

pub fn encode(payload: &str) -> Result<String> {
    ensure!(payload.len() <= LIMIT, "词条分片过大");
    let data = compression::encode(payload.as_bytes(), 5)?;
    Ok(format!("{PREFIX}{}\";\n", STANDARD.encode(data)))
}

// 浏览分页也使用 d1。首次迁移仍能读取旧版赋值，不把损坏的压缩数据当成空分片。
pub fn payload(text: &str) -> Result<Cow<'_, str>> {
    let Some(body) = text.strip_prefix(PREFIX) else {
        return Ok(Cow::Borrowed(shards::payload(text)?));
    };
    let data = body
        .trim_end()
        .strip_suffix("\";")
        .context("词条分片被截断")?;
    ensure!(data.len() <= LIMIT * 2, "压缩分片过大");
    let bytes = compression::decode(&STANDARD.decode(data)?, LIMIT)?;
    Ok(Cow::Owned(String::from_utf8(bytes)?))
}

pub fn expand(text: String, dir: &str) -> Result<String> {
    let (open, close) = if dir == CAT { ('[', ']') } else { ('{', '}') };
    let json = payload(&text)?;
    ensure!(
        json.starts_with(open) && json.ends_with(close),
        "词条分片内容无效"
    );
    match json {
        Cow::Borrowed(_) => Ok(text),
        Cow::Owned(_) => Ok(format!("document.currentScript.records = {json};\n")),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn stable_gta_record_including_offset_zero() {
        for note in [Value::Null, json!("校注")] {
            let raw = json!([GTA_LABEL, null, null, null, ["a", ["id", 0], note]]);
            let mut sample = raw.clone();
            compact_gta("b", &["gta".into()], &mut sample).unwrap();
            assert_eq!(sample, raw);
            compact_gta("a", &["gta".into()], &mut sample).unwrap();
            assert_eq!(sample[0], 0);
            let mut row = json!([[], [[["gta"], sample]]]);
            restore_gta("a", &mut row).unwrap();
            assert_eq!(row[1][0][1], raw);
        }
        assert!(restore_gta("a", &mut json!([[], [[["other"], [0, "id"]]]])).is_err());
    }

    #[test]
    fn reuse_only_exact_fields_from_the_same_record() {
        let file = name("book", "42");
        let hash = "a".repeat(24);
        let files = Versions::from([(file.clone(), Some(hash.clone()))]);
        let block = Block {
            hash,
            rows: serde_json::from_value(json!({
                "42":["Wait.", "等着。", "简中", "对白", ["注", "等一下。"]],
                "another":["Hi", "你好","简中","对白"]
            }))
            .unwrap(),
        };
        let index = Index(HashMap::from([(file.clone(), block)]));
        let evidence = json!({"book":[["42","对白",true,0]]});
        let refs = &evidence["book"];
        let owners = ["book".to_owned()];
        for raw in [
            json!(["游戏简中", "Wait.", "等着。"]),
            json!(["本站译文", "Wait.", "等一下。"]),
            json!([
                "游戏简中",
                "Wait.",
                "别急！",
                null,
                null,
                ["注", "等一下。"]
            ]),
            json!([
                "游戏简中",
                "Wait.",
                "等着。",
                null,
                null,
                ["本站说明", "另注"]
            ]),
        ] {
            let mut sample = raw.clone();
            index
                .compact(obj(&evidence).unwrap(), 0, &owners, &mut sample)
                .unwrap();
            assert!(validate_link(&files, "book", refs, 0, &sample[1]).unwrap());
            assert!(validate_link(&files, "other", refs, 0, &sample[1]).is_err());
            assert!(validate_link(&files, "book", refs, 1, &sample[1]).is_err());
            assert!(validate_link(&Versions::new(), "book", refs, 0, &sample[1]).is_err());
            assert_ne!(sample[2], "等着。");
            assert_ne!(sample[2], "等一下。");
            expand_line(&mut sample, index.0[&file].line("42").unwrap()).unwrap();
            assert_eq!(sample, raw);
        }
        for raw in [
            json!(["例句", "Wait!", "等着。"]),
            json!(["例句", "…Wait.", "等着。"]),
            json!(["例句", "Wait.", "等着。", [42, "author", 1]]),
        ] {
            let mut sample = raw.clone();
            index
                .compact(obj(&evidence).unwrap(), 0, &owners, &mut sample)
                .unwrap();
            assert_eq!(sample, raw);
        }
        assert!(
            expand_line(
                &mut json!(["例句", null, 2]),
                index.0[&file].line("another").unwrap()
            )
            .is_err()
        );
    }

    #[test]
    fn full_sentence_with_ellipsis_keeps_page_order() {
        let file = name("book", "0");
        let block = Block {
            hash: "a".repeat(24),
            rows: serde_json::from_value(json!({
                "0":["Wait…","等…","简中","对白"]
            }))
            .unwrap(),
        };
        let mut sample = json!(["游戏简中", "Wait…", "等…"]);
        let raw = sample.clone();
        let index = Index(HashMap::from([(file.clone(), block)]));
        let evidence = json!({"book":[["0","对白",true,0]]});
        index
            .compact(obj(&evidence).unwrap(), 0, &["book".into()], &mut sample)
            .unwrap();
        assert_eq!(sample[1][3], true);
        expand_line(&mut sample, index.0[&file].line("0").unwrap()).unwrap();
        assert_eq!(sample, raw);
    }

    #[test]
    fn definitions_preserve_json_and_reject_damage() {
        let data = r#"{"单词":["a\\b","</script>"]}"#;
        let text = encode(data).unwrap();
        let unpacked = expand(text.clone(), DEF).unwrap();
        assert_eq!(shards::payload(&unpacked).unwrap(), data);
        assert_eq!(expand(unpacked.clone(), DEF).unwrap(), unpacked);
        assert!(expand(text[..text.len() - 4].into(), DEF).is_err());
        assert!(expand(text.replace("d1:", "d2:"), DEF).is_err());
        assert!(expand(text, CAT).is_err());
        assert_eq!(
            shards::payload(&expand(encode("[]").unwrap(), CAT).unwrap()).unwrap(),
            "[]"
        );
    }
}
