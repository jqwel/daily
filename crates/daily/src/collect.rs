//! 将作品、专题和正文归一为词条与例句。词形顺序只分配一次，跨作品按编号归并。
use crate::{assemble, spelling, store::*, tokens};
use anyhow::{Context, Result, ensure};
use base64::{Engine, engine::general_purpose::STANDARD};
use indexmap::IndexMap;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::{HashMap, HashSet},
    fs::File,
    io::{BufWriter, Write},
};
use unicode_normalization::UnicodeNormalization;

#[derive(Default)]
pub struct Collections {
    pub projects: Value,
    pub games: Value,
    pub profiles: Value,
    pub rows: IndexMap<String, Vec<Vec<Value>>>,
    // 仅保存项目和行的位置，避免为每条联动重复保存作品名及 URL。
    pub links: HashMap<String, Vec<(usize, usize)>>,
    pub gta_urls: Vec<String>,
    pub inline: HashSet<String>,
    pub aliases: HashMap<String, Value>,
    pub lemmas: IndexMap<String, IndexMap<String, String>>,
    pub excluded: HashSet<String>,
    pub registers: HashSet<String>,
}
pub fn ratings(counts: impl Iterator<Item = usize>) -> HashMap<usize, usize> {
    let mut histogram = std::collections::BTreeMap::new();
    for n in counts {
        *histogram.entry(n).or_insert(0usize) += 1;
    }
    let mut pos = 0;
    for size in histogram.values_mut() {
        let n = *size;
        *size = 2 * pos + n - 1;
        pos += n;
    }
    let min = histogram.values().next().copied().unwrap_or_default();
    let span = histogram.values().next_back().copied().unwrap_or_default() - min;
    histogram
        .into_iter()
        .map(|(n, rank)| {
            (
                n,
                1 + (49 * (rank - min) + span / 2)
                    .checked_div(span)
                    .unwrap_or(49),
            )
        })
        .collect()
}
impl Collections {
    pub fn add(&mut self, id: &str, word: &str, url: String, attributes: Vec<Value>) {
        let project = self.rows.get_index_of(id).unwrap_or(self.rows.len());
        let refs = self
            .links
            .entry(spelling(word))
            .or_insert_with(|| Vec::with_capacity(1));
        if refs.iter().any(|(p, _)| *p == project) {
            return;
        }
        let rows = self.rows.entry(id.to_owned()).or_default();
        refs.push((project, rows.len()));
        let mut row = Vec::with_capacity(1 + usize::from(id != "gta") + attributes.len());
        row.push(json!(word));
        if id != "gta" {
            row.push(Value::String(url));
        } else {
            self.gta_urls.push(url);
        }
        row.extend(attributes);
        rows.push(row);
    }
    pub fn project(&mut self, id: &str, title: &str, game: bool) -> Result<()> {
        ensure!(self.projects.get(id).is_none(), "重复项目 {id}");
        self.projects[id] = json!(title);
        if game {
            self.games[id] = json!(title)
        }
        Ok(())
    }
}
// region:SentenceIds
pub fn hex(bytes: &[u8]) -> String {
    const DIGITS: &[u8; 16] = b"0123456789abcdef";
    let mut s = String::with_capacity(bytes.len() * 2);
    for b in bytes {
        s.push(DIGITS[(b >> 4) as usize] as char);
        s.push(DIGITS[(b & 15) as usize] as char)
    }
    s
}
pub fn hash(text: &str) -> String {
    hex(&Sha256::digest(text.as_bytes()))
}
pub fn registry(value: &Value) -> Result<Vec<String>> {
    if value.is_array() {
        return Ok(serde_json::from_value(value.clone())?);
    }
    ensure!(value["format"] == "sha256-base64-96", "例句编号格式错误");
    let blocks = arr(&value["blocks"])?;
    let mut ids = Vec::with_capacity(blocks.len() * 96);
    for (i, block) in blocks.iter().enumerate() {
        let bytes = STANDARD.decode(string(block)?)?;
        ensure!(
            !bytes.is_empty()
                && bytes.len() % 32 == 0
                && bytes.len() <= 3072
                && (i + 1 == blocks.len() || bytes.len() == 3072),
            "损坏的例句编号块 {i}"
        );
        ids.extend(bytes.as_chunks::<32>().0.iter().map(|v| hex(v)));
    }
    Ok(ids)
}
fn save_registry(store: &Store, ids: &[String]) -> Result<()> {
    let mut blocks = Vec::new();
    for group in ids.chunks(96) {
        let mut bytes = Vec::with_capacity(group.len() * 32);
        for h in group {
            ensure!(h.len() == 64 && h.is_ascii(), "错误例句摘要");
            for i in (0..64).step_by(2) {
                bytes.push(u8::from_str_radix(&h[i..i + 2], 16)?);
            }
        }
        blocks.push(STANDARD.encode(bytes));
    }
    store.write(
        &format!("{EX}/sentence-ids.json"),
        &format!(
            "{:#}\n",
            json!({"format":"sha256-base64-96","blocks":blocks})
        ),
    )
}
// endregion
// region:Batch
fn split(en: &str, sort: bool) -> Value {
    let normalized = tokens::normalized(en);
    if !sort && tokens::is_simple(en) {
        return Value::String(normalized);
    }
    let mut list = tokens::words(en);
    if sort {
        list.sort_unstable_by(|a, b| a.encode_utf16().cmp(b.encode_utf16()));
    }
    json!([hash(&normalized), list])
}
#[derive(Default)]
pub struct Term<'a> {
    pub id: &'a str,
    pub word: &'a str,
    pub ipa: &'a str,
    pub meaning: &'a str,
    pub count: usize,
    pub scene: &'a str,
    pub mask: usize,
    pub examples: Vec<Value>,
    pub primary: usize,
    pub evidence: Value,
    pub sources: usize,
    pub locations: Value,
    pub registers: Vec<Value>,
    pub locator: &'a str,
    pub old: &'a str,
}

const SIZE: usize = 4096;
pub struct Batch<'a> {
    pub s: &'a Store,
    pub c: Collections,
    work: tempfile::TempDir,
    blocks: Vec<BufWriter<File>>,
    header: Vec<u8>,
    ranks: IndexMap<String, String>,
    defs: IndexMap<String, Value>,
    local: Value,
    previous: Value,
    located: Value,
    ids: Vec<String>,
    samples: crate::definitions::Requests,
}
impl<'a> Batch<'a> {
    pub fn new(s: &'a Store) -> Result<Self> {
        let base = s.root.join(".local-game-inputs");
        std::fs::create_dir_all(&base)?;
        let work = tempfile::Builder::new()
            .prefix("daily-io-")
            .tempdir_in(base)?;
        let mut inactive = obj(&s.inactive)?.keys().cloned().collect::<Vec<_>>();
        if !s.active("gta") {
            inactive.push("missions".into())
        }
        let mut header = serde_json::to_vec(&(
            &s.folders[DEF],
            &s.folders[CAT],
            &s.folders[EX],
            &s.counts["definitions"],
            &s.counts["catalogue"],
            &s.counts["examples"],
            inactive,
            s.json("games/fieldbook/shared-senses.json")?,
        ))?;
        header.push(b'\n');
        let ids = registry(&s.json(&format!("{EX}/sentence-ids.json"))?)?;
        for chunk in ids.chunks(SIZE) {
            header.extend(b"registry\t");
            serde_json::to_writer(&mut header, chunk)?;
            header.push(b'\n');
        }
        let f = format!("{GTA}/local-game-examples.js");
        let local = if s.active("gta") && s.root.join(&f).is_file() {
            s.load(&f)?
        } else {
            Value::Null
        };
        let previous = if local.is_null() {
            s.json(&format!("{EX}/gta-tokens.json"))?
        } else {
            Value::Null
        };
        let mut c = Collections::default();
        c.project("atlas", "世界地图", false)?;
        Ok(Self {
            s,
            c,
            header,
            work,
            blocks: vec![],
            ranks: IndexMap::new(),
            defs: IndexMap::new(),
            local,
            previous,
            located: json!({}),
            ids,
            samples: Default::default(),
        })
    }
    pub fn definition(&mut self, word: &str, ipa: &str, meaning: &str) {
        if !ipa.is_empty() && !meaning.is_empty() {
            self.defs
                .entry(word.nfkc().collect::<String>().to_lowercase())
                .or_insert_with(|| json!([ipa.replace('/', ""), meaning]));
        }
    }
    pub fn passage(&mut self, title: &str, en: &str, zh: &str, url: &str, id: &str) -> Result<()> {
        ensure!(!en.is_empty() && !zh.is_empty(), "双语例句不完整 {title}");
        let mut row = vec![title, en, zh, url];
        if !id.is_empty() {
            row.push(id)
        }
        self.header.extend(b"passage\t");
        serde_json::to_writer(&mut self.header, &(split(en, false), row))?;
        self.header.push(b'\n');
        Ok(())
    }
    pub fn term(&mut self, t: Term<'_>) -> Result<()> {
        if self.s.profiles[t.id]["fieldbookNotes"] == true {
            self.samples.add(t.id, &t.evidence)?;
        }
        let key = spelling(t.word);
        ensure!(
            !key.is_empty()
                && !t.meaning.is_empty()
                && !t.ipa.is_empty()
                && t.primary < t.examples.len(),
            "无效词条 {} / {}",
            t.id,
            t.word
        );
        let entry = self.ranks.entry(key.clone());
        let rank = entry.index();
        let display = entry.or_insert_with(|| t.word.to_owned());
        let mut listing = vec![
            json!(t.id),
            json!(t.count),
            Value::Null,
            json!(t.scene),
            json!(t.mask),
        ];
        match t.id {
            "gta" => listing.push(json!(t.locator)),
            "missions" => listing.extend([json!(t.locator), json!(t.old)]),
            _ if display != t.word => listing.push(json!(t.word)),
            _ => {}
        }
        let mut tokens = Vec::with_capacity(t.examples.len());
        for sample in &t.examples {
            let reference = &sample[4];
            if reference.is_null() {
                tokens.push(split(string(&sample[1])?, false));
                continue;
            }
            let word = string(&reference[0])?;
            let rid = &reference[1][0];
            let id = if let Some(v) = rid.as_str() {
                v.to_owned()
            } else {
                rid.to_string()
            };
            let local = &self.local[word];
            let record = if local.is_null() {
                ensure!(self.previous["version"] == 5, "缺少 GTA 本地例句");
                self.previous["records"][&id].clone()
            } else {
                ensure!(local[0] == *rid, "GTA 例句版本不符 {word}");
                split(string(&local[1])?, true)
            };
            ensure!(record.is_array(), "缺少 GTA 例句 {id}");
            self.located[&id] = record.clone();
            tokens.push(record);
        }
        let block = rank / SIZE;
        if block == self.blocks.len() {
            self.blocks.push(BufWriter::with_capacity(
                128 * 1024,
                File::create(self.work.path().join(block.to_string()))?,
            ));
        }
        let out = &mut self.blocks[block];
        write!(out, "{rank}\t")?;
        serde_json::to_writer(
            &mut *out,
            &(
                t.word,
                key,
                listing,
                t.ipa
                    .split(", ")
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>(),
                t.meaning,
                t.examples,
                t.primary,
                t.evidence,
                t.sources,
                t.locations,
                t.registers,
                tokens,
            ),
        )?;
        out.write_all(b"\n")?;
        Ok(())
    }
    pub fn finish(
        mut self,
        text: &crate::shards::Versions,
    ) -> Result<(Collections, Vec<Value>, crate::shards::Folders)> {
        self.c.aliases = Default::default();
        let tag = self.s.json("shared/game-classifications.json")?;
        for group in ["credits", "register"] {
            let mut set = HashSet::new();
            for k in arr(&tag[group])? {
                let k = string(k)?;
                ensure!(
                    !k.is_empty()
                        && spelling(k) == k
                        && set.insert(k.to_owned())
                        && (!obj(&self.s.inactive)?.is_empty() || self.ranks.contains_key(k)),
                    "未知或重复的分类 {k}"
                );
            }
            if group == "credits" {
                self.c.excluded = set
            } else {
                self.c.registers = set
            }
        }
        self.c
            .excluded
            .extend(self.ranks.keys().filter(|k| k.starts_with('@')).cloned());
        for mut block in self.blocks {
            block.flush()?;
        }
        writeln!(self.header, "end\t[{},{}]", self.ranks.len(), SIZE)?;
        drop(self.ranks);
        drop(self.previous);
        drop(self.local);
        let assemble::Assembly {
            folders,
            rows,
            registry: (keys, added, _),
        } = assemble::run(
            if self.s.verify {
                assemble::Output::Verify
            } else {
                assemble::Output::Publish {
                    incremental: self.s.incremental,
                }
            },
            &self.s.root,
            self.samples.load(&self.s.root, text)?,
            self.work
                .path()
                .file_name()
                .and_then(|s| s.to_str())
                .context("临时目录错误")?,
            self.header.as_slice(),
        )?;
        drop(self.header);
        self.s.write(
            &format!("{EX}/gta-tokens.json"),
            &format!("{}\n", json!({"version":5,"records":self.located})),
        )?;
        drop(self.located);
        self.ids.extend(added);
        save_registry(self.s, &self.ids)?;
        drop(self.ids);
        let all = keys.iter().collect::<HashSet<_>>();
        self.defs.retain(|k, _| all.contains(k));
        self.s.write(
            &format!("{EX}/project-senses.json"),
            &format!("{}\n", serde_json::to_string(&self.defs)?),
        )?;
        self.c.rows.insert(
            "examples".to_string(),
            keys.into_iter()
                .filter(|k| {
                    !matches!(
                        k.as_str(),
                        "abuelita"
                            | "adios"
                            | "cabrónhas"
                            | "dios"
                            | "hombre"
                            | "mamacita"
                            | "mija"
                            | "muchacha"
                            | "mira"
                            | "pinche"
                            | "puta"
                            | "señor"
                            | "tapear"
                            | "vamos"
                            | "venga"
                    )
                })
                .map(|k| vec![Value::String(k)])
                .collect(),
        );
        Ok((self.c, rows, folders))
    }
}
// endregion
#[test]
fn scales() {
    assert_eq!(ratings([8, 8].into_iter())[&8], 50);
    assert_eq!(ratings([1, 1, 2, 3].into_iter())[&2], 30);
}

// 例句词典独立于例句倒排。重新分桶时只能用同一快照中的原始词典，避免边读边覆盖。
pub fn dictionary(s: &Store) -> Result<()> {
    use crate::shards::{bucket, key_rank};
    use rayon::prelude::*;
    let files = s.folders[EX]
        .keys()
        .filter(|k| k.starts_with("dictionary-"))
        .collect::<Vec<_>>();
    if files.is_empty() {
        return Ok(());
    }
    let count = num(&s.counts["examples"])?;
    let maps = files
        .par_iter()
        .map(|name| -> Result<serde_json::Map<String, Value>> {
            let text = s.text(&format!("{EX}/{name}"))?;
            Ok(serde_json::from_str(crate::shards::payload(&text)?)?)
        })
        .collect::<Result<Vec<_>>>()?;
    let mut parts = vec![serde_json::Map::new(); count];
    for (word, v) in maps.into_iter().flatten() {
        let part = &mut parts[bucket(&spelling(&word), count)];
        ensure!(!part.contains_key(&word), "重复例句词典词形 {word}");
        part.insert(word, v);
    }
    parts.into_par_iter().enumerate().try_for_each(|(i, part)| {
        let mut rows = part.into_iter().collect::<Vec<_>>();
        rows.sort_unstable_by(|(a, _), (b, _)| {
            key_rank(a)
                .cmp(&key_rank(b))
                .then_with(|| a.encode_utf16().cmp(b.encode_utf16()))
        });
        let value = Value::Object(rows.into_iter().collect());
        s.stage(
            EX,
            &format!("dictionary-{i}"),
            &format!("document.currentScript.records = {value};\n"),
        )
    })
}
