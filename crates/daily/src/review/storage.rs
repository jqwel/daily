//! 已通过的凭证只追加到新分片。可修订记录和分组留在入口，最后原子切换入口。
use super::*;
use anyhow::Context;
use serde::Deserialize;
use serde_json::value::RawValue;

const DIR: &str = "shared/word-review-decisions";
const LIMIT: usize = 2 * 1024 * 1024;

pub(crate) fn decision_file(path: &str) -> bool {
    path == DECISIONS
        || path.rsplit_once('/').is_some_and(|(dir, name)| {
            dir == DIR && name.strip_suffix(".json").is_some_and(valid_digest)
        })
}

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Input<'a> {
    version: u8,
    #[serde(borrow)]
    incremental: IndexMap<String, &'a RawValue>,
    grouped: Value,
    archives: Option<Vec<String>>,
}

fn input(raw: &str) -> Result<Input<'_>> {
    ensure!(raw.trim_start().starts_with('{'), "校对记录必须是对象");
    let data: Input<'_> = serde_json::from_str(raw)?;
    ensure!(
        matches!((data.version, &data.archives), (1, None) | (2, Some(_))),
        "校对记录版本或分片清单无效"
    );
    check_groups(&data.grouped)?;
    Ok(data)
}

#[derive(Deserialize)]
struct Decision {
    identity: Value,
    answer: Value,
    #[serde(default)]
    word: Value,
}

fn path(digest: &str) -> Result<String> {
    ensure!(valid_digest(digest), "校对分片摘要无效 {digest}");
    Ok(format!("{DIR}/{digest}.json"))
}

impl DecisionIndex {
    pub(super) fn load(s: &Store, raw: &str, proofs: bool) -> Result<Self> {
        Self::parse(raw, proofs, |file| s.text(file))
    }

    pub(super) fn parse(
        raw: &str,
        proofs: bool,
        read: impl Fn(&str) -> Result<String>,
    ) -> Result<Self> {
        let data = input(raw)?;
        let mut index = Self {
            approved: HashMap::with_capacity(data.incremental.len()),
            grouped: data.grouped,
            words: IndexSet::new(),
            originals: HashSet::new(),
            proofs,
        };
        for digest in data.archives.into_iter().flatten() {
            let file = path(&digest)?;
            let text = read(&file)?;
            ensure!(hash(&text) == digest, "校对分片内容损坏 {file}");
            let rows: Vec<(String, Decision)> =
                serde_json::from_str(&text).with_context(|| file.clone())?;
            ensure!(!rows.is_empty(), "空校对分片 {file}");
            for (key, item) in rows {
                ensure!(retained(&item.answer), "分片中存在未通过的结论 {key}");
                index.add(key, item)?;
            }
        }
        for (key, row) in data.incremental {
            ensure!(row.get().starts_with('{'), "无效校对记录 {key}");
            index.add(key, serde_json::from_str(row.get())?)?;
        }
        Ok(index)
    }

    fn add(&mut self, key: String, item: Decision) -> Result<()> {
        check_decision(&key, &item.identity, &item.answer)?;
        ensure!(!self.approved.contains_key(&key), "重复校对结论 {key}");
        let keep = retained(&item.answer);
        if self.proofs
            && let Some(word) = item.word.as_str()
        {
            if !item.answer["original"].is_null() {
                self.originals.insert(spelling(word));
            }
            if keep {
                self.words.insert(spelling(word));
            }
        }
        if keep {
            let part = if self.proofs {
                Some(proof_part(&key, string(&item.identity)?, &item.answer))
            } else {
                None
            };
            self.approved.insert(key, part);
        }
        Ok(())
    }
}

fn archive(s: &Store, buf: &mut String, archives: &mut Vec<String>) -> Result<()> {
    if buf.is_empty() {
        return Ok(());
    }
    buf.push_str("\n]\n");
    let digest = hash(buf);
    let file = path(&digest)?;
    if !s.root.join(&file).try_exists()? {
        s.write(&file, buf)?;
    }
    ensure!(s.text(&file)? == *buf, "校对分片写回不一致 {file}");
    archives.push(digest);
    buf.clear();
    Ok(())
}

// 逐条保留完整字段，分片只在记录之间截断。失败后可复用已核验的同内容文件。
fn split(s: &Store, raw: &str, limit: usize) -> Result<String> {
    let data = input(raw)?;
    let mut archives = data.archives.unwrap_or_default();
    let mut active = serde_json::Map::new();
    let mut buf = String::new();
    for (key, row) in data.incremental {
        let item: Value = serde_json::from_str(row.get())?;
        check_decision(&key, &item["identity"], &item["answer"])?;
        if !retained(&item["answer"]) {
            active.insert(key, item);
            continue;
        }
        let line = serde_json::to_string(&(key, item))?;
        ensure!(line.len() + 5 <= limit, "单条校对记录超过分片上限");
        if buf.len() + line.len() + 5 > limit {
            archive(s, &mut buf, &mut archives)?;
        }
        buf.push_str(if buf.is_empty() { "[\n" } else { ",\n" });
        buf.push_str(&line);
    }
    archive(s, &mut buf, &mut archives)?;
    let manifest =
        json!({"version":2,"archives":archives,"incremental":active,"grouped":data.grouped});
    Ok(serde_json::to_string_pretty(&manifest)? + "\n")
}

pub(super) fn save(s: &Store, baseline: &str, mut output: String) -> Result<()> {
    if output.len() > LIMIT {
        output = split(s, &output, LIMIT)?;
        ensure!(output.len() <= LIMIT, "可修改的校对记录超出入口容量");
        DecisionIndex::load(s, &output, false)?;
    }
    ensure!(
        hash(&s.text(DECISIONS)?) == baseline,
        "登记期间校对结论已变更"
    );
    s.write(DECISIONS, &output)?;
    ensure!(s.text(DECISIONS)? == output, "校对结论写回不一致");
    Ok(())
}

pub(crate) fn compact(s: &Store) -> Result<()> {
    if std::fs::metadata(s.root.join(DECISIONS))?.len() > LIMIT as u64 {
        let raw = s.text(DECISIONS)?;
        save(s, &hash(&raw), raw)?;
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rollover_preserves_proofs_and_only_appends_verified_files() -> Result<()> {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local-game-inputs");
        std::fs::create_dir_all(&base)?;
        let tmp = tempfile::tempdir_in(base)?;
        let s = Store {
            root: tmp.path().canonicalize()?,
            verify: false,
            incremental: false,
            folders: Default::default(),
            counts: Value::Null,
            profiles: Value::Null,
            inactive: Value::Null,
        };
        let mut data = json!({"version":1,"incremental":{},"grouped":{}});
        let item = json!({"identity":hash("identity"),"word":"Ink","answer":{"action":"retain","reason":"核实","original":{"id":"1"}},"extra":42});
        for id in ["a", "b"] {
            data["incremental"][hash(id)] = item.clone();
        }
        data["incremental"][hash("edit")] =
            json!({"identity":hash("edit"),"answer":{"action":"revise"}});
        let raw = data.to_string();
        let old = DecisionIndex::load(&s, &raw, true)?;
        let text = split(&s, &raw, 300)?;
        let mut next: Value = serde_json::from_str(&text)?;
        assert_eq!(arr(&next["archives"])?.len(), 2);
        assert_eq!(obj(&next["incremental"])?.len(), 1);
        let new = DecisionIndex::load(&s, &text, true)?;
        assert_eq!(new.approved, old.approved);
        assert_eq!(new.words, old.words);
        assert_eq!(new.originals, old.originals);
        let file = path(string(&next["archives"][0])?)?;
        assert_eq!(s.json(&file)?[0][1], item);
        next["incremental"][hash("c")] = item.clone();
        let rolled = split(&s, &next.to_string(), 300)?;
        let manifest: Value = serde_json::from_str(&rolled)?;
        assert!(arr(&manifest["archives"])?.starts_with(arr(&next["archives"])?));
        assert_eq!(DecisionIndex::load(&s, &rolled, false)?.approved.len(), 3);
        next["incremental"][hash("a")] = item;
        assert!(DecisionIndex::load(&s, &next.to_string(), false).is_err());
        s.write(DECISIONS, &text)?;
        assert!(save(&s, &hash(&raw), rolled).is_err());
        assert_eq!(s.text(DECISIONS)?, text);
        s.write(&file, "[]\n")?;
        assert!(DecisionIndex::load(&s, &text, true).is_err());
        assert!(split(&s, &raw, 300).is_err());
        assert!(path("../other").is_err());
        Ok(())
    }
}
