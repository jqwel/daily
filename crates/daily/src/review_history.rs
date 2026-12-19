//! 全站每个规范化词形的当前校对时间与历次通过凭证。时间只用于检索，不参与通过判定。
use crate::{
    review::valid_digest,
    spelling,
    store::{Store, assignment},
};
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    time::{SystemTime, UNIX_EPOCH},
};

pub const FILE: &str = "shared/word-review-history.json";
const MAX_SECONDS: i64 = 253_402_300_799; // 9999-12-31，拒绝误填的毫秒值。

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Approval {
    pub reviewed_at: i64,
    pub proof: String,
}

#[derive(Default, Serialize, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Record {
    pub reviewed_at: i64,
    pub versions: Vec<Approval>,
}

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
pub struct History {
    version: u32,
    pub words: BTreeMap<String, Record>,
}

impl History {
    pub fn parse(raw: &str) -> Result<Self> {
        let history: Self = serde_json::from_str(raw).context(FILE)?;
        ensure!(history.version == 1, "不支持的校对历史版本");
        for (word, row) in &history.words {
            let latest = row
                .versions
                .last()
                .with_context(|| format!("缺少校对历史 {word}"))?;
            ensure!(
                !word.is_empty()
                    && spelling(word) == *word
                    && (row.reviewed_at == 0 || row.reviewed_at == latest.reviewed_at)
                    && row
                        .versions
                        .iter()
                        .all(|v| (1..=MAX_SECONDS).contains(&v.reviewed_at)
                            && valid_digest(&v.proof))
                    && row
                        .versions
                        .windows(2)
                        .all(|v| v[0].reviewed_at <= v[1].reviewed_at),
                "无效校对历史 {word}"
            );
        }
        Ok(history)
    }

    pub fn updated(s: &Store, proofs: BTreeMap<String, String>) -> Result<Self> {
        let history = Self::parse(&s.text(FILE)?)?;
        let now = SystemTime::now()
            .duration_since(UNIX_EPOCH)?
            .as_secs()
            .try_into()?;
        history.apply(proofs, now)
    }

    fn apply(mut self, proofs: BTreeMap<String, String>, now: i64) -> Result<Self> {
        ensure!((1..=MAX_SECONDS).contains(&now), "校对时间超出范围");
        for (word, row) in &mut self.words {
            if !proofs.contains_key(word) {
                row.reviewed_at = 0;
            }
        }
        for (word, proof) in proofs {
            let row = self.words.entry(word.clone()).or_default();
            if let Some(last) = row.versions.last() {
                if row.reviewed_at != 0 && last.proof == proof {
                    continue;
                }
                ensure!(now >= last.reviewed_at, "系统时间早于上次校对 {word}");
            }
            row.reviewed_at = now;
            row.versions.push(Approval {
                reviewed_at: now,
                proof,
            });
        }
        Ok(self)
    }

    pub fn write(&self, s: &Store) -> Result<()> {
        s.write(FILE, &format!("{}\n", serde_json::to_string_pretty(self)?))
    }

    pub fn reviewed_at(&self, word: &str) -> i64 {
        self.words.get(word).map_or(0, |r| r.reviewed_at)
    }

    // 页面保留轻量名单，缺少时间或已失效的词均恢复反馈入口。
    pub fn active(&self) -> Vec<&str> {
        let mut words = self
            .words
            .iter()
            .filter(|(_, r)| r.reviewed_at > 0)
            .map(|(word, _)| word.as_str())
            .collect::<Vec<_>>();
        words.sort_unstable_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
        words
    }

    pub fn check_loader(&self, loader: &str) -> Result<usize> {
        let active = self.active();
        ensure!(
            assignment(loader, "const reviewedWords = new Set(")? == serde_json::json!(active),
            "校对历史与前台名单不符，请重新构建"
        );
        Ok(active.len())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::collect::hash;
    use serde_json::json;

    #[test]
    fn migration_change_reopen_and_restore() -> Result<()> {
        let empty = History::parse(r#"{"version":1,"words":{}}"#)?;
        let proofs = |value| {
            BTreeMap::from([
                ("test".to_string(), hash(value)),
                ("other".to_string(), hash("same")),
            ])
        };
        let first = empty.apply(proofs("a"), 100)?;
        assert_eq!(first.reviewed_at("test"), 100);
        assert_eq!(first.reviewed_at("unknown"), 0);
        let unchanged = first.apply(proofs("a"), 200)?;
        assert_eq!(unchanged.reviewed_at("test"), 100);
        let changed = unchanged.apply(proofs("b"), 300)?;
        assert_eq!(changed.reviewed_at("test"), 300);
        assert_eq!(changed.reviewed_at("other"), 100);
        let reopened = changed.apply(BTreeMap::new(), 350)?;
        assert_eq!(reopened.reviewed_at("test"), 0);
        assert!(reopened.active().is_empty());
        let restored = History::parse(&serde_json::to_string(&reopened)?)?
            .apply(proofs("b"), 400)?
            .apply(proofs("c"), 400)?;
        assert_eq!(
            restored.words["test"]
                .versions
                .iter()
                .map(|v| v.reviewed_at)
                .collect::<Vec<_>>(),
            [100, 300, 400, 400]
        );
        assert!(
            restored
                .check_loader("const reviewedWords = new Set([]);")
                .is_err()
        );
        assert!(restored.apply(proofs("d"), 399).is_err());
        Ok(())
    }

    #[test]
    fn rejects_invalid_history() {
        for (at, saved) in [
            (1, 2),
            (-1, -1),
            (0, 0),
            (1_700_000_000_000_i64, 1_700_000_000_000_i64),
        ] {
            let raw = json!({"version":1,"words":{"word":{"reviewedAt":at,"versions":[{"reviewedAt":saved,"proof":hash("a")}]}}});
            assert!(History::parse(&raw.to_string()).is_err());
        }
    }
}
