//! 在发布锁内回读内容、更新依赖清单、切换页面引用，最后回收已经失去引用的版本。
use crate::{
    inventory::digest,
    publish::{self, changed, file_hash, under, valid_hash, valid_stem},
    shards::{Folders, Versions},
    store::*,
    topics,
};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use rayon::prelude::*;
use regex::Regex;
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashSet},
    fs,
    path::Path,
};

pub fn script(s: &Store, wasm: bool) -> Result<()> {
    if wasm {
        let bytes = fs::read(s.root.join(
            ".local-game-inputs/cargo-target/wasm32-unknown-unknown/release/daily_lookup.wasm",
        ))?;
        wasmparser::Validator::new().validate_all(&bytes)?;
        let mut names = HashSet::new();
        for part in wasmparser::Parser::new(0).parse_all(&bytes) {
            if let wasmparser::Payload::ExportSection(exports) = part? {
                for e in exports {
                    let e = e?;
                    if e.kind == wasmparser::ExternalKind::Func {
                        names.insert(e.name);
                    }
                }
            }
        }
        for name in [
            "select_rows",
            "group_rows",
            "decode_offsets",
            "expand_positions",
            "route_hash",
            "word_bucket",
            "decode_list",
            "intersect_lists",
        ] {
            ensure!(names.contains(name), "缺少 Wasm 入口 {name}");
        }
        s.write(
            "shared/lookup/wasm.js",
            &format!(
                "// 由 crates/lookup 生成，运行 daily wasm 更新。\nconst lookupBinary=\"{}\";\n",
                STANDARD.encode(bytes)
            ),
        )?;
    }
    s.write("shared/lookup.js", &bundle(s)?)
}
const HOME: &str = "shared/lookup-home.js";
const ENTRY: &str = "shared/lookup-entry.js";
const UI: &[&str] = &["view", "toolbar", "selection"];
const LOOKUP: &[&str] = &["wasm", "accelerator", "search", "pool", "random", "page"];

/// 首页分两步启动。通用视图只在第一份脚本内定义，第二份同时提供当前版本的数据入口。
fn home_scripts(s: &Store, words: &str) -> Result<[(&'static str, String); 2]> {
    let boot = format!(
        "{}\n(()=>{{\n{}\n}})();\n",
        scripts(s, UI)?,
        s.text("shared/lookup/home.js")?.trim_end()
    );
    let entry = format!(
        "{}\n{}\n{}",
        s.text("shared/word-index.js")?,
        words,
        scripts(s, LOOKUP)?
    );
    Ok([(HOME, boot), (ENTRY, format!("\"use strict\";\n{entry}"))])
}

/// 单独核对首页两段脚本与入口引用，防止遗漏动态加载的后半段。
pub fn verify_home(s: &Store) -> Result<()> {
    let html = s.text("index.html")?;
    for (key, script) in home_scripts(s, &s.text("shared/words.js")?)? {
        let stem = key
            .strip_prefix("shared/")
            .and_then(|name| name.strip_suffix(".js"))
            .context("首页脚本路径无效")?;
        let path = format!("shared/hashed/{stem}.{}.js", digest(&script));
        ensure!(
            html.contains(&format!("src=\"{path}\"")) && s.text(&path)? == script,
            "首页脚本与源码不一致 {key}"
        );
    }
    Ok(())
}

pub fn bundle(s: &Store) -> Result<String> {
    scripts(s, &[UI, LOOKUP].concat())
}
fn scripts(s: &Store, names: &[&str]) -> Result<String> {
    let mut text =
        String::from("// 由 daily build 生成，请修改 shared/lookup/ 下的源码。\n\"use strict\";\n");
    for name in names {
        text.push('\n');
        text.push_str(s.text(&format!("shared/lookup/{name}.js"))?.trim_end());
        text.push('\n');
    }
    Ok(text)
}

// region:Content
// 目录缩容时清单只发布当前范围。暂存的超范围文件必须显式解决，不能当成旧版本删除。
fn bounds(s: &Store, dir: &str) -> Result<Vec<(&'static str, usize)>> {
    let counts = &s.counts;
    Ok(match dir {
        DEF => vec![("", num(&counts["definitions"])?)],
        CAT => vec![("", num(&counts["catalogue"])?)],
        EX => vec![
            ("words-", num(&counts["examples"])?),
            ("dictionary-", num(&counts["examples"])?),
        ],
        "shared/word-links" => vec![("", num(&counts["links"])?)],
        "shared/source-pages" => vec![("", num(&counts["sourcePages"])?)],
        _ if dir.ends_with("/source-packs") => {
            let id = dir
                .strip_prefix("games/")
                .and_then(|d| d.strip_suffix("/source-packs"))
                .context("非法出处目录")?;
            let book = crate::games::book(s, id)?;
            let Some(page) = book.get("sourceIdPageSize") else {
                return Ok(Vec::new());
            };
            let page = num(page)?;
            ensure!(page > 0, "原文块大小无效");
            let total = arr(&s.load(&format!("games/{id}/source-ids.js"))?)?.len();
            vec![
                ("ids-", total.div_ceil(page)),
                // 旧版按记录单独发布校译。全文分片已经包含相应译注。
                ("reviewed-", 0),
            ]
        }
        _ => vec![],
    })
}
fn accepts(dir: &str, name: &str) -> bool {
    if dir == GTA {
        return matches!(name, "standalone.js" | "simplified-lines.js");
    }
    if dir.starts_with("games/") && dir.matches('/').count() == 1 {
        return matches!(name, "book.js");
    }
    shard_file(dir, name)
}
fn folders(s: &Store, text: Versions) -> Result<Folders> {
    let mut dirs = [
        EX,
        CAT,
        DEF,
        "shared/word-links",
        "shared/game-source-groups",
    ]
    .map(str::to_owned)
    .to_vec();
    for (id, p) in obj(&s.profiles)? {
        if !s.active(id) {
            continue;
        }
        if id == "gta" {
            dirs.extend(
                ["", "/occurrences", "/source-index/chunks"].map(|suffix| format!("{GTA}{suffix}")),
            );
        } else if p["fieldbookNotes"] == true {
            dirs.extend(
                ["", "/evidence", "/source-packs"].map(|suffix| format!("games/{id}{suffix}")),
            );
        }
    }
    let mut output = Folders::new();
    output.insert(crate::textpacks::DIR.to_owned(), text);
    for dir in dirs {
        let files = folder_files(s, &dir)?;
        output.insert(dir, files);
    }
    Ok(output)
}

fn folder_files(s: &Store, dir: &str) -> Result<Versions> {
    let folder = under(&s.root, dir)?;
    let mut files = Versions::new();
    if let Some(old) = s.folders.get(dir) {
        files.extend(
            old.iter()
                .filter(|(k, _)| shard_file(dir, k))
                .map(|(k, v)| (k.clone(), v.clone())),
        );
    }
    for item in fs::read_dir(&folder)? {
        let item = item?;
        let name = item.file_name().to_string_lossy().into_owned();
        if item.file_type()?.is_file() && accepts(dir, &name) {
            files.insert(name, None);
        }
    }
    for (prefix, count) in bounds(s, dir)? {
        if prefix == "dictionary-" && !files.keys().any(|f| f.starts_with(prefix)) {
            continue;
        }
        for i in 0..count {
            ensure!(
                files.contains_key(&format!("{prefix}{i}.js")),
                "缺少分片 {dir}/{prefix}{i}.js"
            );
        }
        let obsolete = files
            .keys()
            .filter(|k| {
                k.strip_prefix(prefix)
                    .and_then(|n| n.strip_suffix(".js"))
                    .and_then(|n| n.parse::<usize>().ok())
                    .is_some_and(|n| n >= count)
            })
            .cloned()
            .collect::<Vec<_>>();
        for name in obsolete {
            ensure!(
                files.remove(&name).flatten().is_some(),
                "发现超出当前范围的暂存文件 {dir}/{name}"
            );
        }
    }
    ensure!(!files.is_empty(), "发布目录为空 {dir}");
    fs::create_dir_all(folder.join("hashed"))?;
    if dir == crate::gta_index::DIR {
        crate::gta_index::prepare(s, &mut files)?;
    } else if dir == crate::occurrences::DIR {
        crate::occurrences::prepare(s, &mut files)?;
    } else if dir.ends_with("/evidence") {
        // 旧分片给特定页面的全局变量赋值。统一改为当前脚本持有的只读数据，避免跨作品串读。
        files
            .par_iter_mut()
            .try_for_each(|(name, version)| -> Result<()> {
                let path = if let Some(hash) = version.as_ref() {
                    folder
                        .join("hashed")
                        .join(format!("{}.{hash}.js", name.trim_end_matches(".js")))
                } else {
                    folder.join(name)
                };
                let raw = read(&path)?;
                if raw.starts_with("document.currentScript.records = \"d1:") && version.is_some() {
                    return Ok(());
                }
                if let Some(v) = version.as_ref() {
                    ensure!(digest(&raw) == *v, "出处摘要不符 {name}");
                }
                let data = crate::definitions::payload(&raw)?;
                let packed = crate::definitions::encode(&data)?;
                *version = crate::shards::hashed(
                    false,
                    &s.root,
                    dir,
                    name.trim_end_matches(".js"),
                    &packed,
                )?
                .1;
                Ok(())
            })?;
    }

    Ok(files)
}

// endregion
// region:Readers
fn hashed(s: &Store, key: &str, raw: &str) -> Result<String> {
    let (dir, file) = key.rsplit_once('/').context("无效脚本")?;
    let stem = file.strip_suffix(".js").context("脚本缺少扩展名")?;
    ensure!(valid_stem(stem), "非法脚本名");
    let hash = digest(raw);
    let folder = under(&s.root, dir)?.join("hashed");
    fs::create_dir_all(&folder)?;
    ensure!(
        fs::symlink_metadata(&folder)?.is_dir(),
        "发布目录不可指向链接"
    );
    let asset = folder.join(format!("{stem}.{hash}.js"));
    if asset.try_exists()? {
        ensure!(file_hash(&asset)? == hash, "脚本摘要冲突 {key}");
    } else {
        changed(&asset, raw)?;
    }
    Ok(hash)
}
const FRONT: &str = "shared/game-titles/front/";
const GAME_LIBRARY: &str = "shared/game-library.js";
const GTA_EXAMPLES: &str = "games/gta-vi/lexicon/game-examples.js";
const STATIC: [&str; 4] = [
    "games/fieldbook/browse-index.js",
    "shared/word-index.js",
    GAME_LIBRARY,
    "games/fieldbook/book.js",
];
const READER: &str = "games/fieldbook/source-reader.js";
const LIBRARY_PARTS: [&str; 2] = ["games/fieldbook/lexicon-ui.js", "shared/game-word.js"];

// 每个槽保存完整的 96 位摘要。编号连续时无需传文件名、分隔符或填充符。
fn route_table(index: &Value, prefix: &str) -> Result<String> {
    let mut slots = BTreeMap::new();
    for (file, hash) in obj(index)? {
        let Some(stem) = file.strip_prefix(prefix) else {
            continue;
        };
        let slot: usize = stem
            .strip_suffix(".js")
            .context("分片扩展名无效")?
            .parse()?;
        let hash = string(hash)?;
        ensure!(
            valid_hash(hash) && slot < 65536 && file == &format!("{prefix}{slot}.js"),
            "分片路径无效 {file}"
        );
        slots.insert(slot, hash);
    }
    let mut bytes = Vec::with_capacity(slots.len() * 12);
    for (slot, hash) in slots {
        // Ink 用原文位置分区，长对白跨过的区间可能没有任何起点。
        if prefix == "ink-" {
            bytes.resize(slot * 12, 0);
        } else {
            ensure!(bytes.len() == slot * 12, "分片编号不连续 {prefix}{slot}");
        }
        for i in (0..24).step_by(2) {
            bytes.push(u8::from_str_radix(&hash[i..i + 2], 16)?);
        }
    }
    Ok(STANDARD.encode(bytes))
}

// 只给实际用到这些目录的读取器附带寻址表。独立校对和未启用 Wasm 的页面沿用原清单。
fn reader_data(key: &str, mut script: String, prepared: &Value) -> Result<String> {
    let mut routes = BTreeMap::new();
    let dirs: &[(&str, &str)] = match key {
        GAME_LIBRARY => &[
            (DEF, ""),
            (CAT, ""),
            ("shared/word-links", ""),
            ("shared/source-pages", ""),
        ],
        GTA_EXAMPLES if prepared.get("games/gta-vi/lexicon/occurrences").is_some() => &[
            ("games/gta-vi/lexicon/occurrences", ""),
            (crate::textpacks::DIR, "gta-"),
        ],
        _ => return Ok(script),
    };
    for &(dir, prefix) in dirs {
        let table = if dir == crate::occurrences::DIR {
            let (normal, _) = crate::occurrences::routes(&prepared[dir]["index"])?;
            route_table(&normal, prefix)?
        } else {
            route_table(&prepared[dir]["index"], prefix)?
        };
        ensure!(!table.is_empty(), "缺少分片路由 {dir}/{prefix}");
        routes.insert(format!("{dir}/{prefix}"), table);
    }
    append_routes(&mut script, &routes)?;
    Ok(script)
}

fn append_routes(script: &mut String, routes: &BTreeMap<String, String>) -> Result<()> {
    if routes.is_empty() {
        return Ok(());
    }
    script.push_str(&format!(
        "\nObject.assign(dailyWords.shardRoutes,{});\n",
        serde_json::to_string(&routes)?
    ));
    Ok(())
}

// 单作只携带自己的原文定位。全部游戏共用除 GTA 外的路由，GTA 随其读取器加载。
fn front_data(id: &str, mut script: String, prepared: &Value) -> Result<String> {
    let mut routes = BTreeMap::new();
    let dir = crate::textpacks::DIR;
    let index = &prepared[dir]["index"];
    let mut prefixes = std::collections::BTreeSet::new();
    for key in obj(index)?.keys() {
        let (project, _) = key.rsplit_once('-').context("原文分片名无效")?;
        if project != "gta"
            && (id == "games" || id == project || (id == "date-everything" && project == "ink"))
        {
            prefixes.insert(project);
        }
    }
    for prefix in prefixes {
        let prefix = format!("{prefix}-");
        routes.insert(format!("{dir}/{prefix}"), route_table(index, &prefix)?);
    }
    append_routes(&mut script, &routes)?;
    Ok(script)
}
fn references(s: &Store, versions: &Value) -> Result<()> {
    let src = Regex::new(r#"(\bsrc=["'])([^"']+)(["'])"#)?;
    let strip = Regex::new(r"/hashed/([^/]+)\.[0-9a-f]{24}\.js$")?;
    topics::visit(&s.root, "", &mut |file| {
        if !file.ends_with(".html") {
            return Ok(());
        }
        let before = s.text(file)?;
        let after = src.replace_all(&before, |m: &regex::Captures<'_>| {
            let mut path = file.split('/').collect::<Vec<_>>();
            path.pop();
            let mut url = &m[2];
            let mut prefix = String::new();
            while let Some(rest) = url.strip_prefix("../") {
                if path.pop().is_none() {
                    return m[0].to_owned();
                }
                prefix.push_str("../");
                url = rest;
            }
            path.push(url);
            let full = path.join("/");
            let key = strip.replace(&full, "/$1.js");
            if key != "shared/words.js"
                && key != HOME
                && key != ENTRY
                && key != READER
                && !STATIC.contains(&key.as_ref())
                && !key.starts_with(FRONT)
            {
                return m[0].to_owned();
            }
            let Some(hash) = versions[key.as_ref()].as_str() else {
                return m[0].to_owned();
            };
            let canonical = strip.replace(&format!("/{url}"), "/$1.js").into_owned();
            let (dir, base) = canonical.rsplit_once('/').unwrap();
            let folder = dir.trim_start_matches('/');
            let separator = if folder.is_empty() { "" } else { "/" };
            format!(
                "{}{}{folder}{separator}hashed/{}.{hash}.js{}",
                &m[1],
                prefix,
                base.trim_end_matches(".js"),
                &m[3]
            )
        });
        if before != after {
            s.write(file, &after)?;
        }
        Ok(())
    })
}

// endregion
// region:Retire
// 仅回收下架作品由构建器生成的公开列表。源数据、凭证及恢复时需要的清单继续保留。
fn inactive_books(s: &Store) -> Result<()> {
    for id in obj(&s.inactive)?.keys() {
        let file = format!("{id}.js");
        let browse = format!("shared/game-titles/browse/{id}");
        for dir in [
            "shared/game-titles/front",
            "shared/game-titles/front/hashed",
            "shared/game-titles/pools",
            "shared/lookup-scopes",
            &browse,
        ] {
            if !s.root.join(dir).try_exists()? {
                continue;
            }
            let folder = under(&s.root, dir)?;
            ensure!(folder.canonicalize()? == folder, "清退目录不能使用链接");
            for entry in fs::read_dir(folder)? {
                let entry = entry?;
                if !entry.file_type()?.is_file() {
                    continue;
                }
                let name = entry.file_name();
                let Some(name) = name.to_str() else { continue };
                let stem = name.strip_suffix(".js");
                let remove = if dir == browse {
                    name == "slots.json"
                        || stem.is_some_and(|k| {
                            matches!(k, "scene" | "channel" | "type" | "order" | "global-ids")
                                || !k.is_empty() && k.bytes().all(|b| b.is_ascii_digit())
                        })
                } else if dir.ends_with("/hashed") {
                    stem.and_then(|k| k.rsplit_once('.'))
                        .is_some_and(|(k, h)| k == id && valid_hash(h))
                } else {
                    name == file
                        || dir == "shared/lookup-scopes" && id == "gta" && name == "missions.js"
                };
                if remove {
                    fs::remove_file(entry.path())?;
                }
            }
        }
    }
    Ok(())
}
fn retire(s: &Store, prepared: &Value, readers: &Value) -> Result<()> {
    let mut dirs = HashSet::new();
    for (dir, plan) in obj(prepared)? {
        dirs.insert(dir.as_str());
        let folder = under(&s.root, dir)?;
        for (name, hash) in obj(&plan["index"])? {
            if !shard_file(dir, name) {
                continue;
            }
            let file = folder.join(name);
            if file.try_exists()? {
                ensure!(
                    fs::symlink_metadata(&file)?.is_file()
                        && if dir == crate::gta_index::DIR {
                            crate::gta_index::matches(&folder, name, string(hash)?)?
                        } else if dir == crate::occurrences::DIR && !name.starts_with("hot-") {
                            crate::occurrences::matches(&folder, name, &plan["index"])?
                        } else if dir.ends_with("/evidence") {
                            let raw = read(&file)?;
                            digest(&crate::definitions::encode(&crate::definitions::payload(
                                &raw,
                            )?)?)
                                == *hash
                        } else {
                            file_hash(&file)? == *hash
                        },
                    "暂存分片发生变化 {dir}/{name}"
                );
                fs::remove_file(file)?;
            }
        }
        let marker = folder.join(".retire-shards.tmp");
        if marker.try_exists()? {
            fs::remove_file(marker)?;
        }
    }
    for path in obj(readers)?.keys() {
        dirs.insert(path.rsplit_once('/').context("读取器路径无效")?.0);
    }
    for dir in dirs {
        let folder = under(&s.root, &format!("{dir}/hashed"))?;
        ensure!(fs::symlink_metadata(&folder)?.is_dir(), "禁止链接清理");
        for item in fs::read_dir(&folder)? {
            let item = item?;
            if !item.file_type()?.is_file() {
                continue;
            }
            let name = item.file_name().to_string_lossy().into_owned();
            let Some((stem, hash)) = name.strip_suffix(".js").and_then(|v| v.rsplit_once('.'))
            else {
                continue;
            };
            if !valid_hash(hash) || !valid_stem(stem) {
                continue;
            }
            let file = format!("{stem}.js");
            let key = format!("{dir}/{file}");
            let current = if let Some(h) = readers.get(&key) {
                h
            } else if LIBRARY_PARTS.contains(&key.as_str()) {
                &Value::Null
            } else if let Some(plan) = prepared.get(dir) {
                if stem == "index" {
                    &plan["hash"]
                } else if accepts(dir, &file)
                    || (dir.starts_with("games/")
                        && dir.matches('/').count() == 1
                        && matches!(
                            stem,
                            "translation-notes" | "pack-sources" | "supplement" | "mirror"
                        ))
                {
                    &plan["index"][&file]
                } else {
                    continue;
                }
            } else {
                continue;
            };
            if current != hash {
                fs::remove_file(item.path())?;
            }
        }
    }
    Ok(())
}

// endregion
pub fn publish(
    s: &Store,
    text: Versions,
    validate: impl FnOnce() -> Result<crate::review_history::History>,
) -> Result<()> {
    let guard = s.root.join("shared/.content-shards.tmp");
    let lock = fs::File::create_new(&guard).context("存在另一份发布任务")?;
    struct Lock<'a>(&'a Path);
    impl Drop for Lock<'_> {
        fn drop(&mut self) {
            let _ = fs::remove_file(self.0);
        }
    }
    let _guard = Lock(&guard);
    drop(lock);
    // 校对和分页只读当前快照。提前校验其他目录的不可变文件，等分页落盘再读取其清单。
    // 两个分支均成功后才能更新读取器和页面。任一分支失败都保留旧入口。
    let (mut indexes_by_dir, reviewed) = std::thread::scope(|scope| -> Result<_> {
        let task = scope.spawn(|| publish::prepare_all(&s.root, folders(s, text)?));
        let review = validate();
        let indexes = task
            .join()
            .map_err(|_| anyhow::anyhow!("发布清单准备异常"))??;
        Ok((indexes, review?))
    })?;
    let dir = crate::pages::OUTPUT;
    let pages = publish::prepare(&s.root, dir, &folder_files(s, dir)?)?;
    indexes_by_dir.insert(dir.to_owned(), pages);
    let prepared = Value::Object(indexes_by_dir.into_iter().collect());
    let mut indexes = BTreeMap::new();
    for (dir, v) in obj(&prepared)? {
        if !v["hash"].is_null() {
            indexes.insert(dir, &v["hash"]);
        }
    }
    let loader = s.text("shared/words.js")?;
    let mut readers = assignment(&loader, "const readerVersions = Object.freeze(")?;
    let mut files = vec![
        "shared/lookup-random.js",
        "shared/game-titles/meaning-index.js",
        "shared/example-word.js",
        "shared/game-sources.js",
        "games/fieldbook/evidence.js",
        GTA_EXAMPLES,
        READER,
    ];
    files.extend(STATIC);
    for part in LIBRARY_PARTS {
        readers
            .as_object_mut()
            .context("读取器清单无效")?
            .shift_remove(part);
    }
    for key in files {
        let mut body = reader_data(key, s.text(key)?, &prepared)?;
        if key == "shared/game-sources.js" {
            let mut sizes = BTreeMap::new();
            let mut routes = BTreeMap::new();
            for (id, p) in obj(&s.profiles)? {
                if s.active(id) && p["fieldbookNotes"] == true {
                    let size = num(&crate::games::book(s, id)?["sourceIdPageSize"])?;
                    ensure!(size > 0, "缺少出处编号页宽 {id}");
                    sizes.insert(id, size);
                    let dir = format!("games/{id}/source-packs");
                    routes.insert(
                        format!("{dir}/ids-"),
                        route_table(&prepared[&dir]["index"], "ids-")?,
                    );
                }
            }
            body.push_str(&format!(
                "\nconst sourceIdSizes={};\n",
                serde_json::to_string(&sizes)?
            ));
            body.push_str(&s.text("games/fieldbook/evidence.js")?);
            append_routes(&mut body, &routes)?;
        }
        if key == GAME_LIBRARY {
            for part in LIBRARY_PARTS {
                body.push_str("\n;\n");
                body.push_str(&s.text(part)?);
            }
        }
        readers[key] = json!(hashed(s, key, &body)?);
    }
    let mut fronts = fs::read_dir(s.root.join(FRONT))?.collect::<std::io::Result<Vec<_>>>()?;
    fronts.sort_by_key(|e| e.file_name());
    let mut patch = false;
    for entry in fronts {
        let file = entry.file_name().to_string_lossy().into_owned();
        if let Some(id) = file.strip_suffix(".js") {
            let key = format!("{FRONT}{file}");
            if !s.active(id) {
                readers.as_object_mut().unwrap().shift_remove(&key);
                continue;
            }
            let raw = s.text(&key)?;
            patch |= !raw.contains("\"searchUpdates\":null");
            readers[&key] = json!(hashed(s, &key, &front_data(id, raw, &prepared)?)?);
        }
    }
    let usage = string(&prepared["shared/game-source-groups"]["index"]["usage.js"])?;
    readers["shared/game-source-groups/usage.js"] = json!(usage);
    let mut updated = String::new();
    for line in loader.lines() {
        let line = if line.trim_start().starts_with("const recordBuckets = ") {
            format!(
                "    const recordBuckets = {};",
                crate::textpacks::RECORD_BUCKETS
            )
        } else if line.trim_start().starts_with("const readerVersions = ") {
            format!("    const readerVersions = Object.freeze({readers});")
        } else if line.trim_start().starts_with("const shardIndexes = ") {
            format!(
                "    const shardIndexes = Object.freeze({});",
                serde_json::to_string(&indexes)?
            )
        } else if line.trim_start().starts_with("const reviewedWords = ") {
            format!(
                "    const reviewedWords = new Set({});",
                serde_json::to_string(&reviewed.active())?
            )
        } else {
            line.to_owned()
        };
        updated.push_str(&line);
        updated.push('\n');
    }
    reviewed.check_loader(&updated)?;
    readers["shared/words.js"] = json!(hashed(s, "shared/words.js", &updated)?);
    // 首页入口包含词库清单，不能把其摘要再写回清单。
    for (key, script) in home_scripts(s, &updated)? {
        readers[key] = json!(hashed(s, key, &script)?);
    }
    reviewed.write(s)?;
    s.write("shared/words.js", &updated)?;
    references(s, &readers)?;
    retire(s, &prepared, &readers)?;
    inactive_books(s)?;
    let path = s.root.join("shared/game-titles/search-updates.js");
    if !patch && path.try_exists()? {
        fs::remove_file(path)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_are_dense_ordered_and_lossless() {
        let hash = "000102030405060708090aff";
        let other = "ff".repeat(12);
        let data = json!({"gta-1.js":other, "ink-9.js":hash, "gta-0.js":hash});
        assert_eq!(
            route_table(&data, "gta-").unwrap(),
            "AAECAwQFBgcICQr/////////////////"
        );
        assert!(route_table(&json!({"1.js":hash}), "").is_err());
        assert!(route_table(&json!({"00.js":hash}), "").is_err());
        assert!(route_table(&json!({"0.js":"abcdef"}), "").is_err());
        assert!(route_table(&json!({"65536.js":hash}), "").is_err());
        let sparse = route_table(&json!({"ink-2.js":hash}), "ink-").unwrap();
        assert_eq!(&sparse[..32], "A".repeat(32));
        assert_eq!(&sparse[32..], "AAECAwQFBgcICQr/");
    }
}
