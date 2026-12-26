//! 从静态专题数据发现词条和双语例句，保留首次出现顺序。
use crate::{collect::Batch, games, spelling, store::*};
use anyhow::{Context, Result, ensure};
use regex::Regex;
use serde_json::{Value, json};
use std::{
    collections::{HashMap, HashSet},
    fs,
};

// region:StaticData
fn literal(raw: &str, name: &str) -> Result<Value> {
    let marker = format!("const {name} = ");
    let source = raw.split_once(&marker).context("缺少数据声明")?.1;
    let body = source
        .lines()
        .take_while(|l| !l.trim_end().ends_with(';'))
        .count();
    let lines = source.lines().take(body + 1).collect::<Vec<_>>().join("\n");
    json5::from_str(lines.trim_end().trim_end_matches(';')).with_context(|| name.to_owned())
}

fn atlas(b: &mut Batch) -> Result<()> {
    let s = b.s;
    let load = |name: &str| s.text(&format!("meridian-atlas/{name}.js"));
    let edition = assignment(&load("installed-data")?, "window.EDITION = ")?;
    let places = assignment(&load("places")?, "window.PLACES = ")?;
    let supplements = literal(&load("lookup-supplements")?, "LOOKUP_SUPPLEMENTS")?;
    let media = literal(&load("supplement-media")?, "SUPPLEMENT_MEDIA")?;
    let known = literal(&load("word-examples")?, "atlasCoreUsage")?;
    let mut geo = HashMap::new();
    let mut owners = HashMap::new();
    let mut names = HashMap::new();
    for p in arr(&places)? {
        let id = string(&p["id"])?;
        geo.insert(id, p);
        names.insert(id, string(&p["name"])?);
    }
    for p in arr(&edition["places"])? {
        let id = string(&p["id"])?;
        owners.insert(games::id_text(&p["gameId"]), id);
        names.insert(id, string(&p["name"])?);
    }
    let mut seen = HashSet::new();
    let mut add = |en: &str, zh: &str, ipa: &str, id: &str, kind: &str| -> Result<()> {
        if en.is_empty() || zh.is_empty() || id.is_empty() || !seen.insert(js_key(&spelling(en))) {
            return Ok(());
        }
        let url = format!("meridian-atlas/index.html#term/{id}/{}", encode(en));
        b.definition(en, ipa, zh);
        b.c.add("atlas", en, url.clone(), vec![json!(zh)]);
        let (example, translation) = if let Some(pair) = known.get(en) {
            (string(&pair[0])?.to_owned(), string(&pair[1])?.to_owned())
        } else {
            match kind {
                "place" => (
                    format!("We marked {en} on the map."),
                    format!("我们在地图上标出了{zh}。"),
                ),
                "capital" => (
                    format!("The timetable lists {en} as our next stop."),
                    format!("时刻表显示下一站是{zh}。"),
                ),
                "sight" => (
                    format!("One of our postcards shows {en}."),
                    format!("我们的一张明信片上印着{zh}。"),
                ),
                "souvenir" => (
                    format!("The label on the souvenir reads “{en}”."),
                    format!("纪念品的标签上写着「{zh}」。"),
                ),
                _ => {
                    let name = names.get(id).copied().unwrap_or("undefined");
                    let place = edition["names"][id]["zh"].as_str().unwrap_or(name);
                    (
                        format!("The guide to {name} includes a section on “{en}”."),
                        format!("这本{place}指南专门用一节介绍「{zh}」。"),
                    )
                }
            }
        };
        b.passage(
            "世界地图",
            &example,
            &translation,
            &url,
            &format!("atlas:{id}:{}", spelling(en)),
        )
    };
    let vocab = &edition["vocabulary"];
    for p in arr(&edition["places"])?.iter().chain(arr(&places)?) {
        let id = string(&p["id"])?;
        let reference = &edition["names"][id];
        let g = geo.get(id).copied().unwrap_or(&Value::Null);
        add(
            string(&p["name"])?,
            txt(&reference["zh"]),
            p["gameIpa"].as_str().unwrap_or(txt(&g["ipa"])),
            id,
            "place",
        )?;
        if let Some(capital) = p["capital"].as_str() {
            let zh = p["capitalReading"][1]
                .as_str()
                .unwrap_or(txt(&reference["capitalZh"]))
                .split(['·', '／'])
                .map(str::trim)
                .collect::<Vec<_>>();
            let mut ipa = p["capitalReading"][0]
                .as_str()
                .unwrap_or(txt(&g["capitalIpa"]))
                .split(" · ");
            for (i, c) in capital.split(" · ").enumerate() {
                add(
                    c,
                    zh.get(i).copied().unwrap_or(zh[0]),
                    ipa.next().unwrap_or_default(),
                    id,
                    "capital",
                )?;
            }
        }
        if let Some(clues) = p["clues"].as_array() {
            for clue in clues {
                let w = &vocab["glossary"][string(clue)?];
                add(txt(&w["en"]), txt(&w["zh"]), txt(&w["ipa"]), id, "clue")?;
            }
        }
    }
    for p in arr(&edition["pins"])? {
        let info = &edition["landmarks"][string(&p["key"])?];
        add(
            txt(&p["target"]),
            txt(&info["zh"]),
            txt(&info["ipa"]),
            txt(&p["placeId"]),
            "sight",
        )?;
    }
    for w in obj(&vocab["core"])?.values() {
        add(txt(&w["en"]), txt(&w["zh"]), txt(&w["ipa"]), "core", "core")?;
    }
    add("region", "地区", "/ˈridʒən/", "core", "core")?;
    for v in arr(&edition["souvenirs"])? {
        if let Some(id) = owners.get(&games::id_text(&v["placeId"])) {
            add(
                txt(&v["english"]),
                txt(&v["chinese"]),
                txt(&v["ipa"]),
                id,
                "souvenir",
            )?;
        }
    }
    for (id, groups) in obj(&supplements)? {
        for (group, entries) in obj(groups)? {
            for v in arr(entries)? {
                add(
                    string(&v[0])?,
                    string(&v[1])?,
                    txt(&media[txt(&v[2])]["ipa"]),
                    id,
                    if group == "cities" { "place" } else { "sight" },
                )?;
            }
        }
    }
    Ok(())
}
fn txt(v: &Value) -> &str {
    v.as_str().unwrap_or_default()
}

fn elements(b: &mut Batch) -> Result<()> {
    let raw = b.s.text("elements/data.js")?;
    let others = literal(&raw, "elementSpellings")?;
    let title = "元素周期表";
    b.c.project("elements", title, false)?;
    for (name, f) in [("chemicalElements", false), ("fictionalMaterials", true)] {
        for v in arr(&literal(&raw, name)?)? {
            let i = if f { 0 } else { 2 };
            let j = if f { 5 } else { 9 };
            let word = string(&v[i])?;
            let zh = string(&v[i + 1])?;
            let ipa = string(&v[i + 2])?;
            let id = if f {
                string(&v[7])?.to_owned()
            } else {
                format!("element-{}", v[0])
            };
            let url = format!("elements/index.html#entry={}", encode(word));
            b.definition(word, ipa, zh);
            b.passage(
                title,
                string(&v[j])?,
                string(&v[j + 1])?,
                &url,
                &format!("elements:{id}"),
            )?;
            let mut attrs = if f {
                vec![json!(zh)]
            } else {
                vec![v[1].clone(), json!(zh)]
            };
            if !f && let Some(alt) = others[string(&v[1])?][0].as_str() {
                attrs.push(json!(alt));
            }
            attrs.push(json!({"reviewId":id,"ipa":ipa}));
            b.c.add("elements", word, url, attrs);
        }
    }
    Ok(())
}

// endregion
pub fn visit(
    root: &std::path::Path,
    dir: &str,
    callback: &mut impl FnMut(&str) -> Result<()>,
) -> Result<()> {
    let mut items = fs::read_dir(root.join(dir))?.collect::<std::io::Result<Vec<_>>>()?;
    items.sort_by_key(|i| i.file_name());
    for item in items {
        let name = item.file_name().to_string_lossy().into_owned();
        if name.starts_with('.')
            || matches!(
                name.as_str(),
                "hashed"
                    | "target"
                    | "assets"
                    | "node_modules"
                    | "local-source"
                    | "test-results"
                    | "playwright-report"
                    | "todo"
            )
        {
            continue;
        }
        let path = if dir.is_empty() {
            name
        } else {
            format!("{dir}/{name}")
        };
        let kind = item.file_type()?;
        if kind.is_dir() {
            visit(root, &path, callback)?;
        } else if kind.is_file() {
            callback(&path)?;
        }
    }
    Ok(())
}
pub fn collect(b: &mut Batch) -> Result<()> {
    let texts = crate::example_texts::Texts::open(b.s)?;
    if b.s.active("gta") {
        games::gta(b, &texts)?;
        games::scenes(b)?;
    }
    atlas(b).context("地图")?;
    let title = Regex::new(r#"data-word-project="([^"]+)""#)?;
    let paragraphs = Regex::new(r#"(?s)<p\b([^>]*\blang="en"[^>]*)>(.*?)</p>\s*<p>(.*?)</p>"#)?;
    let strip = Regex::new("<[^>]*>")?;
    let review = Regex::new(r#"\bdata-review-id="([^"]+)""#)?;
    let words = Regex::new(r#"data-word="([^"]+)"[^>]*data-meaning="([^"]+)""#)?;
    let s = b.s;
    visit(&s.root, "", &mut |path| {
        if path == "elements/data.js" {
            elements(b)?
        }
        if let Some(id) = path
            .strip_prefix("games/")
            .and_then(|f| f.strip_suffix("/project.json"))
            && id != "gta-vi"
            && s.profiles.get(id).is_some()
            && s.active(id)
        {
            games::collect(b, id, &texts).with_context(|| id.to_owned())?;
        }
        if !path.ends_with("index.html") {
            return Ok(());
        }
        let html = s.text(path)?;
        if let Some(project) = title.captures(&html) {
            b.c.project(path, &project[1], false)?;
            for m in paragraphs.captures_iter(&html) {
                let plain = |v: &str| strip.replace_all(v, "").replace("&amp;", "&");
                let id = review
                    .captures(&m[1])
                    .map(|v| v[1].to_owned())
                    .unwrap_or_default();
                b.passage(&project[1], &plain(&m[2]), &plain(&m[3]), path, &id)?;
            }
            for m in words.captures_iter(&html) {
                b.c.add(
                    path,
                    &m[1],
                    format!("{path}#entry={}", encode(&m[1])),
                    vec![json!(&m[2])],
                );
                b.c.inline.insert(spelling(&m[1]));
            }
        }
        Ok(())
    })?;
    for id in obj(&s.profiles)?.keys() {
        ensure!(
            !s.active(id) || !b.c.games[id].is_null(),
            "作品缺少词库 {id}"
        );
    }
    b.c.project("games", "游戏词典", false)?;
    b.c.project("examples", "例句用词", false)?;
    let mut order = HashMap::new();
    let html = s.text("games/index.html")?;
    let comments = Regex::new("<!-- daily-off .*? -->")?;
    for (i, m) in Regex::new(r#"<a class="topic-row" href="([^"]+)""#)?
        .captures_iter(&comments.replace_all(&html, ""))
        .enumerate()
    {
        order.insert(m[1].to_string(), i);
    }
    let mut ids = obj(&b.c.games)?.keys().collect::<Vec<_>>();
    ids.sort_by_key(|id| {
        order
            .get(&format!(
                "{}/index.html",
                if matches!(id.as_str(), "gta" | "missions") {
                    "gta-vi"
                } else {
                    id
                }
            ))
            .copied()
            .unwrap_or(usize::MAX)
    });
    b.c.profiles = json!({});
    for id in ids {
        let mut p = json!({});
        for k in ["channels", "localSource", "fieldbookNotes"] {
            if let Some(v) = s.profiles[id].get(k) {
                p[k] = v.clone()
            }
        }
        b.c.profiles[id] = p;
    }
    Ok(())
}
