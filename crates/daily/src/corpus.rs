use anyhow::{Context, Result, ensure};
use rusqlite::{Connection, OpenFlags};
use serde_json::{Value, json};
use std::{collections::HashSet, fs, path::Path, time::Duration};

pub(crate) fn valid_name(file: &str) -> bool {
    file.strip_prefix("originals-")
        .and_then(|v| v.strip_suffix(".sqlite3"))
        .is_some_and(|id| id.len() == 36 && id.bytes().all(|b| b.is_ascii_hexdigit() || b == b'-'))
}

fn active(states: &Value, project: &str) -> bool {
    !project.is_empty()
        && states
            .get(if project == "missions" {
                "gta"
            } else {
                project
            })
            .is_none()
}

// 只读事务与原有发布器共用同一清单，切换中断或输入损坏时显式报错。
pub fn snapshot(
    root: &Path,
    work: impl FnOnce(&Connection, &Value) -> Result<Value>,
) -> Result<Value> {
    let dir = root.join(".local-game-inputs/review-index");
    let manifest = dir.join("originals-current.json");
    let before = manifest
        .try_exists()?
        .then(|| fs::read(&manifest))
        .transpose()?;
    let file = if let Some(raw) = &before {
        let data: Value = serde_json::from_slice(raw)?;
        let file = data["database"].as_str().context("同构库缺少文件名")?;
        ensure!(valid_name(file), "同构库文件名无效");
        file.to_string()
    } else {
        "originals-v2.sqlite3".to_string()
    };
    let state = root.join("shared/game-availability.json");
    let raw = fs::read(&state)?;
    let availability: Value = serde_json::from_slice(&raw)?;
    ensure!(availability.is_object(), "作品状态格式错误");
    let db = Connection::open_with_flags(dir.join(file), OpenFlags::SQLITE_OPEN_READ_ONLY)?;
    db.busy_timeout(Duration::from_secs(30))?;
    let tx = db.unchecked_transaction()?;
    let result = work(&tx, &availability)?;
    ensure!(
        before
            == manifest
                .try_exists()?
                .then(|| fs::read(&manifest))
                .transpose()?
            && raw == fs::read(state)?,
        "语料版本已变化，请重试"
    );
    Ok(result)
}

pub fn sources(db: &Connection, states: &Value, locators: &[String]) -> Result<Value> {
    let mut find = db.prepare("SELECT word FROM links WHERE project=? AND id=? ORDER BY word")?;
    let mut seen = HashSet::new();
    let mut words = Vec::new();
    for locator in locators {
        let (project, id) = locator
            .split_once('#')
            .context("原文定位必须是作品ID#记录ID")?;
        ensure!(
            !id.is_empty() && active(states, project),
            "无效或已停用的作品 {project}"
        );
        db.query_row("SELECT 1 FROM coverage WHERE project=?", [project], |_| {
            Ok(())
        })
        .context("需要完整作品索引")?;
        let mut found = false;
        for row in find.query_map([project, id], |r| r.get::<_, String>(0))? {
            found = true;
            let word = row?;
            if seen.insert(word.clone()) {
                words.push(word);
            }
        }
        ensure!(found, "已转换的快照未命中 {locator}");
    }
    Ok(json!(words))
}

// 从同构表逐作核对词形、记录与关联计数，扫描过程中不加载整份英文及译文。
pub fn scan(db: &Connection, states: &Value, project: Option<&str>) -> Result<Value> {
    let mut query = db.prepare(
        "SELECT project, count(*),coalesce(sum(frequency),0),sum(source_count),
        (SELECT count(*) FROM records r WHERE r.project=m.project),
        (SELECT count(*) FROM occurrences o JOIN members n USING(member) WHERE n.project=m.project)
        FROM members m WHERE (?1 IS NULL OR project=?1) GROUP BY project ORDER BY project",
    )?;
    let mut rows = query.query([project])?;
    let mut report = Vec::new();
    while let Some(row) = rows.next()? {
        let id: String = row.get(0)?;
        if !active(states, &id) {
            continue;
        }
        let value = |i| -> Result<i64> {
            let n = row.get(i)?;
            ensure!((0..=9_007_199_254_740_991i64).contains(&n), "计数越界");
            Ok(n)
        };
        report.push(json!({"project":id,"words":value(1)?,"frequency":value(2)?,
            "sourceCount":value(3)?,"records":value(4)?,"links":value(5)?}));
    }
    ensure!(!report.is_empty(), "没有匹配的在架语料");
    Ok(Value::Array(report))
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn paths_and_source_keys() {
        assert!(!valid_name("originals-../../bad.sqlite3"));
        let db = Connection::open_in_memory().unwrap();
        db.execute_batch("CREATE TABLE coverage(project); INSERT INTO coverage VALUES('a');
            CREATE TABLE links(project,id,word); INSERT INTO links VALUES('a','x','z'),('a','x','b');").unwrap();
        let keys = ["a#x".into(), "a#x".into()];
        assert_eq!(sources(&db, &json!({}), &keys).unwrap(), json!(["b", "z"]));
        assert!(sources(&db, &json!({"a":"hidden"}), &keys).is_err());
        assert!(sources(&db, &json!({}), &["a#bad".into()]).is_err());
        assert!(!active(&json!({"gta":"hidden"}), "missions"));
        assert!(!active(&json!({}), ""));
    }
}
