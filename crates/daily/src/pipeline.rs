//! 统一编排全量、增量、发布和独立验收。只在全部校验通过后更新构建收据。
use crate::{
    books,
    collect::{self, Collections, hash},
    inventory, library, links, release, review, review_history,
    store::*,
    topics,
};
use anyhow::{Context, Result, ensure};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, HashMap, HashSet},
    fs,
    io::Write,
    path::Path,
    time::{Instant, SystemTime, UNIX_EPOCH},
};
const STATE: &str = ".local-game-inputs/build-cache/rust-state.json";
const SENSES: &str = "games/fieldbook/shared-senses.json";
type Files = BTreeMap<String, String>;
// region:Incremental
fn inventory(s: &Store) -> Result<Files> {
    let root = &s.root;
    let mut files = inventory::snapshot(root)?;
    files.insert(".engine".into(), env!("DAILY_ENGINE").into());
    files.extend(crate::sync::database_inputs(s)?);
    let mut local = Vec::new();
    for dir in ["test-results", ".local-game-inputs/review-snapshots"] {
        for f in [
            "de-en.json",
            "de-actors.json",
            "de-map.json",
            "de-cn.json",
            "de-names.json",
            "cp-subtitles.json",
            "sims-strings.txt",
        ] {
            local.push(format!("{dir}/{f}"));
        }
    }
    for f in local {
        let p = root.join(&f);
        if p.try_exists()? {
            let meta = fs::metadata(p)?;
            files.insert(
                f,
                format!(
                    "{}:{}",
                    meta.modified()?.duration_since(UNIX_EPOCH)?.as_nanos(),
                    meta.len()
                ),
            );
        }
    }
    Ok(files)
}
fn changes(a: &Files, b: &Files) -> Vec<String> {
    a.keys()
        .filter(|k| b.get(*k) != a.get(*k))
        .chain(b.keys().filter(|k| !a.contains_key(*k)))
        .cloned()
        .collect()
}
// 只复用同一构建收据中未变更的词库。引擎、分片、数据库和历史变更均不能走此路径。
fn decisions_only(dirty: Option<&[String]>) -> bool {
    dirty.is_some_and(|files| {
        !files.is_empty() && files.iter().all(|file| review::decision_file(file))
    })
}
fn signature(s: &Store) -> Result<Files> {
    Ok(obj(&s.json(SENSES)?)?
        .iter()
        .map(|(k, v)| (k.clone(), hash(&v.to_string())))
        .collect())
}
fn receipt(s: &Store, before: &Files, summary: &Value) -> Result<()> {
    let files = inventory(s)?;
    for k in changes(before, &files) {
        let generated = k.starts_with("shared/")
            && !k.ends_with(".mjs")
            && (!k.ends_with(".json")
                || k.ends_with("/slots.json")
                || matches!(
                    k.as_str(),
                    review_history::FILE
                        | "shared/lookup-project-order.json"
                        | "shared/example-words/gta-tokens.json"
                        | "shared/example-words/sentence-ids.json"
                        | "shared/example-words/project-senses.json"
                        | "shared/game-titles/text-baseline.json"
                ))
            || k.ends_with(".html")
            || k.contains("/hashed/")
            || k.ends_with("/reviewed-lines.js")
            || k.ends_with(".retire-shards.tmp")
            || shard_path(&k);
        ensure!(generated, "构建时输入发生变化 {k}");
    }
    let state = json!({"files":files,"summary":summary,"senses":signature(s)?});
    let check = hash(&state.to_string());
    s.write(
        STATE,
        &format!("{}\n", json!({"state":state,"check":check})),
    )
}
fn shard_path(k: &str) -> bool {
    k.rsplit_once('/')
        .is_some_and(|(dir, file)| shard_file(dir, file))
}

fn patch(
    s: &Store,
    previous: &Files,
    changed: &[String],
) -> Result<Option<(Collections, Vec<Value>)>> {
    let next = s.json(SENSES)?;
    let (c, mut rows) = library::read(s)?;
    let mut pending = changed.iter().collect::<HashSet<_>>();
    let mut groups = HashSet::new();
    let parts = num(&s.counts["catalogue"])?;
    for row in &mut rows {
        let key = crate::spelling(string(&row[0])?);
        if !pending.remove(&key) {
            continue;
        }
        let Some(new) = next[&key].as_array().filter(|v| !v.is_empty()) else {
            return Ok(None);
        };
        let senses = row[2].as_array_mut().context("义项不是数组")?;
        let Some(index) = senses.len().checked_sub(new.len()) else {
            return Ok(None);
        };
        if previous.get(&key) != Some(&hash(&serde_json::to_string(&senses[index..])?)) {
            return Ok(None);
        }
        for (old, n) in senses[index..].iter_mut().zip(new) {
            if old[0] != n[0] || arr(n)?.len() != 2 || string(&n[1])?.trim().is_empty() {
                return Ok(None);
            }
            *old = n.clone();
        }
        let mut distinct = HashSet::new();
        if !senses.iter().all(|v| distinct.insert(&v[1])) {
            return Ok(None);
        }
        groups.insert(crate::shards::bucket(&key, parts));
    }
    if !pending.is_empty() {
        return Ok(None);
    }
    let mut entries = HashMap::<usize, Vec<String>>::new();
    for row in &rows {
        let key = crate::spelling(string(&row[0])?);
        let part = crate::shards::bucket(&key, parts);
        if groups.contains(&part) {
            entries.entry(part).or_default().push(row.to_string());
        }
    }
    for (part, mut group) in entries {
        group.sort_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        s.stage(
            CAT,
            &part.to_string(),
            &crate::definitions::encode(&format!("[\n{}\n]", group.join(",\n")))?,
        )?;
    }
    let tags = s.json("shared/game-classifications.json")?;
    let mut c = c;
    c.registers = serde_json::from_value(tags["register"].clone())?;
    Ok(Some((c, rows)))
}

// endregion
// region:Pipeline
struct Timer {
    start: Instant,
    last: Instant,
    stages: Value,
    peaks: Value,
}
impl Timer {
    fn mark(&mut self, label: &str) {
        let now = Instant::now();
        self.peaks[label] = json!(memory());
        self.stages[label] = json!(now.duration_since(self.last).as_millis());
        self.last = now;
    }
}
// 目录与联动分片只读同一份词条，分别写入独立目录。全局候选依赖新目录的稳定编号。
fn project(s: &Store, c: &mut Collections, rows: &[Value]) -> Result<()> {
    links::lemmas(s, c)?;
    c.lemmas = Default::default();
    let shared = links::shared(c);
    crate::release_workspaces();
    let games = std::thread::scope(|scope| {
        let c = &*c;
        let worker = scope.spawn(move || links::build(s, c, shared));
        let global = scope.spawn(move || links::global(s, c));
        let books = books::build(s, c, rows);
        worker
            .join()
            .map_err(|_| anyhow::anyhow!("词形联动构建异常"))??;
        books?;
        global
            .join()
            .map_err(|_| anyhow::anyhow!("全局词池构建异常"))?
    })?;
    c.gta_urls = Default::default();
    links::random(s, c, &games)
}

pub fn build(root: &Path, full: bool, report: Option<&Path>) -> Result<()> {
    build_with_imports(root, full, report, &[])
}

fn build_with_imports(
    root: &Path,
    full: bool,
    report: Option<&Path>,
    imports: &[String],
) -> Result<()> {
    let now = Instant::now();
    let mut timer = Timer {
        start: now,
        last: now,
        stages: json!({}),
        peaks: json!({}),
    };
    if let Some(file) = report {
        ensure!(file.is_file(), "找不到校对报告 {}", file.display());
    }
    let mut s = Store::open(root)?;
    s.incremental = !full;
    crate::locations::compact(&s)?;
    // 先固定例句引用再采集输入，避免收据记录压缩前的文件版本。
    crate::example_texts::compact(&s)?;
    review::compact(&s)?;
    let before = inventory(&s)?;
    let mut previous = Value::Null;
    if !full && s.root.join(STATE).try_exists()? {
        let cache = s.json(STATE)?;
        if cache["check"] == hash(&cache["state"].to_string()) {
            previous = cache["state"].clone();
        }
    }
    let mut summary = previous["summary"].clone();
    let dirty = if previous.is_null() {
        None
    } else {
        Some(changes(
            &serde_json::from_value(previous["files"].take())?,
            &before,
        ))
    };
    let mut mode = "rebuild";
    let mut senses = Vec::new();
    timer.mark("inventory");
    if dirty.as_ref().is_some_and(Vec::is_empty) {
        mode = "unchanged";
        if report.is_some() {
            verify(root, report)?;
        }
    } else {
        let mut patched = None;
        if decisions_only(dirty.as_deref()) {
            mode = "review";
            patched = Some(library::read(&s)?);
            timer.mark("readLibrary");
        } else if dirty
            .as_ref()
            .is_some_and(|d| d.len() == 1 && d[0] == SENSES)
        {
            let old = serde_json::from_value(previous["senses"].take())?;
            senses = changes(&old, &signature(&s)?);
            if !senses.is_empty() {
                patched = patch(&s, &old, &senses)?;
                if patched.is_some() {
                    mode = "senses";
                }
            }
        }
        let ((mut c, rows, folders), text) = if let Some((c, rows)) = patched {
            (
                (c, rows, crate::shards::Folders::new()),
                s.folders
                    .get(crate::textpacks::DIR)
                    .context("缺少站内原文")?
                    .clone(),
            )
        } else {
            // 原文只读已同步的数据库和原始定位。新分片在切换清单前对旧页面不可见。
            std::thread::scope(|scope| -> Result<_> {
                let dictionary = scope.spawn(|| collect::dictionary(&s));
                let packs = scope.spawn(|| crate::textpacks::plan_for_import(&s, imports));
                let mut b = collect::Batch::new(&s)?;
                topics::collect(&mut b)?;
                dictionary
                    .join()
                    .map_err(|_| anyhow::anyhow!("例句词典线程异常"))??;
                timer.mark("collect");
                let text = packs
                    .join()
                    .map_err(|_| anyhow::anyhow!("原文打包线程异常"))??;
                timer.mark("textJoin");
                crate::release_workspaces();
                let result = b.finish(&text)?;
                timer.mark("catalogue");
                Ok((result, text))
            })?
        };
        crate::release_workspaces();
        if mode == "rebuild" {
            project(&s, &mut c, &rows)?;
            release::script(&s, false)?;
            c.excluded = Default::default();
        } else if mode == "senses" {
            books::build(&s, &c, &rows)?;
        }
        crate::release_workspaces();
        timer.mark("booksAndLinks");
        let mut s = Store::open(root)?;
        s.incremental = !full;
        s.folders.extend(folders);
        s.folders
            .insert(crate::textpacks::DIR.to_owned(), text.clone());
        let (check, view) = rayon::join(
            || library::verify(&s, &c, &rows),
            || crate::query::Lookup::new(&c, &rows),
        );
        check?;
        summary = json!({"words":rows.len(),"exampleWords":c.rows["examples"].len(),"projects":obj(&c.games)?.keys().collect::<Vec<_>>()});
        let view = view?;
        c.rows.shift_remove("examples");
        timer.mark("verifyLibrary");
        release::publish(&s, text, || {
            let reviewed = validate(&s, c, rows, report, mode == "rebuild")?;
            timer.mark("reviewAndPages");
            Ok(reviewed)
        })?;
        timer.mark("publish");
        view.warm(&Store::open(root)?)?;
        receipt(&s, &before, &summary)?;
    }
    timer.mark("receipt");
    let metrics = json!({"builtMillis":SystemTime::now().duration_since(UNIX_EPOCH)?.as_millis(),"full":full,"durationMillis":timer.start.elapsed().as_millis(),"peakBytes":memory(),"words":summary["words"],"exampleWords":summary["exampleWords"],"projects":summary["projects"],"mode":mode,"engine":"rust","changed":dirty.as_ref().map(Vec::len),"changedSenses":senses,"stages":timer.stages,"cumulativePeakBytes":timer.peaks});
    let dir = s.root.join(".local-game-inputs/metrics");
    fs::create_dir_all(&dir)?;
    let mut file = fs::OpenOptions::new()
        .create(true)
        .append(true)
        .open(dir.join("builds.jsonl"))?;
    writeln!(file, "{metrics}")?;
    file.flush()?;
    println!("{metrics}");
    Ok(())
}
#[test]
fn only_decisions_reuse_the_verified_library() {
    let file = review::DECISIONS.to_string();
    assert!(decisions_only(Some(std::slice::from_ref(&file))));
    let shard = format!("shared/word-review-decisions/{}.json", "a".repeat(64));
    assert!(decisions_only(Some(&[file.clone(), shard])));
    assert!(!decisions_only(None));
    assert!(!decisions_only(Some(&[])));
    for other in [
        SENSES,
        "games/fieldbook/example-texts.json",
        ".engine",
        review_history::FILE,
        "shared/words.js",
        "shared/word-review-decisions/unknown.json",
    ] {
        assert!(!decisions_only(Some(&[other.into()])));
        assert!(!decisions_only(Some(&[file.clone(), other.into()])));
    }
}
#[cfg(test)]
mod refresh_tests;

// 按作品重建不能传入部分定位，否则会漏掉新增的原文和词条关联。
fn refresh_edits(
    s: &Store,
    projects: &[String],
    mut sources: Vec<String>,
    revisions: Option<&str>,
    gta_notes: Option<&str>,
    apply: bool,
) -> Result<Vec<String>> {
    let by_source = !sources.is_empty();
    ensure!(
        projects.is_empty() || !by_source,
        "不能同时指定作品和原文定位"
    );
    let notes = if let Some(path) = gta_notes {
        ensure!(
            projects.is_empty() || projects.iter().any(|id| id == "gta"),
            "按作品同步 GTA 校注须指定 gta"
        );
        let raw = review::local_input(s, Path::new(path))?;
        let (ids, notes) = crate::gta_index::prepare_notes(s, &raw, apply, sources)?;
        sources = if projects.is_empty() { ids } else { Vec::new() };
        Some(notes)
    } else {
        None
    };
    crate::sync::targets(s, projects, false, &sources)?;
    if by_source && (revisions.is_some() || notes.is_some()) {
        crate::corpus::snapshot(&s.root, |db, state| {
            crate::corpus::sources(db, state, &sources)
        })?;
    }
    // 校注分片已预检，例句也会在首个文件落盘前校验全批。两者均可用原计划重试。
    if let Some(path) = revisions {
        let raw = review::local_input(s, Path::new(path))?;
        crate::example_texts::revise::run(s, &raw, apply)?;
    }
    if let Some(notes) = notes {
        notes.finish(s)?;
    }
    Ok(sources)
}

pub fn refresh(
    s: Store,
    projects: Vec<String>,
    sources: Vec<String>,
    revisions: Option<&str>,
    gta_notes: Option<&str>,
    apply: bool,
) -> Result<()> {
    let sources = refresh_edits(&s, &projects, sources, revisions, gta_notes, apply)?;
    if !apply {
        return Ok(());
    }
    let root = s.root.clone();
    drop(s);
    let root = root.as_path();
    if revisions.is_some() || gta_notes.is_some() {
        crate::release_workspaces();
    }
    // 导入需要新词库的定位。导入后的记录版本又决定站内原文分片及校对时间。
    build_with_imports(root, false, None, &projects)?;
    crate::release_workspaces();
    crate::sync::import(&Store::open(root)?, projects, false, sources)?;
    crate::release_workspaces();
    build(root, false, None)?;
    crate::release_workspaces();
    verify(root, None)
}
pub fn publish(root: &Path) -> Result<()> {
    let mut s = Store::open(root)?;
    crate::locations::compact(&s)?;
    crate::example_texts::compact(&s)?;
    review::compact(&s)?;
    let text = crate::textpacks::plan(&s)?;
    s.folders
        .insert(crate::textpacks::DIR.to_owned(), text.clone());
    let (c, rows) = library::read(&s)?;
    release::publish(&s, text, || validate(&s, c, rows, None, true))
}
pub fn verify(root: &Path, report: Option<&Path>) -> Result<()> {
    let mut s = Store::open(root)?;
    s.verify = true;
    println!("{}", inventory::audit(&s.root)?);
    let text = crate::textpacks::plan(&s)?;
    let mut b = collect::Batch::new(&s)?;
    topics::collect(&mut b)?;
    collect::dictionary(&s)?;
    let (mut c, rows, _) = b.finish(&text)?;
    project(&s, &mut c, &rows)?;
    library::verify(&s, &c, &rows)?;
    let words = rows.len();
    let examples = c.rows["examples"].len();
    let reviewed = validate(&s, c, rows, report, true)?;
    reviewed.write(&s)?;
    let count = reviewed.check_loader(&s.text("shared/words.js")?)?;
    let script = s.text("shared/lookup.js")?;
    ensure!(script == release::bundle(&s)?, "查词脚本与源码不一致");
    release::verify_home(&s)?;
    println!(
        "{}",
        json!({"words":words,"exampleWords":examples,"reviewed":count})
    );
    Ok(())
}

// 两个只读分支共享分片版本。校对释放目录后再展开原文，两个分支都成功才写分页。
fn validate(
    s: &Store,
    c: Collections,
    rows: Vec<Value>,
    report: Option<&Path>,
    pages: bool,
) -> Result<review_history::History> {
    let (review, listings) = rayon::join(
        || review::prepare_status(s, &c, &rows, report),
        || pages.then(|| source_listings(s, &rows)).transpose(),
    );
    drop((c, rows));
    let review = review?;
    let Some(listings) = listings? else {
        return review();
    };
    crate::release_workspaces();
    std::thread::scope(|scope| {
        let task = scope.spawn(move || {
            crate::pages::compute(
                &s.root,
                &s.folders,
                listings,
                num(&s.counts["definitions"])?,
                num(&s.counts["sourcePages"])?,
            )
        });
        let reviewed = review();
        let plan = task
            .join()
            .map_err(|_| anyhow::anyhow!("出处计算线程异常"))??;
        let approved = reviewed?;
        plan.stage(&s.root, std::io::stdout().lock(), s.verify, s.incremental)?;
        Ok(approved)
    })
}
fn source_listings(s: &Store, rows: &[Value]) -> Result<crate::pages::Listings> {
    let mut listings = Vec::with_capacity(rows.len());
    for r in rows {
        let word = string(&r[0])?;
        let mut members = Vec::new();
        let mut ink = false;
        for m in arr(&r[3])? {
            let id = string(&m[0])?;
            if id == "gta" || s.profiles[id]["fieldbookNotes"] == true {
                members.push((id.to_owned(), m[5].as_str().unwrap_or(word).to_owned()));
            }
            ink |= s.profiles[id]["localSource"] == "ink";
        }
        listings.push((crate::spelling(word), members, ink));
    }
    Ok(listings)
}
// endregion
#[cfg(windows)]
fn memory() -> usize {
    use windows_sys::Win32::System::{
        ProcessStatus::{K32GetProcessMemoryInfo, PROCESS_MEMORY_COUNTERS},
        Threading::GetCurrentProcess,
    };
    let mut data = PROCESS_MEMORY_COUNTERS::default();
    // SAFETY: 当前进程的伪句柄始终有效，缓冲区长度与结构一致。
    unsafe {
        K32GetProcessMemoryInfo(
            GetCurrentProcess(),
            &mut data,
            size_of::<PROCESS_MEMORY_COUNTERS>() as u32,
        );
    }
    data.PeakWorkingSetSize
}
#[cfg(not(windows))]
fn memory() -> usize {
    0
}
