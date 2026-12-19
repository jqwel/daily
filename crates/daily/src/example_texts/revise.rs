//! 只改指定来源的本站译文，不原地改动其他记录也可能使用的共享正文。
use super::*;
use crate::sources::chinese;
use serde::Deserialize;

const FIELD: &str = "games/fieldbook/example-translations.json";

#[derive(Deserialize)]
#[serde(deny_unknown_fields)]
struct Edit {
    id: u64,
    en: String,
    old: String,
    zh: String,
}
#[derive(Default)]
struct Hits {
    gta: bool,
    field: usize,
    overrides: bool,
}
type Plan = BTreeMap<u64, (Edit, Hits)>;

fn parse(raw: &str) -> Result<Plan> {
    let mut plan = Plan::new();
    for edit in serde_json::from_str::<Vec<Edit>>(raw)? {
        let id = edit.id;
        ensure!(
            id > 0 && !edit.en.trim().is_empty() && chinese(&edit.zh) && edit.zh != edit.old,
            "无效的例句修订 {id}"
        );
        ensure!(
            plan.insert(id, (edit, Hits::default())).is_none(),
            "重复例句 {id}"
        );
    }
    ensure!(!plan.is_empty(), "没有例句修订");
    Ok(plan)
}

impl Edit {
    fn replace(&self, texts: &Texts, value: &mut Value) -> Result<bool> {
        let current = texts.body(value)?;
        if current == self.zh {
            return Ok(false);
        }
        ensure!(current == self.old, "例句 {} 旧译已变化", self.id);
        *value = json!(self.zh);
        Ok(true)
    }
}

fn update(texts: &Texts, plan: &mut Plan, layout: Layout, data: &mut Value) -> Result<bool> {
    let mut changed = false;
    match layout {
        Layout::Gta => {
            for row in arr(&data["examples"])? {
                if let Some((edit, hits)) = row[0].as_u64().and_then(|id| plan.get_mut(&id)) {
                    ensure!(
                        texts.body(&row[1])? == edit.en,
                        "例句 {} 英文已变化",
                        edit.id
                    );
                    hits.gta = true;
                }
            }
        }
        Layout::Translations => {
            for (id, (edit, hits)) in plan {
                if let Some(value) = data.get_mut(id.to_string()) {
                    hits.overrides = true;
                    changed |= edit.replace(texts, value)?;
                }
            }
        }
        Layout::Field | Layout::Date => {
            for row in data.as_array_mut().context("例句表无效")? {
                let (credit, en) = match layout {
                    Layout::Field => (&row[3][2], &row[3][0]),
                    Layout::Date => (&row[9], &row[3]),
                    _ => unreachable!(),
                };
                let Some((edit, hits)) = credit[0].as_u64().and_then(|id| plan.get_mut(&id)) else {
                    continue;
                };
                // 有中文原作者的译句不属于本站补译，不能用本站译文冒用其署名。
                ensure!(arr(credit)?.len() >= 6, "例句 {} 署名不完整", edit.id);
                if !credit[3].is_null() || credit[4].as_str().is_some_and(|v| !v.is_empty()) {
                    continue;
                }
                ensure!(texts.body(en)? == edit.en, "例句 {} 英文已变化", edit.id);
                hits.field += 1;
                let zh = if matches!(layout, Layout::Field) {
                    &mut row[3][1]
                } else {
                    &mut row[4]
                };
                changed |= edit.replace(texts, zh)?;
            }
        }
        Layout::Dogs => {}
    }
    Ok(changed)
}

fn finish(plan: &Plan, field: &mut Value) -> Result<()> {
    let map = field.as_object_mut().context("本站例句译文表无效")?;
    for (id, (edit, hits)) in plan {
        ensure!(!hits.overrides || hits.gta, "例句 {id} 缺少对应英文");
        ensure!(
            hits.field > 0 || hits.overrides,
            "没有可修订的本站译文 {id}"
        );
        if hits.field > 0 {
            if let Some(v) = map.get_mut(&id.to_string()) {
                edit.replace(&Texts::default(), v)?;
            } else {
                map.insert(id.to_string(), json!(edit.zh));
            }
        }
    }
    Ok(())
}

pub fn run(s: &Store, raw: &str, apply: bool) -> Result<()> {
    let mut plan = parse(raw)?;
    let table = if s.root.join(FILE).try_exists()? {
        Some(s.text(FILE)?)
    } else {
        None
    };
    let texts = table
        .as_deref()
        .map(Texts::parse)
        .transpose()?
        .unwrap_or_default();
    let mut changes = Vec::new();
    for (path, layout) in files(s)? {
        if matches!(layout, Layout::Dogs) {
            continue;
        }
        let src = s.text(&path)?;
        let body = payload(&path, &src)?;
        let mut data: Value = serde_json::from_str(body.get())?;
        if update(&texts, &mut plan, layout, &mut data).with_context(|| path.clone())? {
            let old = serde_json::from_str(body.get())?;
            let out = rewrite(&src, body, &old, &data)?;
            ensure!(
                serde_json::from_str::<Value>(payload(&path, &out)?.get())? == data,
                "回读失败 {path}"
            );
            changes.push((path, src, out));
        }
    }
    let old = s.text(FIELD)?;
    let mut field: Value = serde_json::from_str(&old)?;
    finish(&plan, &mut field)?;
    if field != serde_json::from_str::<Value>(&old)? {
        changes.push((
            FIELD.into(),
            old,
            format!("{}\n", serde_json::to_string_pretty(&field)?),
        ));
    }
    if apply && !changes.is_empty() {
        ensure!(
            match table {
                Some(raw) => s.text(FILE)? == raw,
                None => !s.root.join(FILE).try_exists()?,
            },
            "共享例句表已变化"
        );
        for (path, before, _) in &changes {
            ensure!(s.text(path)? == *before, "例句文件已变化 {path}");
        }
        // 每个文件原子替换。中断后同一份计划接受已写入的新译，继续处理剩余文件。
        for (path, before, after) in &changes {
            ensure!(s.text(path)? == *before, "例句文件已变化 {path}");
            s.write(path, after)?;
            ensure!(s.text(path)? == *after, "回读失败 {path}");
        }
    }
    println!(
        "{}",
        json!({"applied":apply,"records":plan.len(),"changed":changes.len()})
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    const INPUT: &str = r#"[{"id":7,"en":"Same.","old":"原译","zh":"新译"}]"#;
    #[test]
    fn edits_only_matching_site_translations() -> Result<()> {
        let texts = Texts::parse(r#"[[1,"Same."],[2,"原译"]]"#)?;
        let mut plan = parse(INPUT)?;
        let mut rows = json!([
            ["a", 0, 0, [1, 2, [7, "作者", 1, null, "", 0]]],
            ["b", 0, 0, [1, 2, [8, "作者", 1, null, "", 0]]],
            ["c", 0, 0, [1, 2, [7, "作者", 1, 14, "译者", 1]]]
        ]);
        assert!(update(&texts, &mut plan, Layout::Field, &mut rows)?);
        assert_eq!(rows[0][3], json!([1, "新译", [7, "作者", 1, null, "", 0]]));
        assert_eq!(rows[1][3][1], 2);
        assert_eq!(rows[2][3][1], 2);
        assert!(!update(&texts, &mut plan, Layout::Field, &mut rows)?);
        let mut date = json!([[
            "d",
            0,
            0,
            "Same.",
            "原译",
            1,
            1,
            1,
            1,
            [7, "作者", 1, null, "", 0]
        ]]);
        assert!(update(&texts, &mut plan, Layout::Date, &mut date)?);
        let mut gta = json!({"examples":[[7,1,"作者",1,null]]});
        update(&texts, &mut plan, Layout::Gta, &mut gta)?;
        let mut map = json!({"7":2,"8":2});
        assert!(update(&texts, &mut plan, Layout::Translations, &mut map)?);
        assert_eq!(map, json!({"7":"新译","8":2}));
        let mut field = json!({"7":"原译"});
        finish(&plan, &mut field)?;
        assert_eq!(field["7"], "新译");
        assert!(finish(&plan, &mut json!({"7":"别的译文"})).is_err());
        Ok(())
    }
    #[test]
    fn rejects_missing_records_conflicts_and_stale_edits() -> Result<()> {
        let mut plan = parse(INPUT)?;
        let texts = Texts::default();
        assert!(finish(&plan, &mut json!({})).is_err());
        assert!(parse(&format!("[{0},{0}]", &INPUT[1..INPUT.len() - 1])).is_err());
        assert!(parse(&INPUT.replace("新译", "other")).is_err());
        assert!(
            update(
                &texts,
                &mut plan,
                Layout::Gta,
                &mut json!({"examples":[[7,"Other."]]})
            )
            .is_err()
        );
        assert!(
            update(
                &texts,
                &mut plan,
                Layout::Translations,
                &mut json!({"7":"冲突"})
            )
            .is_err()
        );
        assert!(finish(&plan, &mut json!({})).is_err());
        Ok(())
    }
}
