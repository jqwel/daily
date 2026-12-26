//! 与校对工具共用 SQLite 队列，按领取凭号释放。中断只取消等待，写入中先完成当前事务。
use anyhow::{Result, ensure};
use clap::Subcommand;
use rusqlite::{Connection, params};
use serde_json::json;
use std::{
    fs,
    path::Path,
    process::Command,
    sync::atomic::{AtomicBool, Ordering},
    thread,
    time::{Duration, Instant, SystemTime, UNIX_EPOCH},
};

static STOP: AtomicBool = AtomicBool::new(false);
#[derive(Subcommand)]
pub enum Action {
    List,
    Claim {
        task: String,
    },
    Release {
        task: String,
        token: String,
    },
    Run {
        task: String,
        #[arg(long, default_value_t = 60)]
        wait: u32,
        #[arg(last = true, required = true)]
        command: Vec<String>,
    },
}
fn connect(root: &Path) -> Result<Connection> {
    let dir = root.join(".local-game-inputs/goal-claims");
    fs::create_dir_all(&dir)?;
    let db = Connection::open(dir.join("claims.sqlite3"))?;
    db.busy_timeout(Duration::from_secs(5))?;
    db.execute_batch("CREATE TABLE IF NOT EXISTS claims(task TEXT PRIMARY KEY,token TEXT NOT NULL,claimed_at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS claim_waiters(id INTEGER PRIMARY KEY,task TEXT NOT NULL,token TEXT NOT NULL UNIQUE,expires_millis INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS claim_waiters_task ON claim_waiters(task,id);")?;
    Ok(db)
}
fn now() -> Result<i64> {
    Ok(SystemTime::now()
        .duration_since(UNIX_EPOCH)?
        .as_millis()
        .try_into()?)
}
struct Guard<'a> {
    db: &'a Connection,
    task: &'a str,
    token: String,
}
impl Guard<'_> {
    fn release(&self) -> Result<()> {
        self.db
            .execute("DELETE FROM claim_waiters WHERE token=?", [&self.token])?;
        self.db.execute(
            "DELETE FROM claims WHERE task=? AND token=?",
            params![self.task, self.token],
        )?;
        Ok(())
    }
}
impl Drop for Guard<'_> {
    fn drop(&mut self) {
        if !self.token.is_empty()
            && let Err(e) = self.release()
        {
            eprintln!("释放任务失败 {} {} {e}", self.task, self.token);
        }
    }
}
fn acquire<'a>(db: &'a Connection, task: &'a str, seconds: u32) -> Result<Guard<'a>> {
    ensure!(
        task.split('-').all(|part| !part.is_empty()
            && part
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit())),
        "无效的任务键"
    );
    let token: String = db.query_row("SELECT lower(hex(randomblob(16)))", [], |r| r.get(0))?;
    let guard = Guard { db, task, token };
    let wait = Duration::from_secs(seconds.into());
    let start = Instant::now();
    if seconds > 0 {
        let millis = now()?;
        db.execute(
            "DELETE FROM claim_waiters WHERE task=? AND expires_millis<=?",
            params![task, millis],
        )?;
        db.execute(
            "INSERT INTO claim_waiters(task,token,expires_millis) VALUES(?,?,?)",
            params![task, guard.token, millis + i64::from(seconds) * 1000],
        )?;
    }
    loop {
        ensure!(!STOP.load(Ordering::Relaxed), "取消等待 {task}");
        let t = now()?;
        if db.execute("INSERT INTO claims(task,token,claimed_at)
            SELECT ?1,?2,?3 WHERE COALESCE((SELECT token FROM claim_waiters WHERE task=?1 AND expires_millis>?4 ORDER BY id LIMIT 1),?2)=?2
            ON CONFLICT(task) DO NOTHING",params![task,guard.token,t/1000,t])?==1{
            db.execute("DELETE FROM claim_waiters WHERE token=?",[&guard.token])?;
            return Ok(guard);
        }
        ensure!(start.elapsed() < wait, "已有会话领取 {task}");
        thread::sleep(Duration::from_millis(250).min(wait.saturating_sub(start.elapsed())));
    }
}
fn locked(root: &Path, task: &str, wait: u32, work: impl FnOnce() -> Result<()>) -> Result<()> {
    ctrlc::set_handler(|| STOP.store(true, Ordering::Relaxed))?;
    let db = connect(root)?;
    let mut guard = acquire(&db, task, wait)?;
    eprintln!("已领取 {task}，领取凭号 {}", guard.token);
    let result = work();
    guard.release()?;
    guard.token.clear();
    result
}
pub fn publish(root: &Path, work: impl FnOnce() -> Result<()>) -> Result<()> {
    locked(root, "publish", 300, work)
}
pub fn run(root: &Path, action: Action) -> Result<()> {
    match action {
        Action::Run {
            task,
            wait,
            command,
        } => locked(root, &task, wait, || {
            let mut child = Command::new(&command[0]).args(&command[1..]).spawn()?;
            loop {
                if let Some(status) = child.try_wait()? {
                    ensure!(status.success(), "任务退出 {status}");
                    return Ok(());
                }
                if STOP.load(Ordering::Relaxed) {
                    let _ = child.kill();
                    child.wait()?;
                    anyhow::bail!("任务已取消");
                }
                thread::sleep(Duration::from_millis(50));
            }
        })?,
        Action::List => {
            let db = connect(root)?;
            let mut s = db.prepare("SELECT task,claimed_at FROM claims ORDER BY task")?;
            let claims = s
                .query_map([], |r| {
                    Ok(json!({"task":r.get::<_,String>(0)?,"claimed_at":r.get::<_,i64>(1)?}))
                })?
                .collect::<rusqlite::Result<Vec<_>>>()?;
            println!("{:#}", json!(claims));
        }
        Action::Claim { task } => {
            let db = connect(root)?;
            let mut guard = acquire(&db, &task, 0)?;
            println!("{}", json!({"task":task,"token":guard.token}));
            guard.token.clear();
        }
        Action::Release { task, token } => {
            let db = connect(root)?;
            ensure!(
                db.execute(
                    "DELETE FROM claims WHERE task=? AND token=?",
                    params![task, token]
                )? == 1,
                "任务键与领取凭号未匹配"
            );
        }
    }
    Ok(())
}

#[test]
fn excludes_and_releases() -> Result<()> {
    let dir = tempfile::tempdir()?;
    let db = connect(dir.path())?;
    let owner = acquire(&db, "publish", 1)?;
    assert_eq!(
        db.query_row("SELECT count(*) FROM claim_waiters", [], |r| r
            .get::<_, u32>(0))?,
        0
    );
    assert!(acquire(&db, "publish", 0).is_err());
    assert!(acquire(&db, "-bad", 0).is_err());
    drop(owner);
    drop(acquire(&db, "publish", 0)?);
    db.execute(
        "INSERT INTO claim_waiters(task,token,expires_millis) VALUES('publish','first',?)",
        [now()? + 10000],
    )?;
    assert!(acquire(&db, "publish", 0).is_err());
    Ok(())
}
