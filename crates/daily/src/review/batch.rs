//! 单词分批校对。以完整验收使用的凭证键续做，原文逐条读，例句按需展开。
use super::*;
use crate::{claim, corpus, import::Source, sources};
use anyhow::Context;
use clap::ValueEnum;
use rusqlite::Connection;
use serde::Deserialize;
use std::{
    io::{self, Write},
    path::PathBuf,
};

#[derive(Clone, Copy, ValueEnum, PartialEq)]
enum Scope {
    All = 1,
    Originals,
    Examples,
    Terms,
}

#[derive(clap::Args)]
pub struct Args {
    /// 优先处理的词形
    word: String,
    /// 同批校对其他词形，可重复指定。共用原句只展示一次，各词分别登记用法
    #[arg(long = "with", value_name = "WORD")]
    with_words: Vec<String>,
    /// 每页最多多少条证据（1 至 100）
    #[arg(long, default_value_t=25, value_parser=clap::value_parser!(u32).range(1..=100))]
    limit: u32,
    /// 一次合并的页数（1 至 100），共用字符预算和同句引用，登记时沿用取批参数
    #[arg(long, default_value_t=1, value_parser=clap::value_parser!(u32).range(1..=100))]
    pages: u32,
    /// 整批证据的字符预算，单条超出时提示所需容量
    #[arg(long, default_value_t=24_000, value_parser=clap::value_parser!(u32).range(1..))]
    max_chars: u32,
    /// 默认依次核对原文、例句、关联词和词条
    #[arg(long, value_enum, default_value = "all")]
    scope: Scope,
    /// 只读翻页，从上一批最后一项的 id 之后继续。登记或修改证据后请从头重新查看
    #[arg(long, value_name = "ID", conflicts_with = "record")]
    after: Option<String>,
    /// 只登记本批已核实的结论，文件位于 .local-game-inputs 下
    #[arg(long)]
    record: Option<PathBuf>,
}

// region:Packet
struct Item {
    key: String,
    word: String,
    identity: Value,
    translation: Option<(String, Value)>,
    body: Value,
}
struct Packet<'a> {
    word: &'a str,
    tracked: Decisions<'a>,
    limit: usize,
    budget: usize,
    chars: usize,
    items: Vec<Item>,
    seen: HashSet<String>,
    // None 表示之前的页已经展示过该句，当前页首次引用仍需携带完整正文。
    sentences: BTreeMap<String, Option<usize>>,
    after: Option<String>,
    multiple: bool,
    more: bool,
}

impl<'a> Packet<'a> {
    fn new(word: &'a str, tracked: impl Into<Decisions<'a>>, args: &Args) -> Self {
        Self {
            word,
            tracked: tracked.into(),
            limit: (args.limit * args.pages) as usize,
            budget: args.max_chars as usize,
            chars: 0,
            items: vec![],
            seen: HashSet::new(),
            sentences: BTreeMap::new(),
            after: args.after.clone(),
            multiple: !args.with_words.is_empty(),
            more: false,
        }
    }

    fn push(&mut self, item: Item) -> Result<bool> {
        let usage = !self.tracked.passed(&item.key);
        let translation = item
            .translation
            .as_ref()
            .is_some_and(|(key, _)| !self.tracked.passed(key));
        self.queue(item, usage, translation)
    }

    fn queue(&mut self, mut item: Item, usage: bool, translation: bool) -> Result<bool> {
        let sentence = item.translation.as_ref().map(|(key, _)| key);
        let first = sentence.and_then(|k| self.sentences.get(k));
        let translation = translation && first.is_none();
        if (!usage && !translation) || !self.seen.insert(item.key.clone()) {
            return Ok(true);
        }
        // 游标定位在去重和历史凭证过滤之后，已翻过的证据不占本页预算。
        if let Some(after) = &self.after {
            if let Some(key) = sentence {
                self.sentences.entry(key.clone()).or_insert(None);
            }
            if after == &item.key {
                self.after = None;
            }
            return Ok(true);
        }
        if self.multiple {
            item.body["word"] = json!(item.word);
        }
        if let Some(Some(index)) = first {
            item.body["sameAs"] = json!(self.items[*index].key);
            let body = item.body.as_object_mut().context("证据格式无效")?;
            body.remove("source");
            body.remove("quote");
        }
        item.body["id"] = json!(item.key);
        item.body["checkUsage"] = json!(usage);
        item.body["checkTranslation"] = json!(translation);
        let size = item.body.to_string().chars().count();
        ensure!(
            !self.items.is_empty() || size <= self.budget,
            "首条证据需要至少 {size} 个字符，请增大 --max-chars"
        );
        if self.items.len() >= self.limit || size > self.budget - self.chars {
            self.more = true;
            return Ok(false);
        }
        self.chars += size;
        if let Some(key) = sentence {
            self.sentences
                .entry(key.clone())
                .or_default()
                .get_or_insert(self.items.len());
        }
        self.items.push(item);
        Ok(true)
    }

    fn check_cursor(&self) -> Result<()> {
        ensure!(
            self.after.is_none(),
            "未找到指定的待核证据，请核对取批参数或从头重新查看"
        );
        Ok(())
    }

    fn print(
        self,
        words: &IndexSet<String>,
        reports: &std::collections::HashMap<String, Report>,
    ) -> Result<()> {
        let mut out = io::BufWriter::new(io::stdout().lock());
        let context = |w: &str| {
            reports[w]
                .game(w)
                .map(|g| json!({"ipa":g[1],"senses":g[2]}))
        };
        let mut output = json!({"word":words[0],"entry":context(&words[0]),"count":self.items.len(),"chars":self.chars,"more":self.more});
        output["items"] = Value::Array(self.items.into_iter().map(|v| v.body).collect());
        if self.multiple {
            output["entries"] = json!(
                words
                    .iter()
                    .map(|w| (w, context(w)))
                    .collect::<BTreeMap<_, _>>()
            );
        }
        serde_json::to_writer(&mut out, &output)?;
        writeln!(out)?;
        out.flush()?;
        Ok(())
    }
}
// endregion

// region:Sources
fn record(row: &rusqlite::Row<'_>, project: &str) -> Result<Value> {
    let note: Option<String> = row.get(5)?;
    let source: Source = (
        row.get(0)?,
        row.get(1)?,
        row.get(2)?,
        row.get(3)?,
        row.get(4)?,
        note.as_deref()
            .map(serde_json::from_str)
            .transpose()?
            .flatten(),
    );
    let rec = sources::record(project, &source)?;
    ensure!(
        rec["version"] == row.get::<_, String>(6)?,
        "同构库原文版本不符 {project}/{}",
        source.0
    );
    Ok(rec)
}

fn originals(db: &Connection, packet: &mut Packet<'_>, game: &Value, meta: &Value) -> Result<()> {
    let mut member=db.prepare("SELECT member,ipa,senses,source_count,frequency FROM members JOIN terms USING(term) WHERE word=? AND project=?")?;
    let mut rows=db.prepare("SELECT id,en,zh,label,place,note,lower(hex(version)) FROM occurrences JOIN records USING(record) WHERE member=? AND project=? ORDER BY position")?;
    let mut projects = BTreeMap::new();
    for m in arr(&game[3])? {
        let project = string(&m[0])?;
        if m[1] == 0 && meta[project][1] == 0 {
            continue;
        }
        projects.insert(project, &m[1]);
    }
    for (project, freq) in projects {
        let (id, ipa, senses, count, frequency): (i64, String, String, i64, Option<i64>) = member
            .query_row([packet.word, project], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?, r.get(3)?, r.get(4)?))
            })
            .with_context(|| format!("缺少 {project}/{}，请先同步同构库", packet.word))?;
        ensure!(
            game[1] == ipa
                && game[2] == serde_json::from_str::<Value>(&senses)?
                && meta[project][1] == count
                && freq.as_i64() == frequency,
            "词条或出处数量不符，请先同步 {project}/{}",
            packet.word
        );
        let mut records = rows.query(rusqlite::params![id, project])?;
        let mut total = 0i64;
        while let Some(row) = records.next()? {
            let rec = record(row, project)?;
            total += 1;
            let (key, trans) = original_tasks(packet.word, &rec, &game[2]);
            let gap = !translated_original(&rec);
            let usage = !packet.tracked.passed(&key);
            let translation = gap || !packet.tracked.passed(&trans);
            if !usage && !translation {
                continue;
            }
            let body = json!({"kind":"original","needsChinese":gap,"source":rec});
            if !packet.queue(
                original_item(packet.word, &rec, (key, trans), body),
                usage,
                translation,
            )? {
                return Ok(());
            }
        }
        ensure!(count == total, "同构库关联缺失 {project}/{}", packet.word);
    }
    Ok(())
}

fn original_item(word: &str, rec: &Value, (key, trans): (String, String), body: Value) -> Item {
    let locator = json!(["original", rec["project"], rec["id"]]);
    Item {
        key,
        word: word.into(),
        identity: json!([word, "original", rec["project"], rec["id"]]),
        translation: Some((trans, locator)),
        body,
    }
}

fn examples(
    packet: &mut Packet<'_>,
    row: &Report,
    reader: &mut query::Evidence<'_>,
    db: Option<&Connection>,
) -> Result<()> {
    let word = packet.word;
    let mut single = db
        .map(|db| {
            db.prepare(
                "SELECT id,en,zh,label,place,note,lower(hex(version))
         FROM records r WHERE r.project=? AND r.id=? AND (? OR EXISTS(
             SELECT 1 FROM occurrences o JOIN members USING(member) JOIN terms USING(term)
             WHERE o.record=r.record AND word=?))",
            )
        })
        .transpose()?;
    let profiles = &reader.s.profiles;
    reader.visit_examples(word, row.game(word), |refs| {
        for group in quote_groups(word, &refs, row) {
            if !queue_example(packet, row, single.as_mut(), group, profiles)? {
                return Ok(false);
            }
        }
        Ok(true)
    })
}

fn queue_example(
    packet: &mut Packet<'_>,
    row: &Report,
    single: Option<&mut rusqlite::Statement<'_>>,
    group: QuoteGroup<'_>,
    profiles: &Value,
) -> Result<bool> {
    let word = packet.word;
    let r = group.first;
    let mut matched = None;
    if let (Some(stmt), Some((project, id))) = (single, r.game_locator()) {
        let mut rows = stmt.query((
            project,
            id,
            profiles[project]["fieldbookNotes"] == true,
            word,
        ))?;
        while let Some(row) = rows.next()? {
            let rec = record(row, project)?;
            if matches_original(r, &rec) {
                ensure!(matched.is_none(), "原句匹配多个版本 {project}/{id}");
                matched = Some(rec);
            }
        }
    }
    let originals = matched
        .as_ref()
        .filter(|rec| packet.tracked.passed(&task("translation", rec)));
    let (used, translated) = group.checks(
        word,
        row,
        &mut Proof::new(packet.tracked),
        originals.map(std::slice::from_ref).unwrap_or_default(),
    )?;
    if used && translated {
        return Ok(true);
    }
    let QuoteTasks {
        usage: key,
        translation: trans,
        quote,
        ..
    } = group.tasks;
    let mut ids = Vec::new();
    for locator in arr(&quote["locators"])? {
        let id: Value = serde_json::from_str(string(locator)?)?;
        ids.push(json!([id[0], id[1]]));
    }
    let q = r.sample();
    let identity = if ids.is_empty() {
        let fallback = if r.value[0].is_array() {
            if q[4][1][0].is_null() {
                q[1].clone()
            } else {
                q[4][1][0].clone()
            }
        } else {
            json!([q[3], q[1]])
        };
        json!([quote["owners"], q[0], fallback])
    } else {
        json!([quote["owners"], ids])
    };
    let gap = !translated_example(r);
    let mut body = json!({"kind":"example","needsChinese":gap,"entry":r.key,"quote":r.value,"sources":r.sources});
    if !group.others.is_empty() {
        body["also"] = json!(group.others.iter().map(|(other,_)|json!({"entry":other.key,"owners":other.owners(),"sources":other.sources})).collect::<Vec<_>>());
    }
    // 定向例句批次也使用原文键。写回后可从原文、例句和整词验收三个入口复用。
    if let (Some(rec), Some(game)) = (matched, row.game(word)) {
        let keys = original_tasks(word, &rec, &game[2]);
        let need_usage = !used && !packet.tracked.passed(&keys.0);
        return packet.queue(
            original_item(word, &rec, keys, body),
            need_usage,
            !translated,
        );
    }
    packet.queue(
        Item {
            key,
            word: word.into(),
            identity: json!([word, "example", identity]),
            translation: Some((trans, identity)),
            body,
        },
        !used,
        !translated,
    )
}

fn terms(packet: &mut Packet<'_>, row: &Report) -> Result<()> {
    for p in &row.projects {
        if let Some((key, input)) = project_task(packet.word, row, p)?
            && !packet.push(Item {
                key,
                word: packet.word.into(),
                identity: json!([packet.word, "project", input["marker"]]),
                translation: None,
                body: json!({"kind":"project","entry":p}),
            })?
        {
            return Ok(());
        }
    }
    // 最后才确认词头本身，避免把部分出处的通过当作整词通过。
    let head = packet.word;
    for game in row
        .games
        .iter()
        .filter(|g| spelling(g[0].as_str().unwrap()) != head)
        .chain(row.game(head))
    {
        let word = spelling(string(&game[0])?);
        if !packet.push(Item {
            key: game_usage(game)?,
            identity: json!([word, "game", game[0]]),
            word,
            translation: None,
            body: json!({"kind":"game","entry":game}),
        })? {
            break;
        }
    }
    Ok(())
}
// endregion

// region:Record
#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Answer {
    usage: Option<String>,
    translation: Option<String>,
}
type Answers = BTreeMap<String, Answer>;

fn retain(
    table: &mut serde_json::Map<String, Value>,
    key: &str,
    kind: &str,
    identity: &Value,
    reason: &str,
    word: Option<&str>,
) -> Result<()> {
    let mut answer = json!({"action":"retain","reason":reason});
    ensure!(
        !reason.trim().is_empty() && retained(&answer),
        "缺少有效校对依据 {key}"
    );
    if kind == "usage" && identity[1] == "original" {
        answer["original"] = json!({"project":identity[2],"id":identity[3]});
    }
    let digest = hash(&json!([kind, identity]).to_string());
    if let Some(prev) = table.get(key) {
        ensure!(
            !retained(&prev["answer"])
                && prev["identity"] == digest
                && prev["answer"]["action"] == "retain",
            "不可覆盖已有结论 {key}"
        );
    }
    let mut data = json!({"identity":digest,"answer":answer});
    if let Some(word) = word {
        data["word"] = json!(word);
    }
    table.insert(key.to_owned(), data);
    Ok(())
}

fn merge(mut data: Value, items: &[Item], answers: Answers) -> Result<Value> {
    ensure!(!answers.is_empty(), "没有待登记的结论");
    let table = data["incremental"]
        .as_object_mut()
        .context("校对记录无效")?;
    let by_id = items
        .iter()
        .map(|item| (item.key.as_str(), item))
        .collect::<HashMap<_, _>>();
    for (id, reply) in answers {
        let item = by_id
            .get(id.as_str())
            .with_context(|| format!("不属于当前批次或证据已变化 {id}"))?;
        ensure!(
            item.body["needsChinese"] != true,
            "请先补齐原文和中文，再同步并重取本批 {id}"
        );
        ensure!(
            reply.usage.is_some() || reply.translation.is_some(),
            "未填写校对结论 {id}"
        );
        if let Some(reason) = reply.usage {
            ensure!(item.body["checkUsage"] == true, "该义项已通过 {id}");
            retain(
                table,
                &id,
                "usage",
                &item.identity,
                &reason,
                Some(&item.word),
            )?;
        }
        if let Some(reason) = reply.translation {
            ensure!(
                item.body["checkTranslation"] == true,
                "无需重复登记译文 {id}"
            );
            let (key, identity) = item.translation.as_ref().context("该证据无译文任务")?;
            retain(table, key, "translation", identity, &reason, None)?;
        }
    }
    table.sort_keys();
    Ok(data)
}

fn process(s: &Store, args: &Args) -> Result<()> {
    let words = std::iter::once(&args.word)
        .chain(&args.with_words)
        .map(|w| spelling(w))
        .collect::<IndexSet<_>>();
    ensure!(!words.contains(""), "词形为空");
    let loader = s.text("shared/words.js")?;
    let (decisions, reports) = rayon::join(
        || -> Result<_> {
            let raw = s.text(DECISIONS)?;
            let index = DecisionIndex::load(s, &raw, false)?;
            Ok((index, args.record.is_some().then_some(raw)))
        },
        || -> Result<_> {
            let groups = query::exact(&words);
            let (c, rows) = query::lookup(s)?.for_review(s, &groups)?;
            query::gather(s, &c, &rows, &groups)
        },
    );
    let (index, raw) = decisions?;
    let reports = reports?;
    let mut packet = Packet::new(&words[0], Decisions::Indexed(&index), args);
    let mut reader = query::Evidence::new(s);
    let include_examples = matches!(args.scope, Scope::All | Scope::Examples);
    let mut collect = |db: Option<&Connection>| -> Result<()> {
        for word in &words {
            let row = reports.get(word).context("没有词条")?;
            packet.word = word;
            let game = row.game(word);
            if args.scope != Scope::Examples
                && let (Some(db), Some(game)) = (db, game)
            {
                originals(db, &mut packet, game, &reader.definition(word)?[4])?;
            }
            if !packet.more && include_examples {
                examples(&mut packet, row, &mut reader, db.filter(|_| game.is_some()))?;
            }
            if !packet.more && matches!(args.scope, Scope::All | Scope::Terms) {
                terms(&mut packet, row)?;
            }
            if packet.more {
                break;
            }
        }
        Ok(())
    };
    if args.scope != Scope::Terms && words.iter().any(|w| reports[w].game(w).is_some()) {
        corpus::snapshot(&s.root, |db, _| {
            collect(Some(db))?;
            Ok(Value::Null)
        })?;
    } else {
        collect(None)?;
    }
    ensure!(
        loader == s.text("shared/words.js")?,
        "发布版本已变化，请重新取批"
    );
    if let Some(path) = &args.record {
        let replies: Answers = serde_json::from_str(&local_input(s, path)?)?;
        let count = replies.len();
        let items = packet.items;
        let raw = raw.context("缺少登记所需的校对入口")?;
        let next = merge(serde_json::from_str(&raw)?, &items, replies)?;
        let mut output = serde_json::to_string_pretty(&next)?;
        output.push('\n');
        drop(next);
        // 仅在答案验证通过后整理正文。失败时不登记本批，重试仍可用原凭证。
        crate::example_texts::compact(s)?;
        storage::save(s, &hash(&raw), output)?;
        println!("{}", json!({"word":words[0],"recorded":count}));
        Ok(())
    } else {
        packet.check_cursor()?;
        packet.print(&words, &reports)
    }
}

pub fn run(root: &Path, args: Args) -> Result<()> {
    let work = || process(&Store::open(root)?, &args);
    if args.record.is_some() {
        claim::publish(root, work)
    } else {
        work()
    }
}
// endregion

#[cfg(test)]
mod tests {
    use super::*;
    fn args() -> Args {
        Args {
            word: "one".into(),
            with_words: vec![],
            limit: 1,
            pages: 1,
            max_chars: 24000,
            scope: Scope::All,
            after: None,
            record: None,
        }
    }
    fn item(key: &str) -> Item {
        Item {
            key: key.into(),
            word: "one".into(),
            identity: json!(["one", "game", "one"]),
            translation: None,
            body: json!({"kind":"game","text":"一"}),
        }
    }
    #[test]
    fn preview_pages_keep_sentences_local_and_skip_only_pending_items() -> Result<()> {
        let tracked = json!({"incremental":{}});
        let mut options = args();
        options.after = Some("a".into());
        options.limit = 2;
        options.with_words.push("two".to_owned());
        let mut page = Packet::new("one", &tracked, &options);
        let shared = |key: &str| {
            let mut row = item(key);
            row.translation = Some(("sentence".into(), json!(1)));
            row.body["quote"] = json!("共同例句");
            row
        };
        assert!(page.queue(shared("a"), false, false)?);
        assert!(page.check_cursor().is_err());
        assert!(page.push(shared("a"))?);
        page.check_cursor()?;
        assert!(page.items.is_empty());
        assert_eq!(page.chars, 0);
        assert!(page.push(shared("a"))?);
        assert!(page.queue(shared("duplicate"), false, true)?);
        assert!(page.push(shared("b"))?);
        assert!(page.push(shared("c"))?);
        assert!(!page.push(item("d"))?);
        assert!(page.more);
        assert_eq!(page.items[0].body["id"], "b");
        assert_eq!(page.items[0].body["quote"], "共同例句");
        assert_eq!(page.items[0].body["checkTranslation"], false);
        assert_eq!(page.items[1].body["sameAs"], "b");
        assert!(page.items[1].body.get("quote").is_none());
        Ok(())
    }

    #[test]
    fn page_limits_and_preview_cursor() {
        use clap::Parser;
        #[derive(Parser)]
        struct Cli {
            #[command(flatten)]
            args: Args,
        }
        let defaults = Cli::try_parse_from(["batch", "one"]).unwrap().args;
        assert_eq!(
            (defaults.limit, defaults.pages, defaults.max_chars),
            (25, 1, 24000)
        );
        for arg in ["--pages", "--limit"] {
            for bad in ["0", "101"] {
                assert!(Cli::try_parse_from(["batch", "one", arg, bad]).is_err());
            }
        }
        for flag in ["--after", "--record"] {
            let options = Cli::try_parse_from([
                "batch", "one", "--limit", "100", "--pages", "100", flag, "a",
            ])
            .unwrap()
            .args;
            assert_eq!(options.limit * options.pages, 10_000);
        }
        let bad = Cli::try_parse_from(["batch", "one", "--after", "a", "--record", "proof.json"]);
        assert_eq!(
            bad.err().unwrap().kind(),
            clap::error::ErrorKind::ArgumentConflict
        );
    }

    #[test]
    fn merged_pages_record_by_id_and_resume_at_the_next_item() -> Result<()> {
        let data = json!({"incremental":{}});
        let mut options = args();
        options.limit = 100;
        options.pages = 100;
        options.max_chars = 50_000_000;
        let mut packet = Packet::new("one", &data, &options);
        let mut answers = Answers::new();
        for i in 0..10_000 {
            let key = i.to_string();
            assert!(packet.push(item(&key))?);
            answers.insert(
                key,
                Answer {
                    usage: Some("已核对当前用法".into()),
                    translation: None,
                },
            );
        }
        assert!(!packet.more);
        assert!(!packet.push(item("next"))?);
        assert!(packet.more);
        assert_eq!(packet.items.len(), 10_000);
        assert!(
            merge(
                data.clone(),
                &packet.items,
                serde_json::from_value(json!({"next":{"usage":"不属于当前批次"}}))?
            )
            .is_err()
        );
        let saved = merge(data.clone(), &packet.items, answers)?;
        assert_eq!(saved["incremental"].as_object().unwrap().len(), 10_000);
        let mut resumed = Packet::new("one", &saved, &options);
        options.after = Some(packet.items.last().unwrap().key.clone());
        let mut preview = Packet::new("one", &data, &options);
        for row in &packet.items {
            assert!(resumed.push(item(&row.key))?);
            assert!(preview.push(item(&row.key))?);
        }
        preview.check_cursor()?;
        for mut page in [resumed, preview] {
            assert!(page.push(item("next"))?);
            assert_eq!(page.items.len(), 1);
            assert_eq!(page.items[0].key, "next");
            assert!(!page.more);
        }
        Ok(())
    }

    #[test]
    fn count_characters_and_resume_without_skips() -> Result<()> {
        let data = json!({"version":1,"incremental":{}});
        let mut options = args();
        let mut first = Packet::new("one", &data, &options);
        assert!(first.push(item("a"))?);
        assert!(first.push(item("a"))?);
        assert!(!first.push(item("b"))?);
        assert_eq!(first.items.len(), 1);
        assert_eq!(first.chars, first.items[0].body.to_string().chars().count());
        let next = merge(
            data.clone(),
            &first.items,
            serde_json::from_value(json!({"a":{"usage":"核实用法"}}))?,
        )?;
        assert!(
            merge(
                data.clone(),
                &first.items,
                serde_json::from_value(json!({"wrong":{"usage":"已过期"}}))?
            )
            .is_err()
        );
        let mut resumed = Packet::new("one", &next, &options);
        assert!(resumed.push(item("a"))?);
        assert!(resumed.push(item("b"))?);
        assert_eq!(resumed.items[0].key, "b");
        options.limit = 20;
        options.pages = 100;
        options.max_chars = first.chars.try_into()?;
        let mut bounded = Packet::new("one", &data, &options);
        assert!(bounded.push(item("a"))?);
        assert!(!bounded.push(item("b"))?);
        options.max_chars -= 1;
        assert!(Packet::new("one", &data, &options).push(item("a")).is_err());
        Ok(())
    }
    #[test]
    fn repeated_sentence_keeps_each_words_usage_and_only_one_translation() -> Result<()> {
        let mut options = args();
        options.pages = 2;
        options.with_words.push("more".to_owned());
        let tracked = json!({"incremental":{}});
        let report = Report::default();
        let mut packet = Packet::new("one", &tracked, &options);
        let mut r = Reference {
            value: json!([["a"], ["用法例句", "One more.", "再来一个。"]]),
            sources: vec![json!({"collection":"Tatoeba","recordId":87})],
            key: None,
        };
        let mut make = |word: &str, r: &Reference| -> Result<QuoteTasks> {
            let tasks = quote_tasks(word, r, &report);
            packet.push(Item {
                key: tasks.usage.clone(),
                word: word.to_owned(),
                identity: json!([word, "example", 87]),
                translation: Some((tasks.translation.clone(), json!(87))),
                body: json!({"kind":"example","quote":r.value}),
            })?;
            Ok(tasks)
        };
        let a = make("one", &r)?;
        r.value[0] = json!(["b", "c"]);
        assert_eq!(make("one", &r)?.usage, a.usage);
        let b = make("more", &r)?;
        assert_ne!(a.usage, b.usage);
        assert_eq!(a.translation, b.translation);
        assert_eq!(packet.items.len(), 2);
        assert_eq!(packet.items[1].body["sameAs"], a.usage);
        assert!(packet.items[1].body.get("quote").is_none());
        assert_eq!(packet.items[1].body["checkTranslation"], false);
        assert_eq!(packet.items[1].body["checkUsage"], true);
        let saved = merge(
            tracked.clone(),
            &packet.items,
            serde_json::from_value(json!({&a.usage:{"usage":"数量","translation":"再要一个"}}))?,
        )?;
        let check = |r: &Reference| {
            example_checks(
                "more",
                r,
                &report,
                &mut Proof::new(&saved),
                &quote_tasks("more", r, &report),
                &[],
            )
        };
        assert_eq!(check(&r)?, (false, true));
        let mut changed = r.clone();
        changed.value[1][2] = json!("再多一个。");
        assert_eq!(check(&changed)?, (false, false));
        changed = r.clone();
        changed.sources[0]["recordId"] = json!(88);
        assert_eq!(check(&changed)?, (false, false));
        changed = r.clone();
        changed.value[1][1] = json!("One more!");
        assert_eq!(check(&changed)?, (false, false));
        let (old_u, old_t) = b.legacy.unwrap();
        let old = json!({"incremental":{old_u:{"answer":{"action":"retain","reason":"更多"}},old_t:{"answer":{"action":"retain","reason":"数量增加"}}}});
        assert_eq!(
            example_checks(
                "more",
                &r,
                &report,
                &mut Proof::new(&old),
                &quote_tasks("more", &r, &report),
                &[]
            )?,
            (true, true)
        );
        let mut other = r.clone();
        other.value[0] = json!(["d"]);
        let refs = [other, r, changed];
        let groups = quote_groups("more", &refs, &report);
        assert_eq!(groups.len(), 2);
        assert_eq!(
            groups[0].checks("more", &report, &mut Proof::new(&old), &[])?,
            (true, true)
        );
        assert_eq!(
            groups[1].checks("more", &report, &mut Proof::new(&old), &[])?,
            (false, false)
        );
        Ok(())
    }
    #[test]
    fn gta_name_explanation_reuses_only_matching_source_proofs() -> Result<()> {
        let mut r = Reference {
            key: Some("ebs".into()),
            value: json!([
                ["gta"],
                [
                    "游戏原文 · 游戏简中",
                    "EBS",
                    "EBS",
                    null,
                    ["ebs", ["7", 0], "界面代号"]
                ]
            ]),
            sources: vec![json!({"project":"gta","recordId":"7"})],
        };
        let rec = json!({"project":"gta","id":"7","en":"EBS","zh":"EBS","label":"游戏简中","note":["本站中文说明","界面代号"]});
        let senses = json!([[["gta"], "代号"]]);
        let row = Report {
            games: vec![json!(["ebs", "", senses])],
            ..Default::default()
        };
        let (usage, _) = original_tasks("ebs", &rec, &senses);
        let saved = json!({"incremental":{usage:{"answer":{"action":"retain","reason":"代号"}}}});
        let check = |r: &Reference| {
            example_checks(
                "ebs",
                r,
                &row,
                &mut Proof::new(&saved),
                &quote_tasks("ebs", r, &row),
                std::slice::from_ref(&rec),
            )
        };
        assert_eq!(check(&r)?, (true, true));
        let key = quote_tasks("ebs", &r, &row).translation;
        r.value[1][4][2] = json!("另一说明");
        assert_ne!(key, quote_tasks("ebs", &r, &row).translation);
        assert_eq!(check(&r)?, (false, false));
        r.value[1][4][2] = json!("界面代号");
        r.value[1][2] = json!("XYZ");
        assert!(!matches_original(&r, &rec));
        r.value[1][4][2] = Value::Null;
        assert!(!translated_example(&r));
        r.value[1]
            .as_array_mut()
            .unwrap()
            .push(json!(["本站校注", "补充背景"]));
        assert!(!translated_example(&r));
        Ok(())
    }
    #[test]
    fn original_usage_requires_the_same_word_and_senses() -> Result<()> {
        let r = Reference {
            key: None,
            value: json!([["a"], ["游戏原文", "One more.", "再来一个。"]]),
            sources: vec![json!({"project":"a","recordId":"7"})],
        };
        let rec = json!({"project":"a","id":"7","en":"One more.","zh":"再来一个。"});
        let senses = json!([[["a"], "一个"]]);
        let key = original_tasks("one", &rec, &senses).0;
        let saved = json!({"incremental":{key:{"answer":{"action":"retain","reason":"数量"}}}});
        let check = |word: &str, s: &Value| {
            let row = Report {
                games: vec![json!([word, "", s])],
                ..Default::default()
            };
            example_checks(
                word,
                &r,
                &row,
                &mut Proof::new(&saved),
                &quote_tasks(word, &r, &row),
                std::slice::from_ref(&rec),
            )
        };
        assert_eq!(check("one", &senses)?, (true, true));
        assert_eq!(check("more", &senses)?, (false, true));
        assert_eq!(check("one", &json!([[["a"], "第一"]]))?, (false, true));
        Ok(())
    }
    #[test]
    fn cross_entry_examples_require_real_translation_and_separate_usage() -> Result<()> {
        let mut r = Reference {
            key: Some("more".into()),
            value: json!([["a"], ["游戏原文 · 本站校译", "One more.", "再来一个。"]]),
            sources: vec![json!({"project":"a","recordId":"7"})],
        };
        let rec = json!({"project":"a","id":"7","en":"One more.","zh":"","note":["本站校译","再来一个。"]});
        let senses = json!([[["b"], "一个"]]);
        let (usage, trans) = original_tasks("one", &rec, &senses);
        let row = Report {
            games: vec![json!(["one", "", senses]), json!(["more", "", senses])],
            example_originals: vec![rec.clone()],
            ..Default::default()
        };
        let check = |word: &str, r: &Reference, tracked: &Value| {
            example_checks(
                word,
                r,
                &row,
                &mut Proof::new(tracked),
                &quote_tasks(word, r, &row),
                &[],
            )
        };
        let mut saved =
            json!({"incremental":{&usage:{"answer":{"action":"retain","reason":"数量"}}}});
        assert_eq!(check("one", &r, &saved)?, (true, false));
        saved["incremental"][trans] = json!({"answer":{"action":"retain","reason":"已核译文"}});
        assert_eq!(check("one", &r, &saved)?, (true, true));
        assert_eq!(check("more", &r, &saved)?, (false, true));
        assert!(row.originals.is_none());
        r.value[1][2] = json!("换个译文");
        assert_eq!(check("one", &r, &saved)?, (false, false));
        r.value[1][2] = json!("再来一个。");
        r.sources[0]["role"] = json!("authored");
        assert_eq!(check("one", &r, &saved)?, (false, false));
        r.sources.push(json!({"project":"a","recordId":"8"}));
        assert!(r.game_locator().is_none());
        let mut partial = rec;
        partial["note"][0] = json!("本站节译");
        assert!(!translated_original(&partial));
        Ok(())
    }
    #[test]
    fn partial_example_proofs_are_reused_per_field() -> Result<()> {
        let quote = Reference {
            key: Some("one".into()),
            value: json!([["test"], ["游戏原文", "One.", "一个。"]]),
            sources: vec![json!({"project":"test","recordId":"1"})],
        };
        let group = grouped(&quote);
        let data = json!({"incremental":{}, "grouped":{&group:{"decisions":{
            "usage:one":{"action":"retain","reason":"数词"}
        }}}});
        let report = Report::default();
        let tasks = quote_tasks("one", &quote, &report);
        let check = |records: &[Value]| {
            example_checks(
                "one",
                &quote,
                &report,
                &mut Proof::new(&data),
                &tasks,
                records,
            )
        };
        assert_eq!(check(&[])?, (true, false));
        let mut record = json!({"project":"test","id":"1","en":"One.","zh":"一个。"});
        assert_eq!(check(std::slice::from_ref(&record))?, (true, true));
        record["zh"] = json!("第一。");
        assert_eq!(check(&[record])?, (true, false));
        Ok(())
    }

    #[test]
    fn keep_partial_proofs_and_reject_untranslated_records() -> Result<()> {
        let options = args();
        let data = json!({"version":1,"incremental":{}});
        let mut packet = Packet::new("one", &data, &options);
        let source = json!({"project":"game","id":"1","en":"One.","zh":"一个。"});
        let (key, trans) = original_tasks("one", &source, &Value::Null);
        let mut evidence = item(&key);
        evidence.identity = json!(["one", "original", "game", "1"]);
        evidence.translation = Some((trans.clone(), json!(["original", "game", "1"])));
        evidence.body["needsChinese"] = json!(true);
        packet.push(evidence)?;
        let reply = || serde_json::from_value(json!({&key:{"translation":"核实数量"}}));
        assert!(merge(data.clone(), &packet.items, reply()?).is_err());
        packet.items[0].body["needsChinese"] = json!(false);
        let saved = merge(data.clone(), &packet.items, reply()?)?;
        assert!(passed(&saved, &trans) && !passed(&saved, &key));
        let mut remaining = Packet::new("one", &saved, &options);
        remaining.push(packet.items.pop().unwrap())?;
        assert_eq!(remaining.items[0].body["checkTranslation"], false);
        let done = merge(
            saved.clone(),
            &remaining.items,
            serde_json::from_value(json!({&key:{"usage":"数词"}}))?,
        )?;
        assert_eq!(done["incremental"][&key]["answer"]["original"]["id"], "1");
        assert!(passed(&done, &trans) && passed(&done, &key));
        let (changed, same) = original_tasks("one", &source, &json!(["修订义项"]));
        assert_ne!(changed, key);
        assert_eq!(trans, same);
        Ok(())
    }
}
