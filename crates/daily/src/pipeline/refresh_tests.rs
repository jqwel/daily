use super::*;
use crate::gta_index;

const INDEX: &str = "games/gta-vi/lexicon/source-index/chunks/0.js";
const TRANSLATIONS: &str = "games/gta-vi/lexicon/example-translations.js";
const REVISION: &str = r#"[{"id":7,"en":"Example.","old":"原译","zh":"新译"}]"#;
const NOTE: &str = r#"[{"id":"a","offset":0,"en":"Text","zh":"文本","old":"","note":"校注"}]"#;

struct Fixture {
    _dir: tempfile::TempDir,
    s: Store,
    revisions: String,
    notes: String,
}

impl Fixture {
    fn new() -> Result<Self> {
        let base = Path::new(env!("CARGO_MANIFEST_DIR")).join("../../.local-game-inputs");
        fs::create_dir_all(&base)?;
        let dir = tempfile::tempdir_in(base)?;
        let s = Store {
            root: dir.path().canonicalize()?,
            verify: false,
            incremental: false,
            folders: [(gta_index::DIR.to_owned(), BTreeMap::new())].into(),
            profiles: json!({"gta":{}, "date-everything":{}}),
            inactive: json!({}),
            counts: json!({}),
        };
        s.write("shared/game-availability.json", "{}")?;
        s.write(
            "games/date-everything/data.js",
            "const dateEverythingEntries = [];",
        )?;
        s.write("games/fieldbook/example-translations.json", "{}")?;
        s.write(
            "games/gta-vi/lexicon/data.js",
            r#"const data = {"examples":[[7,"Example."]]};"#,
        )?;
        s.write(TRANSLATIONS, r#"const translations = {"7":"原译"};"#)?;
        s.write(
            INDEX,
            r#"document.currentScript.records = {"0":["a",1,0,0,2]};"#,
        )?;
        s.write(
            "games/gta-vi/lexicon/local-source/chunks/0.js",
            r#"const source = {"0":["a","Text","文本"]};"#,
        )?;
        let revisions = ".local-game-inputs/revisions.json";
        let notes = ".local-game-inputs/notes.json";
        s.write(revisions, REVISION)?;
        s.write(notes, NOTE)?;
        Ok(Self {
            revisions: s.root.join(revisions).to_string_lossy().into_owned(),
            notes: s.root.join(notes).to_string_lossy().into_owned(),
            s,
            _dir: dir,
        })
    }

    fn check(&self, applied: bool) -> Result<()> {
        assert_eq!(
            self.s.load(TRANSLATIONS)?["7"],
            if applied { "新译" } else { "原译" }
        );
        assert_eq!(
            self.s.load(INDEX)?["0"][5],
            if applied {
                json!("校注")
            } else {
                Value::Null
            }
        );
        Ok(())
    }
}

#[test]
fn project_refresh_preflights_both_plans_and_preserves_full_scope() -> Result<()> {
    let f = Fixture::new()?;
    let run = |projects: &[String], apply| {
        refresh_edits(
            &f.s,
            projects,
            vec![],
            Some(&f.revisions),
            Some(&f.notes),
            apply,
        )
    };
    let both = ["date-everything".into(), "gta".into()];
    assert!(run(&both[..1], true).is_err());
    assert!(run(&["gta".into(), "unknown".into()], true).is_err());
    assert!(run(&both, false)?.is_empty());
    f.check(false)?;
    fs::write(&f.revisions, REVISION.replace("原译", "已变化"))?;
    assert!(
        run(&both, true)
            .unwrap_err()
            .to_string()
            .contains("example-translations")
    );
    f.check(false)?;
    fs::write(&f.revisions, REVISION)?;
    fs::write(&f.notes, NOTE.replace("Text", "Changed"))?;
    assert!(
        run(&both, true)
            .unwrap_err()
            .to_string()
            .contains("chunks/0.js")
    );
    f.check(false)?;
    fs::write(&f.notes, NOTE)?;
    assert!(run(&both, true)?.is_empty());
    f.check(true)?;
    assert!(run(&both, true)?.is_empty());
    f.check(true)
}

#[test]
fn source_refresh_checks_all_locators_before_writing_and_reuses_ids() -> Result<()> {
    let f = Fixture::new()?;
    let dir = f.s.root.join(".local-game-inputs/review-index");
    fs::create_dir(&dir)?;
    let db = rusqlite::Connection::open(dir.join("originals-v2.sqlite3"))?;
    db.execute_batch(
        "CREATE TABLE coverage(project TEXT);
        INSERT INTO coverage VALUES ('gta'),('date-everything');
        CREATE TABLE links(project TEXT,id TEXT,word TEXT);
        INSERT INTO links VALUES ('date-everything','d','game');",
    )?;
    let run = |source: &str, notes: bool| {
        refresh_edits(
            &f.s,
            &[],
            vec![source.into(), source.into()],
            Some(&f.revisions),
            notes.then_some(f.notes.as_str()),
            true,
        )
    };
    assert!(
        run("date-everything#d", true)
            .unwrap_err()
            .to_string()
            .contains("gta#a")
    );
    assert!(run("date-everything#bad", false).is_err());
    f.check(false)?;
    db.execute("INSERT INTO links VALUES ('gta','a','text')", [])?;
    assert!(run("date-everything#bad", true).is_err());
    f.check(false)?;
    for _ in 0..2 {
        assert_eq!(
            run("date-everything#d", true)?,
            ["date-everything#d", "gta#a"]
        );
        f.check(true)?;
    }
    Ok(())
}
