//! 从速查发布数据和校对历史派生本地索引。命中快照时只读索引，不展开词典、例句或原文。
use crate::{
    collect::hash,
    definitions,
    publish::under,
    review_history::{self, History},
    spelling,
    store::{num, read, string},
};
use anyhow::{Context, Result, ensure};
use clap::ValueEnum;
use rusqlite::{
    Connection, OptionalExtension, TransactionBehavior, params, params_from_iter,
    types::Value as Param,
};
use serde_json::{Value, json, value::RawValue};
use std::{
    collections::BTreeMap,
    fs,
    io::{self, Write},
    path::Path,
};

const GLOBAL: &str = "shared/lookup-global.js";
const CACHE: &str = ".local-game-inputs/build-cache/review-list.sqlite3";

#[derive(Clone, Copy, PartialEq, Eq, ValueEnum)]
enum Status {
    All = 1,
    Pending,
    Reviewed,
    History,
}

#[derive(Clone, Copy, ValueEnum)]
enum Sort {
    Frequency = 1,
    Oldest,
    Newest,
    Word,
}

#[derive(clap::Args)]
pub struct Args {
    /// 精确词形，省略时查询全部词形
    word: Option<String>,
    /// 当前全部、待校对、已通过或历次通过（含已失效的版本）
    #[arg(long, value_enum, default_value = "all")]
    status: Status,
    /// 默认词频降序，历史默认时间降序
    #[arg(long, value_enum)]
    sort: Option<Sort>,
    /// 当前全站游戏词频下限（含）
    #[arg(long, value_parser = clap::value_parser!(i64).range(0..))]
    min_frequency: Option<i64>,
    /// 当前全站游戏词频上限（含）
    #[arg(long, value_parser = clap::value_parser!(i64).range(0..))]
    max_frequency: Option<i64>,
    /// 通过时间下限（Unix 秒，含）
    #[arg(long, value_parser = clap::value_parser!(i64).range(0..))]
    since: Option<i64>,
    /// 通过时间上限（Unix 秒，不含）
    #[arg(long, value_parser = clap::value_parser!(i64).range(1..))]
    before: Option<i64>,
    #[arg(long, default_value_t = 50, value_parser = clap::value_parser!(i64).range(1..))]
    limit: i64,
    #[arg(long, default_value_t = 0, value_parser = clap::value_parser!(i64).range(0..))]
    offset: i64,
}

// region:Snapshot
fn frequencies(text: &str) -> Result<BTreeMap<String, i64>> {
    let data = definitions::payload(text)?;
    let sections: Vec<Vec<&RawValue>> = serde_json::from_str(&data)?;
    let mut terms = BTreeMap::new();
    for section in sections {
        ensure!(section.len() >= 2, "全站候选分组不完整");
        let id: String = serde_json::from_str(section[0].get())?;
        let rows: Vec<Vec<Value>> = serde_json::from_str(section[1].get())?;
        for row in rows {
            let word = spelling(string(row.first().context("候选缺少词形")?)?);
            ensure!(!word.is_empty(), "候选词形为空");
            // 游戏候选已跨作品归并，其余专题和例句不重复加频次。
            if id == "games" {
                let count = num(row.get(1).context("游戏候选缺少词频")?)?;
                terms.insert(word, i64::try_from(count)?);
            } else {
                terms.entry(word).or_insert(0);
            }
        }
    }
    ensure!(!terms.is_empty(), "全站候选为空");
    Ok(terms)
}

fn populate(db: &Connection, global: &str, history: &History) -> Result<()> {
    let mut terms = frequencies(global)?;
    db.execute_batch(
        "DROP TABLE IF EXISTS entries;
         CREATE TABLE entries (
            word TEXT NOT NULL, revision INTEGER NOT NULL, frequency INTEGER NOT NULL,
            reviewed_at INTEGER NOT NULL, is_current INTEGER NOT NULL, proof TEXT,
            PRIMARY KEY(word, revision)
         ) WITHOUT ROWID;",
    )?;
    {
        let mut insert = db.prepare("INSERT INTO entries VALUES (?,?,?,?,?,?)")?;
        for (word, record) in &history.words {
            let frequency = terms.get(word).copied().unwrap_or(0);
            if record.reviewed_at > 0 {
                // 相关组合也可能提供通过凭证，即使该词本身不再是独立候选。
                terms.remove(word);
            }
            for (i, event) in record.versions.iter().enumerate() {
                let revision = i.checked_add(1).context("校对版本溢出")?;
                let current = record.reviewed_at > 0 && revision == record.versions.len();
                insert.execute(params![
                    word,
                    i64::try_from(revision)?,
                    frequency,
                    event.reviewed_at,
                    current,
                    event.proof
                ])?;
            }
        }
        for (word, frequency) in terms {
            insert.execute(params![word, 0, frequency, 0, true, Option::<&str>::None])?;
        }
    }
    db.execute_batch(
        "CREATE INDEX current_frequency ON entries(frequency DESC, word, revision DESC) WHERE is_current=1;
         CREATE INDEX pending_frequency ON entries(frequency DESC, word, revision DESC) WHERE reviewed_at=0;
         CREATE INDEX approved_frequency ON entries(frequency DESC, word, revision DESC) WHERE reviewed_at>0;
         CREATE INDEX approved_time ON entries(reviewed_at, frequency DESC, word, revision) WHERE reviewed_at>0;
         CREATE INDEX newest_time ON entries(reviewed_at DESC, frequency DESC, word, revision DESC) WHERE reviewed_at>0;"
    )?;
    Ok(())
}

fn snapshot(root: &Path) -> Result<(String, String, String)> {
    let global = read(&under(root, GLOBAL)?)?;
    let raw = read(&under(root, review_history::FILE)?)?;
    let loader = read(&under(root, "shared/words.js")?)?;
    Ok((global, raw, loader))
}

fn database(root: &Path) -> Result<Connection> {
    let path = root.join(CACHE);
    let parent = path.parent().context("缺少缓存目录")?;
    fs::create_dir_all(parent)?;
    ensure!(parent.canonicalize()?.starts_with(root), "校对缓存目录越界");
    if path.try_exists()? {
        ensure!(
            fs::symlink_metadata(&path)?.is_file(),
            "校对缓存不是普通文件"
        );
    }
    let db = Connection::open(path)?;
    db.execute_batch(
        "CREATE TABLE IF NOT EXISTS snapshot (id INTEGER PRIMARY KEY, version TEXT NOT NULL)",
    )?;
    Ok(db)
}

fn cached(db: &Connection, version: &str) -> Result<bool> {
    Ok(db
        .query_row("SELECT version FROM snapshot WHERE id=1", [], |r| {
            r.get::<_, String>(0)
        })
        .optional()?
        .as_deref()
        == Some(version))
}
// endregion

// region:Search
impl Args {
    fn validate(&self) -> Result<()> {
        ensure!(
            !self.word.as_deref().is_some_and(|s| spelling(s).is_empty()),
            "词形不能为空"
        );
        ensure!(
            !matches!((self.min_frequency, self.max_frequency), (Some(lo),Some(hi)) if lo > hi),
            "词频区间无效"
        );
        ensure!(
            !matches!((self.since, self.before), (Some(lo),Some(hi)) if lo >= hi),
            "通过时间区间无效"
        );
        ensure!(
            self.status != Status::Pending || (self.since.is_none() && self.before.is_none()),
            "待校对词没有通过时间"
        );
        Ok(())
    }

    fn search(&self, db: &Connection, mut output: impl Write) -> Result<()> {
        let history = self.status == Status::History;
        let mut clauses = vec![match self.status {
            Status::All => "is_current=1",
            Status::Pending => "reviewed_at=0",
            Status::Reviewed => "is_current=1 AND reviewed_at>0",
            Status::History => "reviewed_at>0",
        }];
        let mut values = Vec::<Param>::new();
        if let Some(word) = &self.word {
            clauses.push("word=?");
            values.push(spelling(word).into());
        }
        if self.status == Status::All && (self.since.is_some() || self.before.is_some()) {
            clauses.push("reviewed_at>0");
        }
        for (condition, value) in [
            ("frequency>=?", self.min_frequency),
            ("frequency<=?", self.max_frequency),
            ("reviewed_at>=?", self.since),
            ("reviewed_at<?", self.before),
        ] {
            if let Some(v) = value {
                clauses.push(condition);
                values.push(v.into());
            }
        }
        let default = if history {
            Sort::Newest
        } else {
            Sort::Frequency
        };
        let order = match self.sort.unwrap_or(default) {
            Sort::Frequency => "frequency DESC, word, revision DESC",
            Sort::Oldest => "reviewed_at, frequency DESC, word, revision",
            Sort::Newest => "reviewed_at DESC, frequency DESC, word, revision DESC",
            Sort::Word => "word, revision",
        };
        let sql = format!(
            "SELECT word,frequency,reviewed_at,revision,is_current,proof FROM entries
             WHERE {} ORDER BY {order} LIMIT ? OFFSET ?",
            clauses.join(" AND ")
        );
        values.extend([self.limit.into(), self.offset.into()]);
        let mut statement = db.prepare(&sql)?;
        let mut rows = statement.query(params_from_iter(values))?;
        write!(output, "[")?;
        let mut first = true;
        while let Some(row) = rows.next()? {
            let mut item = json!({"word":row.get::<_,String>(0)?, "frequency":row.get::<_,i64>(1)?, "reviewedAt":row.get::<_,i64>(2)?});
            if history {
                item["revision"] = json!(row.get::<_, i64>(3)?);
                item["current"] = json!(row.get::<_, bool>(4)?);
                item["proof"] = json!(row.get::<_, String>(5)?);
            }
            if !first {
                write!(output, ",")?;
            }
            write!(output, "\n  {item}")?;
            first = false;
        }
        writeln!(output, "{}]", if first { "" } else { "\n" })?;
        output.flush()?;
        Ok(())
    }
}

fn query(root: &Path, args: &Args, output: impl Write) -> Result<()> {
    args.validate()?;
    let root = root.canonicalize()?;
    let (global, raw, loader) = snapshot(&root)?;
    let version = format!("1:{}:{}:{}", hash(&global), hash(&raw), hash(&loader));
    let mut db = database(&root)?;
    let tx = db.transaction()?;
    if cached(&tx, &version)? {
        return args.search(&tx, output);
    }
    // 并行冷启动先释放读锁，再串行刷新。已由另一进程更新时直接复用。
    tx.commit()?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    if !cached(&tx, &version)? {
        let history = History::parse(&raw)?;
        history.check_loader(&loader)?;
        populate(&tx, &global, &history)?;
        tx.execute("INSERT OR REPLACE INTO snapshot VALUES(1,?)", [version])?;
        ensure!(
            snapshot(&root)? == (global, raw, loader),
            "校对索引输入变化，请重试"
        );
    }
    args.search(&tx, output)?;
    tx.commit()?;
    Ok(())
}

pub fn run(root: &Path, args: Args) -> Result<()> {
    query(root, &args, io::BufWriter::new(io::stdout().lock()))
}
// endregion

#[cfg(test)]
mod tests {
    use super::*;
    use clap::Parser;

    fn fixture() -> Result<Connection> {
        let db = Connection::open_in_memory()?;
        let global = definitions::encode(
            r#"[["atlas",[["Test"],["Other"]]],["games",[["test",8],["beta",7],["gamma",7],["once",9],["more",3]],[]],["examples",[["TEST"],["only"]]]]"#,
        )?;
        let event = |time| json!({"reviewedAt": time, "proof":hash("ok")});
        let raw = json!({"version":1, "words":{
            "test":{"reviewedAt":30, "versions":[event(10),event(30),event(30)]},
            "more":{"reviewedAt":20, "versions":[event(20)]},
            "once":{"reviewedAt":0, "versions":[event(15)]},
            "gone":{"reviewedAt":0, "versions":[event(5)]}
        }});
        populate(&db, &global, &History::parse(&raw.to_string())?)?;
        Ok(db)
    }

    fn arguments(flags: &str) -> Result<Args> {
        let cli = crate::Cli::try_parse_from(
            "daily review list"
                .split_whitespace()
                .chain(flags.split_whitespace()),
        )?;
        let crate::Action::Review {
            action: crate::Review::List(args),
        } = cli.action
        else {
            anyhow::bail!("不是校对查询");
        };
        args.validate()?;
        Ok(args)
    }

    fn list(db: &Connection, flags: &str) -> Result<Vec<Value>> {
        let mut out = Vec::new();
        arguments(flags)?.search(db, &mut out)?;
        Ok(serde_json::from_slice(&out)?)
    }

    #[test]
    fn refreshes_cache_for_changed_counts_and_history() -> Result<()> {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local-game-inputs");
        fs::create_dir_all(&base)?;
        let dir = tempfile::tempdir_in(base)?;
        let root = dir.path();
        fs::create_dir(root.join("shared"))?;
        let lookup = |n| definitions::encode(&json!([["games", [["one", n]], []]]).to_string());
        let loader = |words| format!("const reviewedWords = new Set({words});\n");
        let search = || -> Result<Value> {
            let mut out = Vec::new();
            query(root, &arguments("one")?, &mut out)?;
            Ok(serde_json::from_slice(&out)?)
        };
        fs::write(root.join(GLOBAL), lookup(1)?)?;
        fs::write(root.join("shared/words.js"), loader("[]"))?;
        fs::write(
            root.join(review_history::FILE),
            r#"{"version":1,"words":{}}"#,
        )?;
        let initial = search()?;
        assert_eq!(initial[0]["reviewedAt"], 0);
        assert_eq!(initial, search()?);
        fs::write(root.join(GLOBAL), lookup(7)?)?;
        assert_eq!(search()?[0]["frequency"], 7);
        let data = json!({"version":1,"words":{"one":{"reviewedAt":10,"versions":[{"reviewedAt":10,"proof":hash("one")}]}}});
        fs::write(root.join(review_history::FILE), data.to_string())?;
        assert!(search().is_err());
        fs::write(root.join("shared/words.js"), loader(r#"["one"]"#))?;
        assert_eq!(search()?[0]["reviewedAt"], 10);
        fs::write(root.join(GLOBAL), "broken")?;
        assert!(search().is_err());
        fs::write(root.join(GLOBAL), lookup(7)?)?;
        assert_eq!(search()?[0]["reviewedAt"], 10);
        Ok(())
    }

    #[test]
    fn pending_frequency_paging_and_exact_lookup() -> Result<()> {
        let db = fixture()?;
        assert_eq!(list(&db, "")?.len(), 7);
        assert_eq!(
            list(
                &db,
                "--status pending --min-frequency 7 --max-frequency 9 --limit 2"
            )?,
            [
                json!({"word":"once","frequency":9,"reviewedAt":0}),
                json!({"word":"beta","frequency":7,"reviewedAt":0})
            ]
        );
        assert_eq!(
            list(&db, "--status pending --min-frequency 7 --offset 2")?[0]["word"],
            "gamma"
        );
        assert_eq!(list(&db, "--status pending --max-frequency 0")?.len(), 2);
        assert_eq!(
            list(&db, "TEST")?,
            [json!({"word":"test","frequency":8,"reviewedAt":30})]
        );
        assert!(list(&db, "test --status pending")?.is_empty());
        assert!(list(&db, "--min-frequency 10 --max-frequency 9").is_err());
        assert!(list(&db, "--since 30 --before 30").is_err());
        assert!(list(&db, "--status pending --before 10").is_err());
        assert!(list(&db, "--limit 0").is_err());
        Ok(())
    }

    #[test]
    fn searches_history_even_after_reopening() -> Result<()> {
        let db = fixture()?;
        assert_eq!(
            list(&db, "--status reviewed --sort oldest")?[0]["word"],
            "more"
        );
        assert_eq!(
            list(&db, "--status reviewed --sort newest")?[0]["word"],
            "test"
        );
        let events = list(
            &db,
            "--status history --since 10 --before 30 --min-frequency 8 --sort oldest",
        )?;
        assert_eq!(events.len(), 2);
        assert_eq!(events[0]["reviewedAt"], 10);
        assert_eq!(events[1]["word"], "once");
        assert_eq!(events[1]["current"], false);
        let versions = list(&db, "TEST --status history")?;
        assert_eq!(versions.len(), 3);
        assert_eq!(versions[0]["revision"], 3);
        assert_eq!(versions[0]["current"], true);
        assert_eq!(versions[1]["current"], false);
        assert!(list(&db, "gone")?.is_empty());
        assert_eq!(list(&db, "gone --status history")?[0]["reviewedAt"], 5);
        assert_eq!(list(&db, "--before 30")?.len(), 1);
        Ok(())
    }
}
