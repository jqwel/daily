//! 生成校对报告。候选批次与已发布的语料库隔离，报告不得覆盖输入或旧结论。
use crate::{
    collect::hash,
    import,
    query::{self, Forms, Reference},
    review,
    sources::chinese,
    spelling,
    store::*,
};
use anyhow::{Context, Result, ensure};
use clap::ValueEnum;
use indexmap::IndexSet;
use serde_json::{Value, json};
use std::{
    collections::HashSet,
    fs,
    io::{BufWriter, Write},
    path::{Path, PathBuf},
};

#[derive(Clone, Copy, PartialEq, Eq, ValueEnum)]
enum Mode {
    Existing = 1,
    Import,
}
#[derive(clap::Args)]
pub struct Args {
    mode: Mode,
    input: PathBuf,
    report: PathBuf,
    families: Option<PathBuf>,
    #[arg(long)]
    expand: bool,
    #[arg(long)]
    source: Option<String>,
    #[arg(long)]
    project: Option<String>,
}

fn existing(input: &str) -> Result<IndexSet<String>> {
    let mut lines = input.lines();
    ensure!(
        lines.any(|line| line.trim_end() == "## 待校对词汇"),
        "缺少待校对词汇标题"
    );
    Ok(lines
        .take_while(|s| !s.starts_with("# ") && !s.starts_with("## "))
        .map(|line| {
            let word = line.trim();
            let word = word
                .strip_prefix(['-', '*', '+'])
                .filter(|s| s.starts_with(char::is_whitespace))
                .map_or(word, str::trim_start);
            spelling(
                word.strip_prefix('`')
                    .and_then(|w| w.strip_suffix('`'))
                    .unwrap_or(word),
            )
        })
        .filter(|w| !w.is_empty())
        .collect())
}
fn input(path: &Path) -> Result<String> {
    let text = fs::read_to_string(path).with_context(|| path.display().to_string())?;
    Ok(if let Some(trimmed) = text.strip_prefix('\u{feff}') {
        trimmed.to_owned()
    } else {
        text
    })
}
fn marker(r: &Reference) -> String {
    let mut ids = r
        .sources
        .iter()
        .filter(|v| !v["recordId"].is_null())
        .map(|v| json!([v.get("collection").unwrap_or(&v["project"]), v["recordId"]]).to_string())
        .collect::<Vec<_>>();
    ids.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    format!(
        "quote:{}",
        hash(&if ids.is_empty() {
            r.value.to_string()
        } else {
            json!(ids).to_string()
        })
    )
}
fn output(s: &Store, path: &Path) -> Result<PathBuf> {
    let dest = std::path::absolute(path)?;
    let root = std::path::absolute(".local-game-inputs")?;
    let relative = dest
        .strip_prefix(&root)
        .context("报告只能写入 .local-game-inputs")?;
    ensure!(
        relative.extension().is_some_and(|ext| ext == "json")
            && relative
                .components()
                .all(|c| matches!(c, std::path::Component::Normal(_))),
        "请使用独立的 JSON 文件"
    );
    fs::create_dir_all(s.root.join(".local-game-inputs"))?;
    let mut dir = crate::publish::under(&s.root, ".local-game-inputs")?;
    for part in relative.parent().context("缺少报告目录")?.components() {
        dir.push(part);
        if !dir.try_exists()? {
            fs::create_dir(&dir)?;
        }
        ensure!(fs::symlink_metadata(&dir)?.is_dir(), "报告目录不得使用链接");
    }
    let dest = dir.join(relative.file_name().context("报告缺少文件名")?);
    ensure!(!dest.try_exists()?, "报告文件已存在");
    Ok(dest)
}

// region:CandidateBatch
fn stage(s: &Store, args: &Args, text: &str) -> Result<Value> {
    let project = args.project.as_deref().unwrap_or("unassigned");
    ensure!(
        project.split('-').all(|p| !p.is_empty()
            && p.bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())),
        "作品编号无效"
    );
    let stamp = hash(&json!([args.project, args.source, text]).to_string());
    let mut candidates = json!({});
    let data: Value = serde_json::from_str(text)?;
    let mut entries = Vec::with_capacity(arr(&data)?.len());
    for entry in arr(&data)? {
        let key = spelling(string(&entry[0])?);
        let n = num(&entry[1])?;
        let rows = arr(&entry[4])?;
        ensure!(
            !key.is_empty() && n > 0 && !rows.is_empty() && candidates.get(&key).is_none(),
            "无效或重复候选 {key}"
        );
        let mut records = Vec::new();
        let mut sources = Vec::new();
        let mut seen = HashSet::new();
        for row in rows {
            ensure!(
                row[0].is_string() || row[0].is_u64() && num(&row[0]).is_ok(),
                "无效记录编号"
            );
            let id = crate::games::id_text(&row[0]);
            let en = string(&row[1])?;
            let zh = if row[2].is_null() {
                ""
            } else {
                string(&row[2])?
            };
            ensure!(seen.insert(id.clone()), "重复原文定位 {key}/{id}");
            let context = if arr(row)?.len() <= 4 {
                String::new()
            } else if let Some(text) = row[4].as_str() {
                text.to_owned()
            } else {
                row[4].to_string()
            };
            records.push(import::Shared::new((
                id,
                en.to_owned(),
                zh.to_owned(),
                String::new(),
                context,
                None,
            )));
            let location = row[3].as_str().or(args.source.as_deref());
            let mut source = json!({"id":row[0],"sourcePath":location.unwrap_or(args.input.to_str().context("路径编码错误")?),"sourceIsInput":location.is_none(),"en":en,"zh":zh});
            if !row[4].is_null() {
                source["context"] = row[4].clone();
            }
            source["needsTranslation"] = json!(!chinese(zh));
            sources.push(source);
        }
        entries.push((
            key.clone(),
            entry[2].as_str().unwrap_or_default().to_owned(),
            entry[3].clone(),
            Some(u64::try_from(n)?),
            u64::try_from(rows.len())?,
            records,
        ));
        candidates[&key] = json!({"project":args.project,"count":n,"ipa":entry[2],"meaning":entry[3],"sources":sources});
    }
    drop(data);
    let dir = ".local-game-inputs/review-index";
    fs::create_dir_all(s.root.join(dir))?;
    let path = crate::publish::under(&s.root, dir)?.join(format!("staged-v2-{stamp}.sqlite3"));
    if path.try_exists()? {
        ensure!(fs::symlink_metadata(&path)?.is_file(), "候选库不得使用链接");
    }
    import::candidates(
        &mut rusqlite::Connection::open(path)?,
        project,
        &stamp,
        entries,
    )?;
    Ok(candidates)
}
// endregion

pub fn run(s: &Store, args: Args) -> Result<()> {
    let pending = args.mode == Mode::Import;
    ensure!(
        pending || args.project.is_none() && args.source.is_none(),
        "仅导入候选时可指定作品或来源"
    );
    let dest = output(s, &args.report)?;
    let text = input(&args.input)?;
    let candidates = if pending {
        stage(s, &args, &text)?
    } else {
        json!({})
    };
    let words = if pending {
        obj(&candidates)?.keys().cloned().collect()
    } else {
        existing(&text)?
    };
    let mut forms = Forms::new();
    let loader = s.text("shared/words.js")?;
    let lookup = query::lookup(s)?;
    let families = args.expand.then(|| query::FamilyIndex::new(&lookup.links));
    for w in words {
        let mut group = IndexSet::from([w.clone()]);
        if let Some(index) = &families {
            group.extend(index.forms(&w).into_iter().map(str::to_owned));
        }
        forms.insert(w, group);
    }
    if let Some(f) = &args.families {
        for (k, v) in obj(&serde_json::from_str(&input(f)?)?)? {
            if let Some(group) = forms.get_mut(&spelling(k)) {
                group.extend(
                    string(v)?
                        .split_whitespace()
                        .map(|v| spelling(&v.replace('_', " "))),
                );
            }
        }
    }
    let (c, rows) = lookup.for_review(s, &forms)?;
    drop(lookup);
    let mut reports = query::gather(s, &c, &rows, &forms)?;
    drop(c);
    drop(rows);
    let mode = if pending {
        query::EvidenceMode::Import
    } else {
        query::EvidenceMode::Prepare
    };
    query::fill(s, &forms, mode, &mut reports)?;
    use serde::ser::{SerializeMap, Serializer};
    let mut file = tempfile::NamedTempFile::new_in(dest.parent().context("报告目录无效")?)?;
    let mut writer = BufWriter::with_capacity(256 * 1024, &mut file);
    let mut serializer = serde_json::Serializer::pretty(&mut writer);
    let count = forms.len();
    let mut output = serializer.serialize_map(Some(count))?;
    let mut refs = 0;
    for (word, spellings) in forms {
        let row = reports.remove(&word).context("缺少校对词形")?;
        let projects = row
            .projects
            .iter()
            .map(|p| json!([p["project"], p["word"]]))
            .collect::<Vec<_>>();
        let project_sources = row
            .projects
            .iter()
            .map(review::project_source)
            .collect::<Result<Vec<_>>>()?;
        refs += row.refs.len();
        let mut sources = Vec::with_capacity(row.refs.len());
        let mut references = Vec::with_capacity(row.refs.len());
        for r in row.refs {
            let mut source = json!({"word":r.key,"sources":null,"marker":marker(&r)});
            source["sources"] = Value::Array(r.sources);
            sources.push(source);
            references.push(r.value);
        }
        let mut v = json!({"status":"pending","spellings":spellings});
        v["projects"] = Value::Array(projects);
        v["projectSources"] = Value::Array(project_sources);
        v["gameCatalogue"] = Value::Array(row.games);
        v["references"] = Value::Array(references);
        v["referenceSources"] = Value::Array(sources);
        if pending {
            v["candidate"] = candidates[&word].clone();
        }
        if let Some(records) = row.originals {
            v["originals"] = Value::Array(records);
            v["originalCounts"] = row.counts;
        }
        output.serialize_entry(&word, &v)?;
    }
    output.end()?;
    writeln!(writer)?;
    writer.flush()?;
    drop(writer);
    ensure!(
        s.text("shared/words.js")? == loader,
        "报告生成时词库版本发生变化"
    );
    file.as_file().sync_all()?;
    file.persist_noclobber(dest)?;
    println!("词条 {count}，例句引用 {refs}");
    Ok(())
}
#[test]
fn word_list() {
    assert_eq!(
        existing("## 待校对词汇\n- `Foo`\n * foo\n+ New York\n## Done\nbar")
            .unwrap()
            .into_iter()
            .collect::<Vec<_>>(),
        ["foo", "new york"]
    );
    assert!(existing("## 已校对\nfoo").is_err());
}
