//! 按作品导入。生产端逐词发送定位，写入端读完尾记录并复核快照后才提交。
use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OptionalExtension, Statement, TransactionBehavior, params};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs,
    io::BufRead,
    path::Path,
    sync::{Arc, mpsc},
};

const SCHEMA: &str = include_str!("../../../shared/original-schema.sql");
const MAX_SAFE: u64 = (1 << 53) - 1;
pub type Source = (String, String, String, String, String, Option<[String; 2]>);
type Entry<T> = (String, String, Value, Option<u64>, u64, Vec<T>);
pub type Shared = Arc<Source>;
pub(crate) type Candidate = Entry<Shared>;

// 与 normalizeOriginal 的字段顺序及空值协议相同，摘要与分片位置无关。
pub fn version(project: &str, source: &Source) -> Result<[u8; 32]> {
    let (id, en, zh, label, place, note) = source;
    ensure!(
        !id.trim().is_empty() && !en.trim().is_empty(),
        "缺少原文或记录编号 {project}/{id}"
    );
    #[derive(serde::Serialize)]
    struct Record<'a> {
        project: &'a str,
        id: &'a str,
        en: &'a str,
        zh: &'a str,
        label: &'a str,
        place: &'a str,
        note: &'a Option<[String; 2]>,
    }
    let input = Record {
        project,
        id,
        en,
        zh,
        label,
        place,
        note,
    };
    Ok(Sha256::digest(serde_json::to_vec(&input)?).into())
}

// region:Transaction
#[derive(Clone, Copy, PartialEq, Eq)]
enum Mode {
    Full,
    // 独立输入流只对其中列出的成员负责。
    Members,
    // 作品快照中的原文由所有引用同一版本的词共同使用。
    SharedSources,
}

// 内存中的候选已经按输入版本分组，直接交给与流式导入相同的事务及冲突检查。
pub(crate) fn candidates(
    db: &mut Connection,
    project: &str,
    revision: &str,
    entries: Vec<Candidate>,
) -> Result<(usize, usize)> {
    let mut entries = entries.into_iter();
    transfer(
        db,
        project,
        revision,
        Mode::Full,
        || Ok(()),
        |_| Ok(entries.next()),
    )
}

pub(crate) fn convert(
    db: &mut Connection,
    project: &str,
    revision: &str,
    patch: bool,
    mut stream: impl BufRead,
) -> Result<(usize, usize)> {
    let mut line = String::new();
    transfer(
        db,
        project,
        revision,
        if patch { Mode::Members } else { Mode::Full },
        || Ok(()),
        |words| {
            line.clear();
            ensure!(stream.read_line(&mut line)? > 0, "原文流中断，缺少提交标记");
            if line.starts_with('{') {
                let end: Value = serde_json::from_str(&line)?;
                ensure!(
                    end == json!({"words":words,"version":revision})
                        && stream.fill_buf()?.is_empty(),
                    "输入版本或词条数量不匹配"
                );
                return Ok(None);
            }
            let (word, ipa, senses, freq, count, records): Entry<Source> =
                serde_json::from_str(&line)
                    .with_context(|| format!("第 {} 条原文格式错误", words + 1))?;
            Ok(Some((
                word,
                ipa,
                senses,
                freq,
                count,
                records.into_iter().map(Arc::new).collect(),
            )))
        },
    )
}

// 只在当前作品的写事务内复用。不同词可能仍指向同一 ID 的不同历史版本。
struct Checked {
    prior: i64,
    target: i64,
    digest: [u8; 32],
    live: std::sync::Weak<Source>,
}

fn locate(
    find: &mut Statement<'_>,
    save: &mut Statement<'_>,
    project: &str,
    source: &Source,
    digest: [u8; 32],
) -> Result<i64> {
    if let Some(key) = find.query_row([digest], |r| r.get(0)).optional()? {
        return Ok(key);
    }
    let (id, en, zh, label, place, note) = source;
    Ok(save.query_row(
        params![
            project,
            id,
            digest,
            en,
            zh,
            label,
            place,
            serde_json::to_string(note)?
        ],
        |r| r.get(0),
    )?)
}

struct Patch<'a> {
    content: Statement<'a>,
    checked: HashMap<Box<str>, Checked>,
}

impl Patch<'_> {
    // 逐项核对记录键和顺序。相同键的英文、作品和版本只向数据库读取一次。
    fn resolve(
        &mut self,
        project: &str,
        source: &Shared,
        prior: i64,
        find: &mut Statement<'_>,
        save: &mut Statement<'_>,
    ) -> Result<i64> {
        let (id, en, zh, label, place, note) = source.as_ref();
        let cached = self.checked.get(id.as_str());
        let digest = if let Some(c) = cached {
            ensure!(
                c.live.as_ptr() == Arc::as_ptr(source) || c.digest == version(project, source)?,
                "原文版本冲突 {project}/{id}"
            );
            if c.prior == prior {
                return Ok(c.target);
            }
            c.digest
        } else {
            version(project, source)?
        };
        let mut cursor = self.content.query((prior, project))?;
        let row = cursor
            .next()?
            .with_context(|| format!("原文不存在或作品错误 {project}/{id}"))?;
        ensure!(
            row.get_ref(0)?.as_str()? == id && row.get_ref(1)?.as_str()? == en,
            "原文或关联已变化，请整作同步 {project}/{id}"
        );
        let target = if row.get::<_, [u8; 32]>(2)? == digest {
            ensure!(
                row.get_ref(3)?.as_str()? == zh
                    && row.get_ref(4)?.as_str()? == label
                    && row.get_ref(5)?.as_str()? == place
                    && row.get_ref(6)?.as_str()? == serde_json::to_string(note)?,
                "原文与已存版本不一致 {project}/{id}"
            );
            prior
        } else if let Some(c) = cached {
            c.target
        } else {
            locate(find, save, project, source, digest)?
        };
        if let Some(c) = cached {
            ensure!(c.target == target, "原文定位冲突 {project}/{id}");
        } else {
            let live = if Arc::strong_count(source) > 1 {
                Arc::downgrade(source)
            } else {
                std::sync::Weak::new()
            };
            self.checked.insert(
                id.as_str().into(),
                Checked {
                    prior,
                    target,
                    digest,
                    live,
                },
            );
        }
        Ok(target)
    }
}

fn transfer(
    db: &mut Connection,
    project: &str,
    revision: &str,
    mode: Mode,
    verify_snapshot: impl FnOnce() -> Result<()>,
    mut next: impl FnMut(usize) -> Result<Option<Entry<Shared>>>,
) -> Result<(usize, usize)> {
    let patch = mode != Mode::Full;
    db.execute_batch("PRAGMA foreign_keys=ON; PRAGMA cache_size=-32768; PRAGMA temp_store=FILE;")?;
    let tx = db.transaction_with_behavior(TransactionBehavior::Immediate)?;
    tx.execute_batch(SCHEMA)?;
    tx.execute_batch(
        "CREATE TABLE IF NOT EXISTS coverage(project TEXT PRIMARY KEY, revision TEXT NOT NULL);
        CREATE TEMP TABLE displaced(record INTEGER PRIMARY KEY);
        CREATE TEMP TABLE incoming(member INTEGER PRIMARY KEY);
        CREATE TEMP TABLE seen(id TEXT PRIMARY KEY,record INTEGER,version BLOB) WITHOUT ROWID;",
    )?;
    let (mut words, mut links) = (0usize, 0usize);
    {
        let mut term = tx.prepare(
            "INSERT INTO terms(word,ipa,senses) VALUES(?,?,?)
           ON CONFLICT(word) DO UPDATE SET ipa=excluded.ipa,senses=excluded.senses
           WHERE ipa<>excluded.ipa OR senses<>excluded.senses",
        )?;
        let mut member=tx.prepare("INSERT INTO members(term,project,frequency,source_count)
           SELECT term,?,?,? FROM terms WHERE word=?
           ON CONFLICT(term,project) DO UPDATE SET frequency=excluded.frequency,source_count=excluded.source_count
           RETURNING member")?;
        let mut incoming = tx.prepare("INSERT INTO incoming VALUES(?)")?;
        let mut seen = tx.prepare(
            "INSERT INTO seen VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET id=id
            WHERE version=excluded.version RETURNING record",
        )?;
        let mut find = tx.prepare("SELECT record FROM records WHERE version=?")?;
        let mut save = tx.prepare(
            "INSERT INTO records(project,id,version,en,zh,label,place,note)
           VALUES(?,?,?,?,?,?,?,?) RETURNING record",
        )?;
        let mut previous =
            tx.prepare("SELECT record,position FROM occurrences WHERE member=? ORDER BY position")?;
        let mut patch_rows = Patch {
            content: tx.prepare(
                "SELECT id,en,version,zh,label,place,note FROM records WHERE record=? AND project=?",
            )?,
            checked: HashMap::new(),
        };
        let mut unchanged = tx.prepare(
            "SELECT member FROM members JOIN terms USING(term)
             WHERE word=? AND project=? AND frequency IS ? AND source_count=?",
        )?;
        let mut replace = tx.prepare(
            "UPDATE occurrences SET record=? WHERE member=? AND position=? AND record=?",
        )?;
        let mut replace_shared = tx.prepare("UPDATE occurrences SET record=? WHERE record=?")?;
        let mut displaced = tx.prepare("INSERT OR IGNORE INTO displaced VALUES(?)")?;
        let mut unlink = tx.prepare("DELETE FROM occurrences WHERE member=?")?;
        let mut link = tx.prepare("INSERT INTO occurrences VALUES(?,?,?)")?;
        let mut read =
            tx.prepare("SELECT record FROM occurrences WHERE member=? ORDER BY position")?;
        // 有界热缓存只避免重复定位。跨批冲突由事务内的临时表判定。
        let mut cache = HashMap::<[u8; 32], i64>::new();
        // 作品读取器保留的不可变原文只算一次摘要。新分配即便编号相同也走完整冲突检查。
        let mut shared = HashMap::<String, (std::sync::Weak<Source>, i64)>::new();
        while let Some((word, ipa, senses, frequency, count, records)) = next(words)? {
            ensure!(
                !word.is_empty()
                    && count > 0
                    && count <= MAX_SAFE
                    && count == records.len() as u64
                    && frequency.is_none_or(|n| n <= MAX_SAFE),
                "原文数量或词频错误 {word}"
            );
            term.execute(params![word, ipa, serde_json::to_string(&senses)?])?;
            let frequency = frequency.map(i64::try_from).transpose()?;
            let count = i64::try_from(count)?;
            let key: i64 = if let Some(key) = unchanged
                .query_row(params![word, project, frequency, count], |r| r.get(0))
                .optional()?
            {
                key
            } else {
                member.query_row(params![project, frequency, count, word], |r| r.get(0))?
            };
            incoming
                .execute([key])
                .with_context(|| format!("词形重复 {project}/{word}"))?;
            // 译文修订不能悄悄更换英文、来源或关联顺序。失败时撤销本作品全部更新。
            let mut prior_ids = Vec::new();
            let mut ids = Vec::with_capacity(records.len());
            if patch {
                let mut checked = HashMap::with_capacity(records.len());
                let mut old = previous.query([key])?;
                for source in &records {
                    let id = &source.0;
                    if let Some(duplicate) = checked.insert(id, source) {
                        ensure!(
                            duplicate == source,
                            "重复记录内容不一致 {project}/{word}/{id}"
                        );
                        continue;
                    }
                    let prior = old.next()?.context("原文关联新增，请整作同步")?;
                    ensure!(
                        prior.get::<_, i64>(1)? == i64::try_from(prior_ids.len())?,
                        "关联顺序已变化，请整作同步 {project}/{word}/{id}"
                    );
                    let before = prior.get::<_, i64>(0)?;
                    prior_ids.push(before);
                    ids.push(
                        patch_rows
                            .resolve(project, source, before, &mut find, &mut save)
                            .with_context(|| format!("更新 {project}/{word}/{id}"))?,
                    );
                }
                ensure!(old.next()?.is_none(), "原文关联减少，请整作同步 {word}");
            } else {
                let mut unique = HashSet::new();
                for source in records {
                    let id = &source.0;
                    if let Some((live, record)) = shared.get(id)
                        && live.as_ptr() == Shared::as_ptr(&source)
                    {
                        if unique.insert(*record) {
                            ids.push(*record);
                        }
                        continue;
                    }
                    let digest = version(project, &source)?;
                    let record = if let Some(&record) = cache.get(&digest) {
                        record
                    } else {
                        let record = locate(&mut find, &mut save, project, &source, digest)?;
                        let same: i64 = seen
                            .query_row(params![id, record, digest], |r| r.get(0))
                            .with_context(|| format!("原文版本冲突 {project}/{id}"))?;
                        ensure!(same == record, "原文定位冲突 {id}");
                        if cache.len() >= 65536 {
                            cache.clear();
                        }
                        cache.insert(digest, record);
                        record
                    };
                    if Shared::strong_count(&source) > 1 {
                        if shared.len() >= 196608 {
                            shared.clear();
                        }
                        shared.insert(id.clone(), (Shared::downgrade(&source), record));
                    }
                    if unique.insert(record) {
                        ids.push(record);
                    }
                }
            }
            let mut current = || {
                read.query_map([key], |r| r.get::<_, i64>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()
            };
            if !patch {
                prior_ids = current()?;
            }
            if prior_ids != ids {
                if patch {
                    ensure!(prior_ids.len() == ids.len(), "原文关联数变化 {word}");
                    for (position, (before, after)) in prior_ids.iter().zip(&ids).enumerate() {
                        if before != after {
                            displaced.execute([before])?;
                            // 按指定原文选出的词还会带入其他修订。同步同一旧版本的全部
                            // 引用，避免未选中的词仍指向旧译，导致同一编号出现两个版本。
                            if mode == Mode::SharedSources {
                                ensure!(
                                    replace_shared.execute(params![after, before])? > 0,
                                    "更新共享原文关联失败 {project}/{word}"
                                );
                                continue;
                            }
                            ensure!(
                                replace.execute(params![
                                    after,
                                    key,
                                    i64::try_from(position)?,
                                    before
                                ])? == 1,
                                "更新原文关联失败 {word}"
                            );
                        }
                    }
                } else {
                    unlink.execute([key])?;
                    for (i, record) in ids.iter().enumerate() {
                        link.execute(params![key, i64::try_from(i)?, record])?;
                    }
                }
                ensure!(current()? == ids, "原文回读不一致 {word}");
            }
            words += 1;
            links = links.checked_add(ids.len()).context("关联数溢出")?;
        }
    }
    ensure!(words > 0, "没有可导入的词条");
    if patch {
        tx.execute(
            "DELETE FROM records WHERE record IN (SELECT record FROM displaced) AND NOT EXISTS
            (SELECT 1 FROM occurrences WHERE occurrences.record=records.record)",
            [],
        )?;
    } else {
        tx.execute(
            "INSERT INTO coverage VALUES(?,?) ON CONFLICT(project) DO UPDATE
             SET revision=excluded.revision WHERE revision<>excluded.revision",
            [project, revision],
        )?;
        tx.execute(
            "DELETE FROM members WHERE project=? AND member NOT IN (SELECT member FROM incoming)",
            [project],
        )?;
        tx.execute("DELETE FROM records WHERE project=? AND NOT EXISTS (SELECT 1 FROM occurrences WHERE occurrences.record=records.record)",[project])?;
        tx.execute(
        "DELETE FROM terms WHERE NOT EXISTS (SELECT 1 FROM members WHERE members.term=terms.term)",
        [],
    )?;
    }
    tx.execute_batch("DROP TABLE displaced; DROP TABLE incoming; DROP TABLE seen;")?;
    // 此时所有原文及版本缓存已经释放，复核失败仍由事务回滚。
    verify_snapshot()?;
    tx.commit()?;
    Ok((words, links))
}
// endregion

pub fn run(
    root: &Path,
    project: &str,
    database: &str,
    revision: &str,
    patch: bool,
    reader: impl BufRead,
) -> Result<Value> {
    let mut db = connection(root, project, database, revision)?;
    let (words, links) = convert(&mut db, project, revision, patch, reader)?;
    Ok(json!({"project":project,"words":words,"links":links}))
}
fn connection(root: &Path, project: &str, database: &str, revision: &str) -> Result<Connection> {
    ensure!(
        crate::corpus::valid_name(database) || database == "originals-v2.sqlite3",
        "非法的语料文件名"
    );
    ensure!(
        revision.len() == 64 && revision.bytes().all(|b| b.is_ascii_hexdigit()),
        "输入版本无效"
    );
    ensure!(
        !project.is_empty()
            && project
                .bytes()
                .all(|b| b.is_ascii_lowercase() || b.is_ascii_digit() || b == b'-'),
        "作品编号无效"
    );
    let root = root.canonicalize()?;
    let folder = if project == "gta" { "gta-vi" } else { project };
    let profile: Value = serde_json::from_slice(&fs::read(crate::publish::under(
        &root,
        &format!("games/{folder}/project.json"),
    )?)?)?;
    let states: Value =
        serde_json::from_slice(&fs::read(root.join("shared/game-availability.json"))?)?;
    ensure!(
        profile["id"] == project && states.is_object() && states.get(project).is_none(),
        "无效或已停用的作品 {project}"
    );
    let dir = crate::publish::under(&root, ".local-game-inputs/review-index")?;
    let file = dir.join(database);
    if file.try_exists()? {
        ensure!(
            fs::symlink_metadata(&file)?.is_file(),
            "语料数据库不得使用链接"
        );
    }
    let db = Connection::open(file)?;
    db.busy_timeout(std::time::Duration::from_secs(60))?;
    db.execute_batch("PRAGMA journal_mode=WAL;")?;
    Ok(db)
}

// region:Stream
enum Message {
    Word(Entry<Shared>),
    Commit(usize, String),
}
fn receive(
    db: &mut Connection,
    project: &str,
    version: &str,
    patch: bool,
    rx: mpsc::Receiver<Message>,
    verify_snapshot: impl FnOnce() -> Result<()>,
) -> Result<Value> {
    let (words, links) = transfer(
        db,
        project,
        version,
        if patch {
            Mode::SharedSources
        } else {
            Mode::Full
        },
        verify_snapshot,
        |seen| match rx.recv().context("原文流中断，缺少提交标记")? {
            Message::Word(row) => Ok(Some(row)),
            Message::Commit(total, stamp) => {
                ensure!(
                    seen == total && stamp == version && rx.recv().is_err(),
                    "输入版本或词条数量不匹配"
                );
                Ok(None)
            }
        },
    )?;
    Ok(json!({"project":project,"words":words,"links":links}))
}
/// 单槽通道在内存中传递只读原文；写端未完成快照复核就断开时，回滚本作品。
pub struct Stream {
    pipe: Option<mpsc::SyncSender<Message>>,
    worker: Option<std::thread::JoinHandle<Result<Value>>>,
}
impl Stream {
    pub fn start(
        root: &Path,
        project: &str,
        database: &str,
        snapshot: Arc<crate::library::Snapshot>,
        patch: bool,
    ) -> Result<Self> {
        let root = root.to_owned();
        let project = project.to_owned();
        let database = database.to_owned();
        let (pipe, reader) = mpsc::sync_channel(1);
        let worker = std::thread::Builder::new()
            .name("corpus".into())
            .spawn(move || {
                let mut db = connection(&root, &project, &database, &snapshot.version)?;
                receive(&mut db, &project, &snapshot.version, patch, reader, || {
                    crate::release_workspaces();
                    let store = crate::store::Store::open(&root)?;
                    snapshot.verify(&store)
                })
            })?;
        Ok(Self {
            pipe: Some(pipe),
            worker: Some(worker),
        })
    }
    pub fn push(
        &mut self,
        word: &str,
        ipa: &str,
        senses: &Value,
        frequency: &Value,
        records: Vec<Shared>,
    ) -> Result<()> {
        let frequency = if frequency.is_null() {
            None
        } else {
            Some(frequency.as_u64().context("无效词频")?)
        };
        self.send(Message::Word((
            word.into(),
            ipa.into(),
            senses.clone(),
            frequency,
            u64::try_from(records.len())?,
            records,
        )))
    }
    pub fn commit(mut self, words: usize, version: &str) -> Result<Value> {
        self.send(Message::Commit(words, version.to_owned()))?;
        self.finish()
    }
    fn send(&mut self, body: Message) -> Result<()> {
        if let Err(error) = self.pipe.as_mut().context("导入流已关闭")?.send(body) {
            self.finish()?;
            anyhow::bail!("导入通道已关闭 {error}");
        }
        Ok(())
    }
    fn finish(&mut self) -> Result<Value> {
        drop(self.pipe.take());
        self.worker
            .take()
            .context("已结束导入")?
            .join()
            .map_err(|_| anyhow::anyhow!("转换线程异常"))?
    }
}
impl Drop for Stream {
    fn drop(&mut self) {
        if self.worker.is_some() {
            // 在调用方已有失败的情况下关闭管道并等待事务回滚。
            let _ = self.finish();
        }
    }
}
// endregion

// region:Tests
#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn candidate_retry_preserves_data_and_conflicts_roll_back() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let entry = |word: &str, en: &str| -> Candidate {
            (
                word.into(),
                "t".into(),
                json!([]),
                Some(2),
                1,
                vec![Shared::new((
                    "1".into(),
                    en.into(),
                    "甲".into(),
                    String::new(),
                    "scene".into(),
                    None,
                ))],
            )
        };
        for _ in 0..2 {
            assert_eq!(
                candidates(&mut db, "game", "v", vec![entry("test", "test")])?,
                (1, 1)
            );
        }
        assert!(
            candidates(
                &mut db,
                "game",
                "next",
                vec![entry("test", "test"), entry("new", "other")]
            )
            .is_err()
        );
        let result: (String, String, i64) = db.query_row(
            "SELECT revision, en, (SELECT count(*) FROM members) FROM coverage JOIN records USING(project)",
            [], |r| Ok((r.get(0)?,r.get(1)?,r.get(2)?)))?;
        assert_eq!(result, ("v".into(), "test".into(), 1));
        Ok(())
    }
    const LINE: &str =
        r#"["test","t",[],0,2,[["a","a","甲","","",null],["a","a","甲","","",null]]]"#;
    #[test]
    fn shared_stream_requires_matching_final_commit() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let source = Arc::new((
            "a".into(),
            "hello".into(),
            "你好".into(),
            String::new(),
            String::new(),
            None,
        ));
        let send = |db: &mut Connection, word: &str, commit: Option<(usize, &str)>, extra: bool| {
            let (tx, rx) = mpsc::sync_channel(3);
            let make = || {
                Message::Word((
                    word.into(),
                    "t".into(),
                    json!([]),
                    Some(2),
                    2,
                    vec![source.clone(), source.clone()],
                ))
            };
            tx.send(make()).unwrap();
            if let Some((count, stamp)) = commit {
                tx.send(Message::Commit(count, stamp.into())).unwrap();
            }
            if extra {
                tx.send(make()).unwrap();
            }
            drop(tx);
            receive(db, "gta", "v1", false, rx, || Ok(()))
        };
        let stats = send(&mut db, "original", Some((1, "v1")), false)?;
        assert_eq!(stats["links"], 1);
        for (end, extra) in [
            (None, false),
            (Some((2, "v1")), false),
            (Some((1, "v0")), false),
            (Some((1, "v1")), true),
        ] {
            assert!(send(&mut db, "changed", end, extra).is_err());
            let state: (String, i64, i64) = db.query_row(
                "SELECT word,frequency,source_count FROM entries",
                [],
                |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
            )?;
            assert_eq!(state, ("original".to_owned(), 2, 2));
        }
        Ok(())
    }
    #[test]
    fn snapshot_mismatch_rolls_back_even_after_final_record() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let original = format!("{LINE}\n{}\n", json!({"words":1,"version":"v"}));
        convert(&mut db, "gta", "v", false, original.as_bytes())?;
        let (tx, rx) = mpsc::sync_channel(2);
        let row: Entry<Source> = serde_json::from_str(&LINE.replace("甲", "乙"))?;
        tx.send(Message::Word((
            row.0,
            row.1,
            row.2,
            row.3,
            row.4,
            row.5.into_iter().map(Arc::new).collect(),
        )))
        .unwrap();
        tx.send(Message::Commit(1, "v".into())).unwrap();
        drop(tx);
        let error =
            receive(&mut db, "gta", "v", true, rx, || anyhow::bail!("快照冲突")).unwrap_err();
        assert_eq!(error.to_string(), "快照冲突");
        assert_eq!(
            db.query_row("SELECT zh FROM links", [], |r| r.get::<_, String>(0))?,
            "甲"
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM records", [], |r| r.get::<_, i64>(0))?,
            1
        );
        Ok(())
    }
    #[test]
    fn shared_patch_updates_unselected_references_only_for_changed_records() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let other =
            LINE.replace("test", "other")
                .replacen(r#"["a","a","甲""#, r#"["b","b","丙""#, 1);
        let input = format!("{LINE}\n{other}\n{}\n", json!({"words":2,"version":"v"}));
        convert(&mut db, "gta", "v", false, input.as_bytes())?;
        let (tx, rx) = mpsc::sync_channel(2);
        let (word, ipa, senses, freq, count, records): Entry<Source> =
            serde_json::from_str(&LINE.replace("甲", "乙"))?;
        tx.send(Message::Word((
            word,
            ipa,
            senses,
            freq,
            count,
            records.into_iter().map(Arc::new).collect(),
        )))?;
        tx.send(Message::Commit(1, "v".into()))?;
        drop(tx);
        receive(&mut db, "gta", "v", true, rx, || Ok(()))?;
        let mut read = db.prepare("SELECT zh FROM links ORDER BY word, position")?;
        assert_eq!(
            read.query_map([], |r| r.get::<_, String>(0))?
                .collect::<rusqlite::Result<Vec<_>>>()?,
            ["丙", "乙", "乙"]
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM records", [], |r| r.get::<_, i64>(0))?,
            2
        );
        Ok(())
    }
    #[test]
    fn patch_keeps_other_members_and_rejects_english_changes() {
        let mut db = Connection::open_in_memory().unwrap();
        let other = LINE.replace("test", "other");
        let input = format!("{LINE}\n{other}\n{}\n", json!({"words":2,"version":"one"}));
        convert(&mut db, "gta", "one", false, input.as_bytes()).unwrap();
        let patch = format!("{LINE}\n{}\n", json!({"words":1,"version":"two"})).replace("甲", "乙");
        let changed = patch.replace("\"a\",\"乙\"", "\"new\",\"乙\"");
        assert!(convert(&mut db, "gta", "two", true, changed.as_bytes()).is_err());
        convert(&mut db, "gta", "two", true, patch.as_bytes()).unwrap();
        let check: (String,String,String)=db.query_row("SELECT (SELECT zh FROM links WHERE word='other'),(SELECT zh FROM links WHERE word='test'),revision FROM coverage",[],|r|Ok((r.get(0)?,r.get(1)?,r.get(2)?))).unwrap();
        assert_eq!(check, ("甲".into(), "乙".into(), "one".into()));
    }
    #[test]
    fn patch_updates_only_modified_positions_and_rejects_reordering() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let input = LINE.replacen(r#"["a","a","甲""#, r#"["b","b","丙""#, 1);
        let batch = |data: &str| format!("{data}\n{}\n", json!({"words":1,"version":"v"}));
        convert(&mut db, "gta", "v", false, batch(&input).as_bytes())?;
        db.execute_batch("CREATE TRIGGER keep_links BEFORE DELETE ON occurrences BEGIN SELECT RAISE(ABORT,'delete'); END;
            CREATE TRIGGER keep_first BEFORE UPDATE ON occurrences WHEN OLD.position=0 BEGIN SELECT RAISE(ABORT,'update'); END;")?;
        let mut reordered: Value = serde_json::from_str(&input)?;
        reordered[5].as_array_mut().unwrap().reverse();
        let switched = reordered.to_string();
        assert!(convert(&mut db, "gta", "v", true, batch(&switched).as_bytes()).is_err());
        let changed = batch(&input.replace("甲", "乙"));
        for _ in 0..2 {
            convert(&mut db, "gta", "v", true, changed.as_bytes())?;
            let mut read = db.prepare("SELECT zh FROM links ORDER BY position")?;
            assert_eq!(
                read.query_map([], |r| r.get::<_, String>(0))?
                    .collect::<rusqlite::Result<Vec<_>>>()?,
                ["丙", "乙"]
            );
            assert_eq!(
                db.query_row("SELECT count(*) FROM records", [], |r| r.get::<_, i64>(0))?,
                2
            );
        }
        Ok(())
    }
    #[test]
    fn patch_validates_versions_even_when_members_share_an_id() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let other = LINE.replace("test", "other");
        let two = |a: &str, b: &str| format!("{a}\n{b}\n{}\n", json!({"words":2,"version":"v"}));
        let one = |a: &str| format!("{a}\n{}\n", json!({"words":1,"version":"v"}));
        convert(&mut db, "gta", "v", false, two(LINE, &other).as_bytes())?;
        let changed = LINE.replace("甲", "乙");
        convert(&mut db, "gta", "v", true, one(&changed).as_bytes())?;
        // 两个成员的旧译不同，允许统一为同一新译，拒绝本批内版本冲突。
        assert!(convert(&mut db, "gta", "v", true, two(&changed, &other).as_bytes()).is_err());
        let duplicate = LINE.replacen("甲", "丙", 1);
        assert!(convert(&mut db, "gta", "v", true, one(&duplicate).as_bytes()).is_err());
        assert_eq!(
            db.query_row("SELECT count(*) FROM records", [], |r| r.get::<_, i64>(0))?,
            2
        );
        let batch = two(&changed, &other.replace("甲", "乙"));
        assert_eq!(
            convert(&mut db, "gta", "v", true, batch.as_bytes())?,
            (2, 2)
        );
        assert_eq!(
            db.query_row("SELECT count(*) FROM records", [], |r| r.get::<_, i64>(0))?,
            1
        );
        db.execute_batch("CREATE TRIGGER no_member_write BEFORE UPDATE ON members BEGIN SELECT RAISE(ABORT,'member'); END;
        CREATE TRIGGER no_link_write BEFORE UPDATE ON occurrences BEGIN SELECT RAISE(ABORT,'link'); END;")?;
        convert(&mut db, "gta", "v", true, batch.as_bytes())?;
        db.execute("UPDATE records SET zh='错译'", [])?;
        assert!(convert(&mut db, "gta", "v", true, batch.as_bytes()).is_err());
        Ok(())
    }
    #[test]
    fn shared_patch_rejects_wrong_positions_and_changed_english() -> Result<()> {
        let mut db = Connection::open_in_memory()?;
        let input = format!("{LINE}\n{}\n", json!({"words":1,"version":"v"}));
        convert(&mut db, "gta", "v", false, input.as_bytes())?;
        for (break_sql, restore_sql) in [
            (
                "UPDATE occurrences SET position=1",
                "UPDATE occurrences SET position=0",
            ),
            (
                "UPDATE records SET project='x'",
                "UPDATE records SET project='gta'",
            ),
            (
                "UPDATE records SET en='changed'",
                "UPDATE records SET en='a'",
            ),
        ] {
            db.execute(break_sql, [])?;
            assert!(convert(&mut db, "gta", "v", true, input.as_bytes()).is_err());
            db.execute(restore_sql, [])?;
        }
        convert(&mut db, "gta", "v", true, input.as_bytes())?;
        Ok(())
    }
    #[test]
    fn preserves_duplicate_counts_and_rolls_back() {
        let mut db = Connection::open_in_memory().unwrap();
        let input = format!("{LINE}\n{}\n", json!({"words":1,"version":"one"}));
        assert_eq!(
            convert(&mut db, "gta", "one", false, input.as_bytes()).unwrap(),
            (1, 1)
        );
        let bad = LINE.replace("甲", "乙").replace("test", "different");
        for text in [
            format!("{bad}\n"),
            format!("{LINE}\n{bad}\n"),
            format!("{LINE}\n{LINE}\n"),
            input.replace("one", "two"),
            input.clone() + "extra",
        ] {
            assert!(convert(&mut db, "gta", "one", false, text.as_bytes()).is_err());
            let state: (i64, i64, String) = db
                .query_row(
                    "SELECT frequency,source_count,zh FROM entries JOIN links USING(word)",
                    [],
                    |row| Ok((row.get(0)?, row.get(1)?, row.get(2)?)),
                )
                .unwrap();
            assert_eq!(state, (0, 2, "甲".into()));
        }
    }
}
// endregion
