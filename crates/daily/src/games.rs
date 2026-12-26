//! 作品数据适配器。只解析静态赋值、场景参数和原始 JSON，规则均在这里实现。
use crate::{
    collect::{Batch, Term, ratings},
    example_texts::{Layout, Texts},
    spelling,
    store::*,
};
use anyhow::{Context, Result, bail, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use regex::Regex;
use serde_json::{Value, json};
use std::{collections::HashMap, sync::LazyLock};

pub fn id_text(v: &Value) -> String {
    v.as_str()
        .map(str::to_owned)
        .unwrap_or_else(|| v.to_string())
}

pub fn reviews(b: &mut Batch, id: &str) -> Result<()> {
    let file = if id == "gta" {
        "games/gta-vi/tools/frequency-review.json".into()
    } else {
        format!("games/{id}/reviewed.json")
    };
    if !b.s.root.join(&file).is_file() {
        return Ok(());
    }
    let data = b.s.json(&file)?;
    let lemmas = b.c.lemmas.entry(id.to_owned()).or_default();
    if id == "gta" {
        for (k, row) in obj(&data)? {
            if let Some(head) = row["lemma"].as_str() {
                lemmas.insert(k.clone(), head.to_owned());
            }
        }
    } else {
        for row in arr(&data)? {
            let k = spelling(string(&row["word"])?);
            if let Some(head) = row["lemma"].as_str() {
                lemmas.insert(k.clone(), head.to_owned());
            }
            if row["aliases"].is_array() {
                b.c.aliases.insert(k, row["aliases"].clone());
            }
        }
    }
    Ok(())
}

// region:Gta
pub fn gta(b: &mut Batch, texts: &Texts) -> Result<()> {
    b.c.project("gta", "GTA VI", true)?;
    b.c.project("missions", "GTA VI 场景", true)?;
    b.c.games["missions"] = json!("GTA VI · 场景");
    reviews(b, "gta")?;
    let load = |file: &str| b.s.load(&format!("{GTA}/{file}.js"));
    // 高频词的文件名只随命中的详情下发，普通词无需读取整张高频路由表。
    let mut files =
        b.s.folders
            .get(crate::occurrences::DIR)
            .context("缺少 GTA 定位清单")?
            .clone();
    if !b.s.verify {
        crate::occurrences::prepare(b.s, &mut files)?;
    }
    let (_, hot) = crate::occurrences::routes(&serde_json::to_value(files)?)?;
    let mut data = load("data")?;
    texts.resolve(Layout::Gta, &mut data)?;
    let ipa = load("pronunciations")?;
    let mut extras = load("extra-examples")?;
    crate::textpacks::gta_examples(b.s, &mut extras)?;
    let mut translations = load("example-translations")?;
    texts.resolve(Layout::Translations, &mut translations)?;
    let slang = load("slang")?;
    let usage = b.s.text(&format!("{GTA}/usage.js"))?;
    let names: Value = json5::from_str(
        usage
            .split_once("const gameNames = ")
            .context("名称")?
            .1
            .split_once(';')
            .context("名称表")?
            .0,
    )?;
    let pronoun = Regex::new(r"(?-u:\bi\b)")?;
    let rows = arr(&data["rows"])?;
    let scale = ratings(
        rows.iter()
            .map(|r| num(&r[8]))
            .collect::<Result<Vec<_>>>()?
            .into_iter(),
    );
    for row in rows {
        let k = string(&row[0])?;
        let display = pronoun.replace_all(k, "I");
        let word = data["labels"][k]
            .as_str()
            .or_else(|| names[k].as_str())
            .unwrap_or(&display);
        let count = num(&row[8])?;
        let note = &data["notes"][k];
        let extra = &extras[k];
        let mut examples = Vec::new();
        if !note.is_null() {
            examples.push(json!(["常用搭配", note[1], note[2]]));
            examples.push(json!(["本站例句", note[3], note[4]]));
        } else if let Some(ex) = extra.as_array() {
            if ex.len() == 2 {
                examples.push(json!(["本站例句", ex[0], ex[1]]));
            } else {
                ensure!(ex.len() >= 5, "例句定位损坏 {k}");
                examples.push(json!([
                    "游戏原文 · 游戏简中",
                    null,
                    null,
                    null,
                    [k, &ex[..5], extra[5]]
                ]));
                if !extra[6].is_null() {
                    examples.push(json!(["本站例句", extra[6][0], extra[6][1]]));
                }
            }
        } else {
            let raw = &data["examples"][num(&row[7])?];
            let revised = &translations[id_text(&raw[0])];
            let credit = if revised.is_null() {
                &raw[4]
            } else {
                &Value::Null
            };
            let zh = if revised.is_null() {
                &credit[1]
            } else {
                revised
            };
            examples.push(json!([
                "用法例句",
                raw[1],
                zh,
                [raw[0], raw[2], raw[3], credit[0], credit[2], credit[3]]
            ]));
        }
        let mut mask = 0;
        let mut sources = 0;
        for (i, n) in arr(&row[2])?.iter().enumerate() {
            let n = num(n)?;
            if n > 0 {
                mask |= 1 << i;
                sources += n;
            }
        }
        b.term(Term {
            id: "gta",
            word,
            ipa: string(&ipa[k])?,
            meaning: string(&row[1])?,
            count,
            scene: note[0].as_str().unwrap_or_default(),
            mask,
            primary: examples.len() - 1,
            examples,
            evidence: row[2].clone(),
            sources,
            registers: slang[k].as_array().cloned().unwrap_or_default(),
            locator: k,
            locations: hot[k].clone(),
            ..Default::default()
        })
        .with_context(|| format!("GTA {word}"))?;
        let mut detail = vec![json!(scale[&count]), json!(count)];
        if js_key(&spelling(word)) != k {
            detail.push(json!(k));
        }
        b.c.add(
            "gta",
            word,
            format!("games/gta-vi/index.html#entry={}", encode(k)),
            detail,
        );
    }
    Ok(())
}

fn scene_data(s: &Store, game: bool) -> Result<Value> {
    let (file, key) = if game {
        ("missions", "gameScenes")
    } else {
        ("lessons", "miamiScenes")
    };
    let raw = s.text(&format!("games/gta-vi/{file}.js"))?;
    let mut rows = raw
        .split_once(&format!("const {key} = "))
        .context("缺少场景")?
        .1
        .split_once("\n];")
        .context("场景未闭合")?
        .0
        .to_string()
        + "]";
    if game {
        rows = rows.replace(
            "source: errandsSource",
            &format!("source: {}", assignment(&raw, "const errandsSource = ")?),
        );
    }
    // 识别两种限定构造器，字符串中的括号保持原样。
    let lexical = Regex::new(r#""(?:[^"\\]|\\.)*"|\b(?:gameTerm|term)\(|\)"#)?;
    let literals = lexical.replace_all(&rows, |m: &regex::Captures<'_>| match &m[0] {
        "term(" | "gameTerm(" => "[".to_owned(),
        ")" => "]".to_owned(),
        v => v.to_owned(),
    });
    json5::from_str(&literals).with_context(|| format!("场景 {key}"))
}
pub fn scenes(b: &mut Batch) -> Result<()> {
    let lessons = scene_data(b.s, false)?;
    let game = scene_data(b.s, true)?;
    for scene in arr(&game)? {
        let slug = string(&scene["id"])?;
        for w in arr(&scene["terms"])? {
            let word = string(&w[0])?;
            let mut samples = vec![json!([
                "场景例句",
                string(&w[4])?.replace(['[', ']'], ""),
                w[5]
            ])];
            if w[7].is_string() && w[8].is_string() {
                samples.push(json!(["游戏画面原文", w[7], w[8]]));
            }
            let sample = samples.last_mut().unwrap().as_array_mut().unwrap();
            sample.resize(6, Value::Null);
            let phrases = if w[3].is_array() {
                w[3].clone()
            } else {
                json!([w[3]])
            };
            sample.push(json!([
                scene["zh"],
                w[9].as_str().unwrap_or_default(),
                scene["source"],
                format!(
                    "https://static.allthings.how/wp-content/uploads/2026/11/{}.webp",
                    string(&w[10])?
                ),
                phrases
            ]));
            b.term(Term {
                id: "missions",
                word,
                ipa: &string(&w[1])?.replace('/', ""),
                meaning: string(&w[2])?,
                examples: samples,
                scene: string(&scene["zh"])?,
                locator: slug,
                old: &word.replace(' ', "-"),
                ..Default::default()
            })?;
            b.c.add(
                "missions",
                word,
                format!("games/gta-vi/index.html#entry={}", encode(word)),
                vec![],
            );
        }
    }
    for scene in arr(&lessons)?.iter().chain(arr(&game)?) {
        let id = string(&scene["id"])?;
        b.passage(
            "GTA VI · 场景",
            string(&scene["intro"])?,
            string(&scene["translation"])?,
            &format!("games/gta-vi/index.html#scene/{id}"),
            &format!("gta:scene:{id}"),
        )?;
    }
    for scene in arr(&lessons)? {
        for w in arr(&scene["terms"])? {
            b.passage(
                "GTA VI · 场景例句",
                &string(&w[5])?.replace(['[', ']'], ""),
                string(&w[6])?,
                &format!("games/gta-vi/index.html#entry={}", encode(string(&w[1])?)),
                &format!("gta:term:{}:{}", string(&scene["id"])?, string(&w[0])?),
            )?;
        }
    }
    Ok(())
}
// endregion

// region:Fieldbook
pub fn book(s: &Store, id: &str) -> Result<Value> {
    let meta = s.load(&format!("games/{id}/book.js"))?;
    ensure!(meta["id"] == id, "作品目录不匹配 {id}");
    Ok(meta)
}
pub fn translate<'a>(
    row: &'a Value,
    notes: &'a Value,
    allow_id: bool,
) -> (&'a str, &'static str, &'a Value) {
    let id = id_text(&row[0]);
    let key = json!([id, row[1]]).to_string();
    let note = notes.get(&key).unwrap_or_else(|| {
        let legacy = &notes[&id];
        // 旧样本有时省略摘录符号。仅绑定编号的节译不能覆盖样本自带的中文。
        if !allow_id
            || (legacy[0] == "本站节译" && row[2].as_str().is_some_and(crate::sources::chinese))
        {
            &Value::Null
        } else {
            legacy
        }
    });
    let zh = row[2]
        .as_str()
        .filter(|s| s.chars().any(char::is_alphanumeric) && (row[4] == true || note.is_null()))
        .unwrap_or("");
    let label = if id.starts_with("planner:") {
        "官方配点器简中"
    } else if row[4] == true {
        "游戏简中"
    } else if row[4] == "machine" {
        "本站机译"
    } else if row[4] == "excerpt" {
        "本站节译"
    } else {
        "本站译文"
    };
    (zh, label, note)
}
fn registers(meaning: &str) -> Vec<Value> {
    static LEAD: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"^（([^）]*(?:俚语|口语|粗俗|委婉语)[^）]*)）([^。]+。?)").unwrap()
    });
    static ORAL: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"^[\p{L}'’-]+ 的口语(?:省音|弱读|拼写|写法)[。，]").unwrap());
    let mut senses = Vec::new();
    if let Some(m) = LEAD.captures(meaning) {
        senses.push(json!([&m[1], &m[2], "本站"]));
    } else if ORAL.is_match(meaning) {
        senses.push(json!(["口语写法", meaning, "本站"]));
    }
    if let Some(v) = meaning
        .split('。')
        .find(|v| v.contains("语气带反讽") || v.contains("也能反讽"))
    {
        senses.push(json!(["反讽", format!("{v}。"), "本站"]));
    }
    senses
}
// 旧机译样本去过首尾空白。按作品建立一次索引，只让唯一的完整译文替换机译。
// 返回校注绑定的原文，后续沿用原文凭证的逐字匹配，不放宽校对或版本校验。
#[derive(Default)]
struct MachineSources<'a>(HashMap<String, Option<(String, &'a Value)>>);

impl<'a> MachineSources<'a> {
    fn index(notes: &'a Value) -> Result<Self> {
        let mut index = Self::default();
        for (key, note) in notes.as_object().context("作品译注格式错误")? {
            if !key.starts_with('[') {
                continue;
            }
            let [id, en]: [String; 2] =
                serde_json::from_str(key).with_context(|| format!("作品译注定位错误 {key}"))?;
            let text = en.trim();
            if text.is_empty() || text.starts_with('…') || text.ends_with('…') {
                continue;
            }
            let candidate = (matches!(note[0].as_str(), Some("本站译文" | "本站校译"))
                && note[1].as_str().is_some_and(crate::sources::chinese))
            .then_some((en, note));
            index
                .0
                .entry(id)
                .and_modify(|v| *v = None)
                .or_insert(candidate);
        }
        Ok(index)
    }

    fn original(&self, sample: &Value) -> Option<(&str, &Value)> {
        if sample[4] != "machine" {
            return None;
        }
        let (en, note) = self.0.get(sample[0].as_str()?)?.as_ref()?;
        (en.trim() == sample[1].as_str()?.trim()).then_some((en, *note))
    }
}

fn sample_term<'a>(
    id: &'a str,
    row: &'a Value,
    notes: &Value,
    originals: &MachineSources<'_>,
    sources: usize,
) -> Result<Term<'a>> {
    let mut quotes = Vec::new();
    let mut evidence = Vec::new();
    let mut mask = 0;
    let samples = arr(&row[6])?;
    for (i, r) in samples.iter().enumerate() {
        let (mut zh, label, mut note) = translate(r, notes, true);
        let mut en = string(&r[1])?;
        if note.is_null()
            && let Some((full, translation)) = originals.original(r)
        {
            en = full;
            zh = "";
            note = translation;
        }
        let mut quote = if !zh.is_empty() {
            json!([format!("游戏原文 · {label}"), en, zh])
        } else {
            let label = string(&note[0])
                .with_context(|| format!("缺少样本译文 {id}/{} {}", r[0], row[0]))?;
            json!([format!("游戏原文 · {label}"), en, note[1]])
        };
        if !zh.is_empty() && !note[1].is_null() && note[1] != zh {
            quote
                .as_array_mut()
                .unwrap()
                .extend([Value::Null, Value::Null, note.clone()]);
        }
        quotes.push(quote);
        evidence.push(json!([
            r[0],
            r[3],
            if zh.is_empty() { &Value::Null } else { &r[4] },
            i
        ]));
        let rid = string(&r[0])?;
        mask |= if rid.starts_with("planner:") || rid.starts_with("actor/") {
            2
        } else {
            1
        };
    }
    let e = &row[3];
    let source = e[2] == "source";
    let pos = source
        .then(|| {
            samples
                .iter()
                .position(|r| r[1] == e[0] && r[2] == e[1])
                .or_else(|| {
                    quotes
                        .iter()
                        .position(|q| q[1] == e[0] && (q[2] == e[1] || q[5][1] == e[1]))
                })
        })
        .flatten();
    if pos.is_none() {
        let en = string(&e[0])?;
        let zh = string(&e[1])?;
        let label = if source {
            quotes
                .iter()
                .find(|q| {
                    q[1].as_str().is_some_and(|a| a.contains(en))
                        && q[2].as_str().is_some_and(|a| a.contains(zh))
                })
                .and_then(|q| q[0].as_str())
                .unwrap_or("游戏原句")
        } else if e[2].is_array() {
            "用法例句"
        } else {
            "本站例句"
        };
        quotes.insert(
            0,
            if e[2].is_array() {
                json!([label, en, zh, e[2]])
            } else {
                json!([label, en, zh])
            },
        );
        for (i, v) in evidence.iter_mut().enumerate() {
            v[3] = json!(i + 1);
        }
    }
    let meaning = string(&row[2])?;
    Ok(Term {
        id,
        word: string(&row[0])?,
        ipa: string(&row[1])?,
        meaning,
        count: num(&row[4])?,
        scene: row[5].as_str().unwrap_or_default(),
        mask: row[7].as_u64().map_or(mask, |m| m as usize),
        examples: quotes,
        evidence: Value::Array(evidence),
        primary: pos.unwrap_or(0),
        sources,
        registers: registers(meaning),
        ..Default::default()
    })
}
fn numeric(k: &str) -> Result<u32> {
    ensure!(k.len() == 10 && k.starts_with("0x"), "原文编号错误 {k}");
    Ok(u32::from_str_radix(&k[2..], 16)?)
}
fn packs(s: &Store, id: &str, meta: &Value, reviewed: Value) -> Result<()> {
    s.write(
        &format!("games/{id}/reviewed-lines.js"),
        &format!("const gameReviewedLines = {reviewed};\n"),
    )?;
    let Some(size) = meta["sourceIdPageSize"].as_u64() else {
        return Ok(());
    };
    ensure!(size > 0, "原文页长无效");
    let dir = format!("games/{id}/source-packs");
    let ids = s.load(&format!("games/{id}/source-ids.js"))?;
    let hex = meta["sourceIdEncoding"] == "uint32-hex";
    for (i, page) in arr(&ids)?.chunks(size as usize).enumerate() {
        let payload = if hex {
            let bytes = page
                .iter()
                .map(|v| Ok(numeric(string(v)?)?.to_be_bytes()))
                .collect::<Result<Vec<_>>>()?;
            json!(STANDARD.encode(bytes.as_flattened())).to_string()
        } else {
            serde_json::to_string(page)?
        };
        s.stage(
            &dir,
            &format!("ids-{i}"),
            &format!("document.currentScript.records = {payload};\n"),
        )?;
    }
    Ok(())
}
// endregion

pub fn breaks(s: &str) -> String {
    s.replace("[LF]", "\n").replace("[CR]", "\n")
}
pub fn english(s: &str) -> String {
    breaks(s)
        .replace("[OBJECTIVE_KEYWORD]", "")
        .replace("[CSS_END]", "")
}
fn dogs(row: &Value, records: &Value) -> Result<Term<'static>> {
    let mut t = Term {
        examples: vec![json!(["本站例句", row[3], row[4]])],
        ..Default::default()
    };
    let mut evidence = Vec::new();
    for pair in arr(&row[5])? {
        let k = string(&pair[0])?;
        let r = &records[k];
        t.mask |= match string(&r[3])? {
            "对白" => 1,
            "任务标题" => 2,
            "任务目标" | "任务说明" => 4,
            "人物档案" => 8,
            "文字收集品" => 16,
            v => bail!("未知类别 {v}"),
        };
        t.count += num(&pair[1])?;
        evidence.push(json!([k, r[2], null, t.examples.len()]));
        t.examples.push(json!([
            "语言表原文",
            english(string(&r[0])?),
            breaks(string(&r[1])?),
            null,
            null,
            null,
            [r[2], "本站补译", ["出处核对", r[4]]]
        ]));
    }
    t.sources = evidence.len();
    t.evidence = Value::Array(evidence);
    Ok(t)
}

pub fn date_entries(s: &Store) -> Result<(usize, Value)> {
    let raw = s.text("games/date-everything/data.js")?;
    let size = raw
        .split_once("const dateEverythingLocationBlockSize = ")
        .and_then(|(_, s)| s.split_once(';'))
        .context("原文块大小")?
        .0
        .parse()?;
    ensure!(size > 0, "原文块为空");
    Ok((size, assignment(&raw, "const dateEverythingEntries = ")?))
}

pub fn collect(b: &mut Batch, id: &str, texts: &Texts) -> Result<()> {
    b.c.aliases.clear();
    reviews(b, id)?;
    let dir = format!("games/{id}");
    let mut meta = Value::Null;
    let mut notes = Value::Null;
    let mut places = Value::Null;
    let mut size = 0;
    let mut counts = HashMap::new();
    let mut reviewed = json!({});
    let (title, entries) = match id {
        "date-everything" => {
            let (n, mut entries) = date_entries(b.s)?;
            texts.resolve(Layout::Date, &mut entries)?;
            size = n;
            ("Date Everything!", entries)
        }
        "watch-dogs-legion" => {
            let mut corpus = b.s.json("games/watch-dogs-legion/reviewed-corpus.json")?;
            texts.resolve(Layout::Dogs, &mut corpus)?;
            places = corpus["records"].take();
            ("看门狗：军团", corpus["entries"].take())
        }
        _ => {
            ensure!(
                b.s.profiles[id]["fieldbookNotes"] == true,
                "未登记作品适配器 {id}"
            );
            meta = book(b.s, id)?;
            notes = b.s.load(&format!("{dir}/translation-notes.js"))?;
            let evidence = format!("{dir}/evidence");
            use rayon::prelude::*;
            let store = b.s;
            let files = store.folders.get(&evidence).context("作品缺少来源清单")?;
            let groups = files
                .keys()
                .collect::<Vec<_>>()
                .into_par_iter()
                .map(|name| -> Result<_> {
                    let rows =
                        crate::shards::evidence(&store.root, &store.folders, &evidence, name)?;
                    Ok(rows
                        .into_iter()
                        .map(|(word, refs)| (word, refs.len()))
                        .collect::<Vec<_>>())
                })
                .collect::<Result<Vec<_>>>()?;
            counts.extend(groups.into_iter().flatten());
            let mut entries = b.s.load(&format!("{dir}/data.js"))?;
            texts.resolve(Layout::Field, &mut entries)?;
            (string(&meta["title"])?, entries)
        }
    };
    let originals = if notes.is_null() {
        MachineSources::default()
    } else {
        MachineSources::index(&notes)?
    };
    b.c.project(id, title, true)?;
    let mut freq = Vec::new();
    for row in arr(&entries)? {
        let t = match id {
            "date-everything" => Term {
                id,
                word: string(&row[0])?,
                ipa: string(&row[1])?,
                meaning: string(&row[2])?,
                count: num(&row[5])?,
                mask: num(&row[6])?,
                sources: num(&row[8])?,
                locations: json!(["games/date-everything/locations", row[7], size]),
                examples: vec![if row[9].is_null() {
                    json!(["本站例句", row[3], row[4]])
                } else {
                    json!(["用法例句", row[3], row[4], row[9]])
                }],
                ..Default::default()
            },
            "watch-dogs-legion" => Term {
                id,
                word: string(&row[0])?,
                ipa: string(&row[1])?,
                meaning: string(&row[2])?,
                ..dogs(row, &places)?
            },
            _ => {
                for r in arr(&row[6])? {
                    if r[2].as_str().is_some_and(|s| !s.is_empty())
                        && (r[4] == false || r[4] == "excerpt")
                    {
                        reviewed[string(&r[0])?] = r.clone();
                    }
                }
                sample_term(
                    id,
                    row,
                    &notes,
                    &originals,
                    *counts.get(string(&row[0])?).context("缺少词条来源")?,
                )?
            }
        };
        let word = t.word;
        let count = t.count;
        b.term(t).with_context(|| format!("词条 {id} {word}"))?;
        let mut attrs =
            b.c.aliases
                .get(&spelling(word))
                .and_then(Value::as_array)
                .cloned()
                .unwrap_or_default();
        if count > 0 {
            attrs.push(json!({"count":count}));
            freq.push(count)
        }
        b.c.add(
            id,
            word,
            format!("{dir}/index.html#entry={}", encode(word)),
            attrs,
        );
    }
    let scale = ratings(freq.into_iter());
    for row in b.c.rows.get_mut(id).context("空作品")? {
        if let Some(last) = row.last_mut().filter(|last| last["count"].is_number()) {
            last["rating"] = json!(scale[&num(&last["count"])?]);
        }
    }
    if !meta.is_null() {
        packs(b.s, id, &meta, reviewed)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn sample(notes: &Value, en: &str, kind: Value) -> Result<Term<'static>> {
        let row = json!([
            "air",
            "ɛr",
            "空气",
            [en, "旧译", "source"],
            1,
            "",
            [["a", en, "旧译", "场景", kind]]
        ]);
        let term = sample_term("the-sims", &row, notes, &MachineSources::index(notes)?, 1)?;
        Ok(Term {
            examples: term.examples,
            evidence: term.evidence,
            primary: term.primary,
            ..Default::default()
        })
    }

    #[test]
    fn machine_sample_recovers_full_original_and_translation() -> Result<()> {
        let mut notes = json!({});
        notes[json!(["a", "Fresh air. "]).to_string()] = json!(["本站译文", "清新的空气。"]);
        let term = sample(&notes, "Fresh air.", json!("machine"))?;
        assert_eq!(
            term.examples,
            vec![json!([
                "游戏原文 · 本站译文",
                "Fresh air. ",
                "清新的空气。"
            ])]
        );
        assert_eq!(term.primary, 0);
        assert_eq!(term.evidence, json!([["a", "场景", null, 0]]));
        for kind in [json!(false), json!(true), json!("excerpt")] {
            assert_eq!(sample(&notes, "Fresh air.", kind)?.examples[0][2], "旧译");
        }
        for text in ["Fresh  air.", "…air.", "Fresh air!", "fresh air."] {
            assert_eq!(
                sample(&notes, text, json!("machine"))?.examples[0][2],
                "旧译"
            );
        }
        Ok(())
    }

    #[test]
    fn machine_sample_requires_unique_full_note_and_prefers_exact_key() -> Result<()> {
        let mut notes = json!({});
        notes[json!(["b", "Fresh air. "]).to_string()] = json!(["本站译文", "其他记录"]);
        notes[json!(["a", "…air. "]).to_string()] = json!(["本站校译", "摘录"]);
        notes[json!(["a", "Fresh air. "]).to_string()] = json!(["本站节译", "节译"]);
        for text in ["Fresh air.", "…air."] {
            assert_eq!(
                sample(&notes, text, json!("machine"))?.examples[0][2],
                "旧译"
            );
        }
        notes[json!(["a", "Fresh air. "]).to_string()] = json!(["本站译文", "清新的空气"]);
        notes[json!(["a", " Fresh air."]).to_string()] = json!(["本站译文", "新鲜空气"]);
        assert_eq!(
            sample(&notes, "Fresh air.", json!("machine"))?.examples[0][2],
            "旧译"
        );
        assert_eq!(
            sample(&notes, " Fresh air.", json!("machine"))?.examples[0][2],
            "新鲜空气"
        );
        Ok(())
    }
}
