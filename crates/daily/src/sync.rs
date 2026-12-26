//! 单作流式转换与独立回读。全作先写新库，完整性及反查全部通过后原子切换清单。
use crate::{
    corpus,
    import::{self, Shared},
    library,
    sources::Reader,
    spelling,
    store::*,
};
use anyhow::{Context, Result, ensure};
use rayon::prelude::*;
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{
    collections::{BTreeMap, BTreeSet, HashMap, HashSet},
    fs,
    path::Path,
    time::{Instant, UNIX_EPOCH},
};
const DIR: &str = ".local-game-inputs/review-index";

fn walk(
    s: &Store,
    project: &str,
    rows: &[Value],
    mut selected: Option<HashSet<String>>,
    mut consume: impl FnMut(&str, &Value, &Value, Vec<Shared>) -> Result<()>,
) -> Result<usize> {
    let mut entries = HashMap::new();
    for r in rows {
        if let Some(m) = arr(&r[3])?.iter().find(|m| m[0] == project) {
            let key = spelling(string(&r[0])?);
            if selected.as_mut().is_none_or(|set| set.remove(&key)) {
                entries.insert(key, (r, m));
            }
        }
    }
    ensure!(
        selected.as_ref().is_none_or(|set| set.is_empty()),
        "原文关联已变化，请全作同步"
    );
    let total = entries.len();
    ensure!(total > 0, "没有待转换词条 {project}");
    let mut reader = Reader::open(s, project)?;
    if selected.is_some() {
        reader.select(s, project, entries.values().copied(), std::iter::empty())?;
    }
    let parts = num(&s.counts["definitions"])?;
    ensure!(parts > 0, "缺少词典分片");
    let mut needed = vec![false; parts];
    for key in entries.keys() {
        needed[crate::shards::bucket(key, parts)] = true;
    }
    for (i, needed) in needed.into_iter().enumerate() {
        if !needed {
            continue;
        }
        let chunk = s.load(&format!("{DEF}/{i}.js"))?;
        let mut pending = Vec::new();
        for (key, def) in obj(&chunk)? {
            if let Some((r, m)) = entries.remove(key) {
                if reader.independent_ink() {
                    pending.push((key, r, m, def));
                    continue;
                }
                let sources = reader
                    .resolve(s, r, m, def)
                    .with_context(|| format!("{project}/{key}"))?;
                consume(key, r, m, sources)?;
            }
        }
        // 只并行读取独立原文。限制在当前分片内，按原词序向同一个事务提交结果。
        for group in pending.chunks(8) {
            let loaded = group
                .par_iter()
                .map(|&(key, game, member, def)| {
                    reader
                        .resolve_ink(s, game, member, def)
                        .with_context(|| format!("{project}/{key}"))
                })
                .collect::<Vec<_>>();
            for (&(key, game, member, _), sources) in group.iter().zip(loaded) {
                consume(key, game, member, sources?)?;
            }
        }
    }
    ensure!(entries.is_empty(), "词库缺少详情 {project}");
    Ok(total)
}

// region:Audit
struct Verified {
    record: i64,
    digest: [u8; 32],
    live: std::sync::Weak<import::Source>,
    translated: bool,
}

// 只在同一只读事务内复用核对结果。每个关联仍核对位置、记录键和源内容。
fn verify_link(
    read: &mut rusqlite::Statement<'_>,
    seen: &mut HashMap<String, Verified>,
    project: &str,
    src: &Shared,
    record: i64,
) -> Result<bool> {
    let key = &src.0;
    if let Some(prev) = seen.get(key) {
        ensure!(prev.record == record, "记录键不一致");
        // 弱引用在检查期间保留分配标识，不会把已回收的地址误作同一条原文。
        ensure!(
            prev.live.as_ptr() == Shared::as_ptr(src)
                || prev.digest == import::version(project, src)?,
            "原文版本冲突"
        );
        return Ok(prev.translated);
    }
    let digest = import::version(project, src)?;
    let mut rows = read.query((record, project))?;
    let r = rows.next()?.context("记录不存在或作品不符")?;
    ensure!(
        r.get_ref(0)?.as_str()? == *key
            && r.get::<_, [u8; 32]>(1)? == digest
            && r.get_ref(2)?.as_str()? == src.1
            && r.get_ref(3)?.as_str()? == src.2
            && r.get_ref(4)?.as_str()? == src.3
            && r.get_ref(5)?.as_str()? == src.4
            && r.get_ref(6)?.as_str()? == serde_json::to_string(&src.5)?,
        "记录正文或版本不一致"
    );
    let translated = crate::sources::full_translation(
        &src.3,
        &src.2,
        src.5.as_ref().map(|n| (n[0].as_str(), n[1].as_str())),
    );
    let live = if Shared::strong_count(src) > 1 {
        Shared::downgrade(src)
    } else {
        std::sync::Weak::new()
    };
    seen.insert(
        key.clone(),
        Verified {
            record,
            digest,
            live,
            translated,
        },
    );
    Ok(translated)
}

const READ_RECORD: &str =
    "SELECT id,version,en,zh,label,place,note FROM records WHERE record=? AND project=?";

fn compare(
    s: &Store,
    db: &Connection,
    project: &str,
    rows: &[Value],
    published: &HashSet<String>,
) -> Result<Value> {
    let start = Instant::now();
    let mut saved=db.prepare("SELECT member,ipa,senses,frequency,source_count FROM members JOIN terms USING(term) WHERE project=? AND word=?")?;
    let mut read =
        db.prepare("SELECT position,record FROM occurrences WHERE member=? ORDER BY position")?;
    let mut content = db.prepare(READ_RECORD)?;
    let mut links = 0usize;
    let mut seen = HashMap::new();
    let words = walk(s, project, rows, None, |word, game, m, sources| {
        let member = saved.query_row([project, word], |r| {
            Ok((
                r.get::<_, i64>(0)?,
                r.get::<_, String>(1)?,
                r.get::<_, String>(2)?,
                r.get::<_, Option<i64>>(3)?,
                r.get::<_, i64>(4)?,
            ))
        })?;
        ensure!(
            game[1] == member.1
                && serde_json::to_string(&game[2])? == member.2
                && m[1].as_i64() == member.3
                && member.4 == sources.len() as i64,
            "词条不一致 {project}/{word}"
        );
        let mut records = read.query([member.0])?;
        let mut unique = HashMap::new();
        let approved = published.contains(word);
        for src in &sources {
            let position = unique.len();
            if let Some(prev) = unique.insert(&src.0, src) {
                ensure!(prev == src, "重复记录内容不一致 {project}/{word}/{}", src.0);
                continue;
            }
            let key = &src.0;
            let r = records
                .next()?
                .with_context(|| format!("缺少关联 {project}/{word} {key}"))?;
            ensure!(
                r.get::<_, i64>(0)? == i64::try_from(position)?,
                "关联顺序错误 {project}/{word}/{key}"
            );
            let translated = verify_link(&mut content, &mut seen, project, src, r.get(1)?)
                .with_context(|| format!("原文或关联不一致 {project}/{word} {key}"))?;
            ensure!(
                !approved || translated,
                "已置灰词条缺少完整中文 {project}/{word}/{key}"
            );
            links += 1;
        }
        ensure!(records.next()?.is_none(), "多余关联 {project}/{word}");
        Ok(())
    })?;
    let count = db.query_row(
        "SELECT count(*) FROM members WHERE project=?",
        [project],
        |r| r.get::<_, i64>(0),
    )?;
    ensure!(count == words as i64, "存在多余词条 {project}");
    let missing = seen.values().filter(|v| !v.translated).count();
    let report = json!({"project":project,"words":words,"records":seen.len(),"links":links,"matched":links,"nonBilingual":missing,"complete":true,"elapsedMillis":start.elapsed().as_millis()});
    eprintln!("{report}");
    Ok(report)
}
fn audit_db(
    s: &Store,
    db: &Connection,
    snapshot: &library::Snapshot,
    rows: &[Value],
) -> Result<Value> {
    let history = crate::review_history::History::parse(&s.text(crate::review_history::FILE)?)?;
    history.check_loader(&s.text("shared/words.js")?)?;
    let published = history.active().into_iter().map(str::to_owned).collect();
    let mut results = Vec::new();
    for project in obj(&s.profiles)?.keys().filter(|k| s.active(k)) {
        results.push(compare(s, db, project, rows, &published)?);
        // 归还各线程在本作解码时使用的内存，避免与下一作的快照叠加。
        crate::release_workspaces();
    }
    snapshot.verify(&Store::open(&s.root)?)?;
    Ok(json!({"version":snapshot.version,"results":results}))
}
pub fn audit(s: &Store) -> Result<()> {
    let (snapshot, rows) = library::catalogue(s)?;
    eprintln!("审核快照 {}", snapshot.version);
    println!(
        "{}",
        corpus::snapshot(&s.root, |db, _| audit_db(s, db, &snapshot, &rows))?
    );
    Ok(())
}

// endregion
// region:Import
fn current(s: &Store) -> Result<String> {
    let path = format!("{DIR}/originals-current.json");
    if !s.root.join(&path).try_exists()? {
        return Ok("originals-v2.sqlite3".into());
    }
    let name = string(&s.json(&path)?["database"])?.to_owned();
    ensure!(
        corpus::valid_name(&name) && s.root.join(DIR).join(&name).is_file(),
        "语料库清单异常"
    );
    Ok(name)
}
// SQLite 首次只读打开 WAL 库也可能创建空日志。构建收据和原文校验必须使用同一份输入清单。
pub fn database_inputs(s: &Store) -> Result<BTreeMap<String, String>> {
    database_files(&s.root, &format!("{DIR}/{}", current(s)?))
}

fn database_files(root: &Path, db: &str) -> Result<BTreeMap<String, String>> {
    let mut files = BTreeMap::new();
    for name in [db.to_owned(), format!("{db}-wal")] {
        if !root.join(&name).try_exists()? {
            if name == db {
                break;
            }
            continue;
        }
        let meta = fs::metadata(crate::publish::under(root, &name)?)?;
        ensure!(meta.is_file(), "语料文件异常 {name}");
        if name != db && meta.len() == 0 {
            continue;
        }
        let time = meta.modified()?.duration_since(UNIX_EPOCH)?.as_nanos();
        files.insert(name, format!("{time}:{}", meta.len()));
    }
    Ok(files)
}

pub fn targets(
    s: &Store,
    projects: &[String],
    all: bool,
    sources: &[String],
) -> Result<BTreeSet<String>> {
    let mut ids = projects.iter().cloned().collect::<BTreeSet<_>>();
    if all {
        ids.extend(obj(&s.profiles)?.keys().filter(|k| s.active(k)).cloned());
    }
    for src in sources {
        ids.insert(
            src.split_once('#')
                .filter(|(_, id)| !id.is_empty())
                .context("使用 作品#记录ID")?
                .0
                .into(),
        );
    }
    ensure!(
        !ids.is_empty()
            && ids
                .iter()
                .all(|id| s.active(id) && s.profiles.get(id).is_some()),
        "请指定有效作品"
    );
    Ok(ids)
}
// 原文定位只能反查该句引用的词。一次校订也可能单独改了同作其他词的共享义项或音标。
// 只检查本次涉及的作品。共享词只需随一个作品回读，仍走正常的原文、归属和版本校验。
fn include_changed_heads(
    db: &Connection,
    rows: &[Value],
    selections: &mut BTreeMap<String, HashSet<String>>,
) -> Result<Vec<String>> {
    let mut pending = HashMap::new();
    for row in rows {
        let mut owner = None;
        let key = spelling(string(&row[0])?);
        for m in arr(&row[3])? {
            let id = string(&m[0])?;
            if let Some(words) = selections.get(id) {
                if words.contains(&key) {
                    owner = None;
                    break;
                }
                owner.get_or_insert(id);
            }
        }
        if let Some(id) = owner {
            pending.insert(key, (id, row));
        }
    }
    let mut changed = Vec::new();
    let mut statement = db.prepare("SELECT word,ipa,senses FROM terms")?;
    let mut saved = statement.query([])?;
    while let Some(r) = saved.next()? {
        let key = r.get_ref(0)?.as_str()?;
        if let Some((id, row)) = pending.get(key)
            && (r.get_ref(1)?.as_str()? != string(&row[1])?
                || r.get_ref(2)?.as_str()? != serde_json::to_string(&row[2])?)
        {
            selections
                .get_mut(*id)
                .context("词条归属缺失")?
                .insert(key.to_owned());
            changed.push(key.to_owned());
        }
    }
    Ok(changed)
}
pub fn import(s: &Store, projects: Vec<String>, all: bool, sources: Vec<String>) -> Result<()> {
    let ids = targets(s, &projects, all, &sources)?;
    let (snapshot, mut rows) = library::catalogue(s)?;
    let version = &snapshot.version;
    let mut selections = BTreeMap::<String, HashSet<String>>::new();
    if !sources.is_empty() {
        // 在同一个只读快照里预检所有定位，避免前一作提交后才发现后一作的编号无效。
        corpus::snapshot(&s.root, |db, state| {
            for id in &ids {
                let keys = sources
                    .iter()
                    .filter(|k| k.split_once('#').is_some_and(|v| v.0 == id))
                    .cloned()
                    .collect::<Vec<_>>();
                selections.insert(
                    id.clone(),
                    serde_json::from_value(corpus::sources(db, state, &keys)?)?,
                );
            }
            let changed = include_changed_heads(db, &rows, &mut selections)?;
            if !changed.is_empty() {
                eprintln!(
                    "补同步已变更的词头 {} 个 {:?}",
                    changed.len(),
                    &changed[..changed.len().min(20)]
                );
            }
            Ok(Value::Null)
        })?;
        // 目录及归属已经完整校验。释放本次不会使用的词条，提交前仍重新读取全站版本。
        let wanted = selections.values().flatten().collect::<HashSet<_>>();
        rows.retain(|r| {
            r[0].as_str()
                .is_none_or(|name| wanted.contains(&spelling(name)))
        });
        crate::release_workspaces();
    }
    fs::create_dir_all(s.root.join(DIR))?;
    let base = crate::publish::under(&s.root, DIR)?;
    let old = current(s)?;
    let mut tmp = None;
    let database = if all {
        let id = crate::collect::hash(&format!(
            "{}-{:?}",
            std::process::id(),
            std::time::SystemTime::now()
        ));
        let name = format!("originals-{}.sqlite3", &id[..36]);
        let path = base.join(&name);
        fs::File::create_new(&path)?;
        tmp = Some(tempfile::TempPath::try_from_path(path.clone())?);
        if obj(&s.inactive)?.values().any(|v| v == "hidden") && base.join(&old).is_file() {
            let source =
                Connection::open_with_flags(base.join(&old), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
            source.backup("main", &path, None::<fn(rusqlite::backup::Progress)>)?;
        }
        name
    } else {
        old.clone()
    };
    for id in ids {
        let start = Instant::now();
        let selected = if sources.is_empty() {
            None
        } else {
            Some(selections.remove(&id).context("缺少待更新词条")?)
        };
        let mut stream = import::Stream::start(
            &s.root,
            &id,
            &database,
            snapshot.clone(),
            selected.is_some(),
        )?;
        let words = walk(s, &id, &rows, selected, |key, game, m, records| {
            stream.push(key, string(&game[1])?, &game[2], &m[1], records)
        })?;
        crate::release_workspaces();
        let mut stats = stream.commit(words, version)?;
        stats["elapsedMillis"] = json!(start.elapsed().as_millis());
        println!("{stats}");
    }
    if let Some(path) = tmp {
        let db = Connection::open(base.join(&database))?;
        let report = audit_db(s, &db, &snapshot, &rows)?;
        ensure!(
            db.query_row("PRAGMA quick_check", [], |r| r.get::<_, String>(0))? == "ok"
                && db
                    .prepare("PRAGMA foreign_key_check")?
                    .query([])?
                    .next()?
                    .is_none(),
            "语料库完整性校验失败"
        );
        drop(db);
        let new = path.keep()?;
        if let Err(e) = s.write(
            &format!("{DIR}/originals-current.json"),
            &format!("{}\n", json!({"database":database,"version":version})),
        ) {
            fs::remove_file(new)?;
            return Err(e);
        }
        println!("{report}");
        if corpus::valid_name(&old)
            && old != database
            && current(s)? == database
            && base.join(&old).try_exists()?
            && fs::symlink_metadata(base.join(&old))?.is_file()
            && !["-wal", "-shm", "-journal"]
                .iter()
                .any(|suffix| base.join(format!("{old}{suffix}")).exists())
            && let Err(e) = fs::remove_file(base.join(&old))
        {
            eprintln!("旧快照仍在使用 {e}");
        }
    }
    Ok(())
}
// endregion

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn source_refresh_includes_only_changed_heads_in_requested_games() -> Result<()> {
        let db = Connection::open_in_memory()?;
        db.execute_batch(
            "CREATE TABLE terms(word TEXT PRIMARY KEY, ipa TEXT, senses TEXT);
            INSERT INTO terms VALUES('track road','x','[]'),('scrolls','x','[]'),
            ('outside','x','[]'),('already','x','[]'),('unchanged','x','[]');",
        )?;
        let rows = vec![
            json!(["Track Road", "x", [[["a"], "小路"]], [["a"], ["b"]]]),
            json!(["scrolls", "y", [], [["b"]]]),
            json!(["outside", "y", [], [["c"]]]),
            json!(["already", "y", [], [["a"], ["b"]]]),
            json!(["unchanged", "x", [], [["b"]]]),
            json!(["not imported", "x", [], [["a"]]]),
        ];
        let mut selected = BTreeMap::from([
            ("a".to_string(), HashSet::new()),
            ("b".to_string(), HashSet::from(["already".to_string()])),
        ]);
        assert_eq!(include_changed_heads(&db, &rows, &mut selected)?.len(), 2);
        assert_eq!(selected["a"], HashSet::from(["track road".to_string()]));
        assert_eq!(
            selected["b"],
            HashSet::from(["scrolls".to_string(), "already".to_string()])
        );
        assert!(include_changed_heads(&db, &rows, &mut selected)?.is_empty());
        Ok(())
    }
    #[test]
    fn repeated_links_recheck_ids_versions_and_translation_state() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let src = Shared::new((
            "a".into(),
            "Hello".into(),
            "你好".into(),
            "本站节译".into(),
            "地点".into(),
            None,
        ));
        let row = json!(["hello", "h", [], 1, 1, [src.as_ref()]]);
        let data = format!("{row}\n{}\n", json!({"words":1,"version":"v"}));
        import::convert(&mut db, "test", "v", false, data.as_bytes())?;
        let tx = db.transaction()?;
        let mut stmt = tx.prepare(READ_RECORD)?;
        let mut seen = HashMap::new();
        let same = src.clone();
        assert!(!verify_link(&mut stmt, &mut seen, "test", &src, 1)?);
        assert!(!verify_link(&mut stmt, &mut seen, "test", &same, 1)?);
        let copy = Shared::new(src.as_ref().clone());
        assert!(!verify_link(&mut stmt, &mut seen, "test", &copy, 1)?);
        assert!(verify_link(&mut stmt, &mut seen, "test", &copy, 2).is_err());
        let mut wrong = copy.as_ref().clone();
        wrong.2 = "译文变化".into();
        assert!(verify_link(&mut stmt, &mut seen, "test", &Shared::new(wrong), 1).is_err());
        assert!(verify_link(&mut stmt, &mut HashMap::new(), "other", &same, 1).is_err());
        assert_eq!(seen.len(), 1);
        Ok(())
    }
    #[test]
    fn empty_wal_does_not_invalidate_database_inputs() -> Result<()> {
        let dir = tempfile::tempdir_in(
            Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local-game-inputs"),
        )?;
        let root = dir.path().canonicalize()?;
        let name = "originals-v2.sqlite3";
        assert!(database_files(&root, name)?.is_empty());
        let path = root.join(name);
        let log = root.join(format!("{name}-wal"));
        fs::write(&path, b"database")?;
        let before = database_files(&root, name)?;
        assert_eq!(before.len(), 1);
        fs::write(&log, b"")?;
        assert_eq!(database_files(&root, name)?, before);
        fs::write(&log, b"pending update")?;
        assert_ne!(database_files(&root, name)?, before);
        fs::write(&log, b"")?;
        assert_eq!(database_files(&root, name)?, before);
        fs::write(&path, b"checkpoint")?;
        assert_ne!(database_files(&root, name)?, before);
        Ok(())
    }
}
