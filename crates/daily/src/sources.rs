//! 在本地展开原文。每次只持有一款作品的记录，共用相同的定位与版本规则。
use crate::{
    collect::hex,
    games::{id_text, translate},
    import::{Shared, Source, version},
    shards::{self, bucket},
    spelling,
    store::*,
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    sync::LazyLock,
};

pub fn record(project: &str, r: &Source) -> Result<Value> {
    let (id, en, zh, label, place, note) = r;
    Ok(
        json!({"project":project,"id":id,"en":en,"zh":zh,"label":label,"place":place,"note":note,"version":hex(&version(project,r)?)}),
    )
}
// region:Snapshots
fn snapshot(s: &Store, file: &str, integrity: &str) -> Result<String> {
    let f = format!(".local-game-inputs/review-snapshots/{file}");
    let path = if s.root.join(&f).is_file() {
        f
    } else {
        format!("test-results/{file}")
    };
    let bytes = fs::read(crate::publish::under(&s.root, &path)?).with_context(|| path.clone())?;
    ensure!(
        integrity == format!("sha256-{}", STANDARD.encode(Sha256::digest(&bytes))),
        "语料摘要不匹配 {file}"
    );
    Ok(String::from_utf8(bytes)?)
}
fn subtitle(raw: &str) -> Result<String> {
    static K: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?s)^<kiroshi l="[^"]*" o=".*?" t="(.*?)" b="(.*?)" a="(.*?)"\s*/>$"#)
            .unwrap()
    });
    static M: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r#"(?s)^<mothertongue l="[^"]*" m="(.*?)" b="(.*?)" a="(.*?)"\s*/>$"#).unwrap()
    });
    static R: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"(?s)<Rich\b[^>]*>.*?</>").unwrap());
    if raw.starts_with("<kiroshi ") {
        let c = K.captures(raw).context("义眼字幕无法解析")?;
        return Ok(format!("{}{}{}", &c[2], &c[1], &c[3]));
    }
    if raw.starts_with("<mothertongue ") {
        let c = M.captures(raw).context("多语字幕无法解析")?;
        let text = format!(
            "{}{}{}",
            R.replace_all(&c[2], "…"),
            if c[1].is_empty() { "" } else { "…" },
            R.replace_all(&c[3], "…")
        );
        return Ok(if text.bytes().any(|b| b.is_ascii_alphabetic()) {
            text
        } else {
            String::new()
        });
    }
    Ok(raw.to_owned())
}

fn disco(s: &Store) -> Result<Value> {
    let raw = s.text("games/disco-elysium/mirror.js")?;
    let integrity = assignment(&raw, "const mirrorIntegrity = ")?;
    let mut lines = assignment(&raw, "const mirrorCorrections = ")?;
    let read = |name: &str, key: &str| -> Result<Value> {
        Ok(serde_json::from_str(&snapshot(
            s,
            name,
            string(&integrity[key])?,
        )?)?)
    };
    let actors = read("de-actors.json", "actors.json")?;
    let art = read("de-map.json", "articy_map.json")?;
    let zh = read("de-cn.json", "translations/zh.json")?;
    let names = read("de-names.json", "translations/actors_zh.json")?;
    for (k, actor) in obj(&actors)? {
        let id = format!("actor/{k}");
        if lines.get(&id).is_none() {
            lines[&id] = json!([id, actor["name"], names[k], "说话人及技能", true]);
        }
    }
    let en = read("de-en.json", "search_index.json")?;
    for r in arr(&en)? {
        let id = format!("{}/{}", id_text(&r[0]), id_text(&r[1]));
        if lines.get(&id).is_some() {
            continue;
        }
        let translation = &zh[id_text(&art[id.replace('/', ":")])];
        let actor = id_text(&r[2]);
        let speaker = lines[format!("actor/{actor}")][2]
            .as_str()
            .filter(|s| !s.is_empty())
            .or_else(|| actors[&actor]["name"].as_str())
            .unwrap_or_default();
        let row = json!([
            id,
            r[3],
            translation,
            format!("对白 · {speaker}"),
            translation.as_str().is_some_and(|v| !v.is_empty())
        ]);
        lines[&id] = row;
    }
    Ok(lines)
}
fn sims(s: &Store) -> Result<Value> {
    let raw = snapshot(
        s,
        "sims-strings.txt",
        "sha256-G/5SaaUk9J1wksvu3DnqzdlPQFdS09nnGjERihwwvBA=",
    )?;
    let keys = Regex::new(r"(?m)^0x[0-9A-F]{8}\t")?;
    let breaks = Regex::new(r"\\[nrt]")?;
    let tags = Regex::new("<[^>]*>")?;
    let mut result = json!({});
    let mut it = keys.find_iter(&raw).peekable();
    while let Some(m) = it.next() {
        let key = &m.as_str()[..10];
        let end = it.peek().map_or(raw.len(), |v| v.start());
        let text = tags
            .replace_all(&breaks.replace_all(raw[m.end()..end].trim(), " "), "")
            .into_owned();
        result[key] = Value::String(text);
    }
    Ok(result)
}
// 展示用摘录保留在原词条。只有来源编号一致且能逐字定位摘录时才改用完整原文。
fn excerpt(row: &Value) -> Option<&str> {
    let text = row[1].as_str()?.trim();
    (text.starts_with('…') || text.ends_with('…')).then_some(text)
}
fn full_record<'a>(reviewed: &'a Value, raw: &'a Value) -> &'a Value {
    if let Some(short) = excerpt(reviewed)
        && let Some(full) = raw[1].as_str()
        && reviewed[0] == raw[0]
        && short != full.trim()
    {
        let core = short.trim_matches('…').trim();
        if !core.is_empty() && full.len() > core.len() && full.contains(core) {
            return raw;
        }
    }
    reviewed
}
// 旧版 Ink 分片内嵌了当时的译注。后续校译绑定原句、游戏简中和旧注，
// 避免为修改一句话而重写所有引用该句的词形分片。
fn ink_note<'a>(entry: &'a Value, row: &Value) -> Result<Option<&'a str>> {
    if entry.is_object() {
        ensure!(
            entry["en"] == row[1] && entry["zh"] == row[2] && entry.get("old") == Some(&row[4]),
            "校译对应的原文、游戏简中或原注已变化"
        );
        let note = string(&entry["note"])?;
        ensure!(chinese(note), "校译缺少中文");
        return Ok(Some(note));
    }
    ensure!(*entry == row[4], "原文或译注不一致");
    if entry.is_null() {
        Ok(None)
    } else {
        Ok(Some(string(entry)?))
    }
}

fn field_row(id: &str, reviewed: Option<&Value>, raw: &Value, notes: &Value) -> Result<Source> {
    let row = reviewed.map_or(raw, |short| full_record(short, raw));
    ensure!(row[0] == id, "原文定位不一致 {id}");
    // 同一编号同时存在摘录和全文时，旧的仅按编号保存的校注不能证明全文已译。
    let allow_id = reviewed.is_none_or(|short| short[1] == row[1]) && notes[id][0] != "本站节译";
    let (zh, label, note) = translate(row, notes, allow_id);
    Ok((
        id.into(),
        string(&row[1])?.to_owned(),
        zh.into(),
        label.into(),
        string(&row[3])?.to_owned(),
        serde_json::from_value(note.clone())?,
    ))
}

// endregion

// region:Reader
// 跨词沿用同一不可变记录，让导入和验收都能复用已核对的正文版本。
struct GtaLine {
    channel: usize,
    source: Shared,
}
impl GtaLine {
    fn parse(r: &Value, pair: &Value, channels: &Value) -> Result<Self> {
        let channel = num(&r[2])?;
        let source = Shared::new((
            string(&r[0])?.into(),
            string(&pair[1])?.into(),
            string(&pair[2])?.into(),
            "游戏简中".into(),
            string(&channels[channel])?.into(),
            r[5].as_str()
                .filter(|v| !v.is_empty())
                .map(|v| ["本站中文说明".into(), v.into()]),
        ));
        Ok(Self { channel, source })
    }
    fn source(&self, channel: usize, offset: u32) -> Result<Shared> {
        ensure!(channel == self.channel, "GTA 分类不匹配 {offset}");
        Ok(self.source.clone())
    }
}
#[derive(Default)]
pub struct Reader {
    ids: Vec<String>,
    notes: Value,
    reviewed: Value,
    raw: Value,
    supplement: Value,
    records: HashMap<String, Shared>,
    positions: HashMap<usize, HashMap<String, Vec<i32>>>,
    gta: HashMap<u32, GtaLine>,
    wanted: Option<HashSet<u32>>,
    offsets: HashMap<String, HashMap<String, Vec<String>>>,
    locations: Option<crate::locations::Locations>,
}
impl Reader {
    pub fn open(s: &Store, project: &str) -> Result<Self> {
        let mut reader = Self::default();
        let base = format!("games/{project}");
        if s.profiles[project]["fieldbookNotes"] == true {
            reader.ids =
                serde_json::from_str(shards::payload(&s.text(&format!("{base}/source-ids.js"))?)?)?;
            reader.notes = s.load(&format!("{base}/translation-notes.js"))?;
            reader.reviewed = s.load(&format!("{base}/reviewed-lines.js"))?;
        } else if s.profiles[project]["localSource"] == "ink" {
            reader.notes = s.json(&format!("{base}/translation-notes.json"))?;
            reader.raw = s.load(&format!("{base}/local-source/index.js"))?;
            reader.locations = Some(crate::locations::Locations::open(s)?);
        }
        Ok(reader)
    }
    fn field(&mut self, s: &Store, project: &str, key: &str) -> Result<Vec<Shared>> {
        let part = bucket(key, 256);
        if let std::collections::hash_map::Entry::Vacant(e) = self.positions.entry(part) {
            e.insert(serde_json::from_str(shards::payload(
                &s.text(&format!("games/{project}/evidence/{part}.js"))?,
            )?)?);
        }
        let offsets = self.positions[&part]
            .get(key)
            .context("无作品定位")?
            .clone();
        let mut result = Vec::with_capacity(offsets.len());
        let mut pos = 0usize;
        for delta in offsets {
            pos = pos
                .checked_add_signed(delta as isize)
                .context("出处位置越界")?;
            let id = self.ids.get(pos).context("出处编号越界")?;
            if let Some(r) = self.records.get(id) {
                result.push(r.clone());
                continue;
            }
            let id = id.clone();
            result.push(self.field_record(s, project, &id)?);
        }
        Ok(result)
    }
    pub(crate) fn field_record(&mut self, s: &Store, project: &str, id: &str) -> Result<Shared> {
        if let Some(r) = self.records.get(id) {
            return Ok(r.clone());
        }
        let reviewed = self.reviewed.get(id);
        let needs_raw = reviewed.is_none_or(|r| excerpt(r).is_some());
        if self.raw.is_null() && needs_raw {
            self.raw = match project {
                "the-sims" => sims(s)?,
                "disco-elysium" => disco(s)?,
                "cyberpunk-2077" => {
                    self.supplement = s.load(&format!("games/{project}/supplement.js"))?;
                    serde_json::from_str(&snapshot(
                        s,
                        "cp-subtitles.json",
                        "sha256-WWWNkI/WZTAlfa6xxgCSqrj9WWZDmxDayNHlmKm3jwI=",
                    )?)?
                }
                _ => bail!("缺少作品适配器 {project}"),
            };
        }
        let raw;
        let row = if !needs_raw {
            &self.reviewed[id]
        } else if id.starts_with("planner:") {
            &self.supplement[id]
        } else if project == "cyberpunk-2077" {
            let (k, v) = id.split_once(':').context("字幕定位错误")?;
            let entry = &self.raw[k];
            let en = subtitle(string(&entry[v]["text"])?.trim())?;
            raw = json!([
                id,
                en,
                "",
                entry["_path"].as_str().unwrap_or_default(),
                false
            ]);
            &raw
        } else if project == "the-sims" {
            raw = json!([id, self.raw[id], "", "The Sims 4 · 1.128.90", false]);
            &raw
        } else {
            &self.raw[id]
        };
        let r =
            Shared::new(field_row(id, reviewed, row, &self.notes).with_context(|| id.to_owned())?);
        self.records.insert(id.to_owned(), r.clone());
        Ok(r)
    }
    fn ink(&mut self, s: &Store, id: &str, key: &str, meta: &Value) -> Result<Vec<Source>> {
        let base = format!("games/{id}");
        let idx = &self.raw[spelling(key)];
        let start = num(&meta[2][1])?;
        let size = num(&meta[2][2])?;
        ensure!(size > 0 && idx[0] == start, "原文起点不一致");
        let load = |val: &Value| -> Result<Value> {
            let stem = id_text(val);
            ensure!(
                stem.bytes().all(|b| b.is_ascii_digit()) || crate::publish::valid_hash(&stem),
                "无效原文分片"
            );
            s.load(&format!("{base}/local-source/{stem}.js"))
        };
        let pack = load(if idx[2].is_null() { &idx[0] } else { &idx[2] })?;
        let chunks = if pack.is_array() {
            vec![pack]
        } else {
            arr(&pack["shards"])?
                .iter()
                .map(load)
                .collect::<Result<Vec<_>>>()?
        };
        let mut out = Vec::new();
        for chunk in chunks {
            for r in arr(&chunk)? {
                let i = start.checked_add(out.len()).context("原文序号越界")?;
                let (rid, scene) = self
                    .locations
                    .as_ref()
                    .context("缺少原文定位")?
                    .get(i, size)?;
                ensure!(
                    scene.split(" · ").next() == r[3].as_str(),
                    "原文场景不一致 {rid}"
                );
                let note = ink_note(&self.notes[rid], r).with_context(|| rid.to_owned())?;
                out.push((
                    rid.into(),
                    string(&r[1])?.into(),
                    string(&r[2])?.into(),
                    "游戏简中".into(),
                    scene.into(),
                    note.map(|n| ["本站校译".into(), n.into()]),
                ));
            }
        }
        ensure!(idx[1] == out.len(), "原文分片不完整");
        Ok(out)
    }
    fn load_offsets(&mut self, s: &Store, key: &str) -> Result<String> {
        let part = crate::occurrences::file(s, key);
        if let std::collections::hash_map::Entry::Vacant(e) = self.offsets.entry(part.clone()) {
            e.insert(serde_json::from_str(shards::payload(
                &s.text(&format!("{GTA}/occurrences/{part}"))?,
            )?)?);
        }
        Ok(part)
    }
    // 先合并一批请求的偏移，同一块只解析一次，只保留命中的记录。
    pub fn select<'a>(&mut self, s: &Store, keys: impl Iterator<Item = &'a str>) -> Result<()> {
        let mut wanted = HashSet::new();
        for key in keys {
            let part = self.load_offsets(s, key)?;
            for encoded in self.offsets[&part].get(key).context("缺少出处偏移")? {
                wanted.extend(crate::pages::offsets(encoded)?);
            }
        }
        self.gta.reserve(wanted.len());
        self.wanted = Some(wanted);
        Ok(())
    }
    fn gta(&mut self, s: &Store, key: &str, counts: &Value) -> Result<Vec<Shared>> {
        let part = self.load_offsets(s, key)?;
        let mut result = Vec::new();
        for (channel, encoded) in self.offsets[&part]
            .get(key)
            .context("无 GTA 定位")?
            .iter()
            .enumerate()
        {
            let positions = crate::pages::offsets(encoded)?;
            ensure!(counts[channel] == positions.len(), "分类数量错误 {key}");
            for offset in positions {
                if !self.gta.contains_key(&offset) {
                    let part = offset / 65536;
                    let index = s.load(&format!("{GTA}/source-index/chunks/{part}.js"))?;
                    let local = s.load(&format!("{GTA}/local-source/chunks/{part}.js"))?;
                    for (k, r) in obj(&index)? {
                        let position = k.parse()?;
                        if self
                            .wanted
                            .as_ref()
                            .is_some_and(|keys| !keys.contains(&position))
                        {
                            continue;
                        }
                        let pair = &local[k];
                        if r[0] != pair[0] {
                            continue;
                        }
                        self.gta.insert(
                            position,
                            GtaLine::parse(r, pair, &s.profiles["gta"]["channels"])?,
                        );
                    }
                }
                let record = self
                    .gta
                    .get(&offset)
                    .with_context(|| format!("缺少本地 GTA 原文 {offset}"))?;
                result.push(record.source(channel, offset)?);
            }
        }
        Ok(result)
    }
    pub fn resolve(
        &mut self,
        s: &Store,
        game: &Value,
        m: &Value,
        definition: &Value,
    ) -> Result<Vec<Shared>> {
        let id = string(&m[0])?;
        let key = m[5].as_str().unwrap_or(string(&game[0])?);
        let refs = &definition[3][id];
        let meta = &definition[4][id];
        let rows = if id == "gta" {
            self.gta(s, key, refs)?
        } else if s.profiles[id]["fieldbookNotes"] == true {
            self.field(s, id, key)?
        } else if s.profiles[id]["localSource"] == "ink" {
            self.ink(s, id, key, meta)?
                .into_iter()
                .map(Shared::new)
                .collect()
        } else {
            let mut out = Vec::new();
            for r in arr(refs)? {
                let rid = string(&r[0])?;
                let sample = &definition[1][num(&r[3])?];
                ensure!(arr(&sample[0])?.contains(&m[0]), "出处定位不匹配 {rid}");
                let v = &sample[1];
                out.push(Shared::new((
                    rid.into(),
                    string(&v[1])?.into(),
                    string(&v[2])?.into(),
                    v[6][1].as_str().unwrap_or(string(&v[0])?).into(),
                    string(&r[1])?.into(),
                    serde_json::from_value(v[5].clone())?,
                )));
            }
            out
        };
        ensure!(
            !rows.is_empty() && meta[1] == rows.len(),
            "原文数量不一致 {id}/{key}"
        );
        Ok(rows)
    }
}
// endregion
pub fn distinct(project: &str, rows: &[Shared]) -> Result<Vec<Value>> {
    let mut seen = HashSet::new();
    rows.iter()
        .filter(|r| seen.insert(&r.0))
        .map(|r| record(project, r))
        .collect()
}
pub fn chinese(s: &str) -> bool {
    static HAN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Han}").unwrap());
    HAN.is_match(s)
}

// 摘录可供页面展示，但同一编号的完整原文必须另有全文译文或专门的中文说明。
pub fn full_translation(label: &str, zh: &str, note: Option<(&str, &str)>) -> bool {
    let (label, text) = note
        .filter(|(kind, _)| kind.contains('译') || *kind == "本站中文说明")
        .unwrap_or((label, zh));
    !label.contains("节译") && chinese(text)
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn ink_revisions_require_matching_original_and_embedded_note() -> Result<()> {
        let row = json!([42, "Voice. ", "原译", "对白", null]);
        assert_eq!(ink_note(&Value::Null, &row)?, None);
        let mut entry = json!({"en":"Voice. ","zh":"原译","old":null,"note":"校译"});
        assert_eq!(ink_note(&entry, &row)?, Some("校译"));
        for field in ["en", "zh", "old", "note"] {
            let mut stale = entry.clone();
            stale[field] = json!("changed");
            assert!(ink_note(&stale, &row).is_err());
            stale.as_object_mut().unwrap().remove(field);
            assert!(ink_note(&stale, &row).is_err());
        }
        let mut embedded = row;
        embedded[4] = json!("旧注");
        assert!(ink_note(&Value::Null, &embedded).is_err());
        assert_eq!(ink_note(&embedded[4], &embedded)?, Some("旧注"));
        assert!(ink_note(&entry, &embedded).is_err());
        entry["old"] = json!("旧注");
        assert_eq!(ink_note(&entry, &embedded)?, Some("校译"));
        Ok(())
    }
    #[test]
    fn gta_reuses_text_but_checks_every_channel() -> Result<()> {
        let line = GtaLine::parse(
            &json!(["id", 10, 0, 11, 2, "说明"]),
            &json!(["id", "example", "原译"]),
            &json!(["对白"]),
        )?;
        let a = line.source(0, 1)?;
        let b = line.source(0, 1)?;
        assert!(Shared::ptr_eq(&a, &b));
        assert_eq!(a.4, "对白");
        assert_eq!(a.5.as_ref().unwrap()[1], "说明");
        assert!(line.source(1, 1).is_err());
        Ok(())
    }
    #[test]
    fn excerpts_are_not_full_translations() {
        assert!(!full_translation("本站节译", "部分", None));
        assert!(!full_translation(
            "本站译文",
            "",
            Some(("本站节译", "部分"))
        ));
        assert!(full_translation(
            "本站节译",
            "部分",
            Some(("本站校译", "全文"))
        ));
        assert!(full_translation(
            "游戏简中",
            "Name",
            Some(("本站中文说明", "人名"))
        ));
        assert!(!full_translation("游戏简中", "Name", None));
    }
    #[test]
    fn excerpt_cannot_hide_other_words_or_lend_its_translation() -> Result<()> {
        let short = json!(["a", "…the school…", "……学校……", "场景", false]);
        let full = json!(["a", "At the school, academics matter.", "", "场景", false]);
        let row = full_record(&short, &full);
        assert_eq!(row, &full);
        let mut notes = json!({"a":["本站节译","学校"]});
        assert!(field_row("a", None, &full, &notes)?.5.is_none());
        let empty = json!(["a", "…the school…", "", "场景", false]);
        assert!(field_row("a", None, &empty, &notes)?.5.is_none());
        assert_eq!(translate(&empty, &notes, true).2[1], "学校");
        assert_eq!(translate(&full, &notes, true).2[0], "本站节译");
        assert_eq!(field_row("a", None, &short, &notes)?.2, "……学校……");
        notes["a"] = json!(["本站译文", "学校"]);
        assert!(field_row("a", None, &short, &notes)?.5.is_some());
        assert!(field_row("a", Some(&short), &full, &notes)?.5.is_none());
        notes[json!(["a", short[1]]).to_string()] = json!(["本站译文", "学校"]);
        let rec = field_row("a", Some(&short), row, &notes)?;
        assert!(rec.2.is_empty() && rec.5.is_none());
        notes[json!(["a", full[1]]).to_string()] = json!(["本站译文", "在这所学校，学业很重要。"]);
        assert_eq!(
            field_row("a", Some(&short), row, &notes)?.5.unwrap()[1],
            "在这所学校，学业很重要。"
        );
        assert_eq!(full_record(&short, &json!(["b", full[1]])), &short);
        assert_eq!(full_record(&short, &json!(["a", "At the park."])), &short);
        let complete = json!(["a", "Wait…", "等一下……"]);
        assert_eq!(full_record(&complete, &json!(["a", "Wait…"])), &complete);
        Ok(())
    }
}
