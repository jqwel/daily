import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {readReviewDecisions, updateReviewDecisions} from './tracked-word-review.mjs';

export const pairedSourceReason = '英文与简中均按记录 ID 命中同一本地来源配对。';

// 关联索引可重建；校对结论、收据、未完成项不参与改表。显式整数主键在 VACUUM 后仍稳定。
export function migrateSourceIndex(db) {
  if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='report_links'").get()) return;
  db.exec('BEGIN IMMEDIATE');
  try {
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='report_links'").get()) {
      db.exec('COMMIT');
      return;
    }
    const legacy = db.prepare("SELECT 1 FROM sqlite_schema WHERE type='table' AND name='report_sources'").get();
    if (legacy) db.exec('ALTER TABLE indexed_reports RENAME TO previous_reports');
    db.exec(`
      CREATE TABLE indexed_reports (id INTEGER PRIMARY KEY, hash TEXT NOT NULL UNIQUE);
      CREATE TABLE source_locators (id INTEGER PRIMARY KEY, locator TEXT NOT NULL UNIQUE);
      CREATE TABLE source_words (id INTEGER PRIMARY KEY, word TEXT NOT NULL UNIQUE);
      CREATE TABLE report_links (report INTEGER NOT NULL REFERENCES indexed_reports,
        source INTEGER NOT NULL REFERENCES source_locators, term INTEGER NOT NULL REFERENCES source_words,
        PRIMARY KEY(report,source,term)) WITHOUT ROWID;
    `);
    if (legacy) {
      db.exec(`
        INSERT INTO indexed_reports(hash) SELECT hash FROM previous_reports ORDER BY hash;
        INSERT INTO source_locators(locator) SELECT DISTINCT locator FROM report_sources ORDER BY locator;
        INSERT INTO source_words(word) SELECT DISTINCT word FROM report_sources ORDER BY word;
        INSERT INTO report_links SELECT r.id,l.id,w.id FROM report_sources s
          CROSS JOIN indexed_reports r CROSS JOIN source_locators l CROSS JOIN source_words w
          WHERE s.report_hash=r.hash AND s.locator=l.locator AND s.word=w.word;
      `);
      const counts = db.prepare(`SELECT (SELECT count(*) FROM report_sources) AS before,
        (SELECT count(*) FROM report_links) AS after`).get();
      if (counts.before !== counts.after) throw Error('报告来源关联迁移不完整');
      db.exec('DROP TABLE report_sources; DROP TABLE previous_reports');
    }
    db.exec(`CREATE VIEW report_sources AS SELECT r.hash AS report_hash,l.locator,w.word FROM report_links x
      JOIN indexed_reports r ON r.id=x.report JOIN source_locators l ON l.id=x.source JOIN source_words w ON w.id=x.term;
      COMMIT`);
    if (legacy) db.exec('VACUUM');
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}

export function openReviewStore(directory, {reuseTracked = true} = {}) {
  fs.mkdirSync(directory, {recursive: true});
  const db = new DatabaseSync(path.join(directory, 'review.sqlite3'));
  db.exec(`
    PRAGMA busy_timeout = 60000;
    PRAGMA foreign_keys = ON;
    CREATE TABLE IF NOT EXISTS judgments (
      id TEXT PRIMARY KEY,
      identity TEXT,
      answer TEXT
    );
    CREATE INDEX IF NOT EXISTS judgments_identity ON judgments(identity) WHERE answer IS NOT NULL;
    CREATE TABLE IF NOT EXISTS usage_words (id TEXT PRIMARY KEY, word TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS receipts (name TEXT PRIMARY KEY);
  `);
  migrateSourceIndex(db);
  db.exec(`
    CREATE TEMP TABLE tracked_judgments (
      id TEXT PRIMARY KEY, identity TEXT NOT NULL, answer TEXT NOT NULL
    ) WITHOUT ROWID;
    CREATE INDEX temp.tracked_judgments_identity ON tracked_judgments(identity);
    CREATE TEMP VIEW effective_judgments AS
      SELECT id, identity, answer FROM tracked_judgments
      UNION ALL
      SELECT j.id, j.identity, j.answer FROM judgments j
      WHERE NOT EXISTS (SELECT 1 FROM tracked_judgments t WHERE t.id = j.id);
  `);
  const tracked = reuseTracked ? readReviewDecisions() : null;
  if (tracked) {
    const track = db.prepare('INSERT INTO tracked_judgments VALUES (?, ?, ?)');
    for (const [id, {identity, answer}] of Object.entries(tracked.incremental)) {
      if (answer.action !== 'retain' || answer.reason === pairedSourceReason) continue;
      track.run(id, identity, JSON.stringify(answer));
    }
  }
  const select = db.prepare('SELECT identity, answer FROM effective_judgments WHERE id = ?');
  const insert = db.prepare(`
    INSERT INTO judgments(id, identity, answer) VALUES (?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET
      identity = coalesce(judgments.identity, excluded.identity),
      answer = coalesce(judgments.answer, excluded.answer)
  `);
  const saveWord = db.prepare('INSERT OR IGNORE INTO usage_words VALUES (?, ?)');
  function put(id, identity, answer, word) {
    if (answer?.reason === pairedSourceReason) return;
    const previous = select.get(id);
    const value = answer == null ? null : JSON.stringify(answer);
    if (previous?.answer != null && value != null && previous.answer !== value) {
      throw new Error('Conflicting judgments for ' + id);
    }
    if (previous?.identity && identity && previous.identity !== identity) {
      throw new Error('Conflicting evidence identities for ' + id);
    }
    insert.run(id, identity ?? null, value);
    if (word) saveWord.run(id, word);
  }
  function transaction(work) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = work();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  // Older caches saved matching source pairs as editorial judgments.
  const sourceMigration = 'migration:source-pair-is-not-translation';
  if (!db.prepare('SELECT 1 FROM receipts WHERE name = ?').get(sourceMigration)) transaction(() => {
    if (db.prepare('INSERT OR IGNORE INTO receipts(name) VALUES (?)').run(sourceMigration).changes) {
      db.prepare("DELETE FROM judgments WHERE json_extract(answer, '$.reason') = ?").run(pairedSourceReason);
    }
  });
  const imported = new Set(db.prepare('SELECT name FROM receipts').all().map(row => row.name));
  const files = fs.readdirSync(directory).filter(name => /^[a-f0-9]{64}\.json$/u.test(name) && !imported.has(name));
  if (files.length) transaction(() => {
    const addReceipt = db.prepare('INSERT OR IGNORE INTO receipts(name) VALUES (?)');
    for (const name of files) {
      const raw = fs.readFileSync(path.join(directory, name), 'utf8');
      if (createHash('sha256').update(raw).digest('hex') + '.json' !== name) {
        throw new Error('Corrupt review receipt: ' + name);
      }
      for (const [id, answer] of Object.entries(JSON.parse(raw))) put(id, null, answer);
      addReceipt.run(name);
    }
  });

  function classify(tasks) {
    const input = JSON.stringify([...tasks].map(([id, task]) => [id, task.identity]));
    return transaction(() => {
      // Old receipts have content hashes only. An exact match establishes their identity.
      db.prepare(`
        UPDATE judgments SET identity = task.value ->> 1
        FROM json_each(?) AS task
        WHERE judgments.id = task.value ->> 0 AND judgments.identity IS NULL
      `).run(input);
      const rows = db.prepare(`
        SELECT task.value ->> 0 AS id, coalesce(tracked.answer, current.answer) AS answer,
          current.id IS NOT NULL AND tracked.id IS NULL AND current.answer IS NULL AS deferred,
          CASE WHEN tracked.id IS NOT NULL OR current.answer IS NOT NULL THEN 'reviewed'
            WHEN EXISTS (SELECT 1 FROM tracked_judgments old WHERE old.identity = task.value ->> 1)
              OR EXISTS (SELECT 1 FROM judgments old
                WHERE old.identity = task.value ->> 1 AND old.answer IS NOT NULL) THEN 'changed'
            WHEN current.id IS NOT NULL THEN 'incomplete'
            ELSE 'never' END AS status
        FROM json_each(?) AS task
        LEFT JOIN tracked_judgments tracked ON tracked.id = task.value ->> 0
        LEFT JOIN judgments current ON current.id = task.value ->> 0
      `).all(input);
      return {
        done: new Map(rows.filter(row => row.answer != null).map(row => [row.id, JSON.parse(row.answer)])),
        status: new Map(rows.map(row => [row.id, row.status])),
        deferred: new Set(rows.filter(row => row.deferred).map(row => row.id)),
      };
    });
  }
  function answers(ids) {
    return new Map(db.prepare(`
      SELECT j.id, j.answer FROM json_each(?) AS requested
      JOIN effective_judgments j ON j.id = requested.value WHERE j.answer IS NOT NULL
    `).all(JSON.stringify([...ids])).map(row => [row.id, JSON.parse(row.answer)]));
  }
  function indexSources(reportHash, sources) {
    transaction(() => {
      const row = db.prepare('INSERT OR IGNORE INTO indexed_reports(hash) VALUES (?)').run(reportHash);
      if (!row.changes) return;
      const input = JSON.stringify(sources());
      db.prepare('INSERT OR IGNORE INTO source_locators(locator) SELECT value ->> 0 FROM json_each(?)').run(input);
      db.prepare('INSERT OR IGNORE INTO source_words(word) SELECT value ->> 1 FROM json_each(?)').run(input);
      db.prepare(`INSERT OR IGNORE INTO report_links SELECT ?,l.id,w.id FROM json_each(?) j
        CROSS JOIN source_locators l CROSS JOIN source_words w
        WHERE l.locator=(j.value ->> 0) AND w.word=(j.value ->> 1)`).run(row.lastInsertRowid,input);
    });
  }
  function affectedWords(reportHash, locators) {
    return db.prepare(`
      SELECT DISTINCT locator, word FROM report_sources
      WHERE report_hash = ? AND locator IN (SELECT value FROM json_each(?))
    `).all(reportHash, JSON.stringify(locators));
  }
  function publish() {
    if (!reuseTracked) throw new Error('Only decisions from the normal review cache may be published');
    const rows = db.prepare('SELECT id, identity, answer, word FROM judgments LEFT JOIN usage_words USING(id) WHERE identity IS NOT NULL AND answer IS NOT NULL');
    return updateReviewDecisions(data => {
      let published = 0;
      for (const {id, identity, answer, word} of rows.iterate()) {
        if (Object.hasOwn(data.incremental, id)) continue;
        const decision = JSON.parse(answer);
        if (decision.action !== 'retain' || decision.reason === pairedSourceReason) continue;
        data.incremental[id] = {identity, answer: decision, ...(word ? {word} : {})};
        published++;
      }
      return {published};
    });
  }
  return {grouped: tracked?.grouped, classify, answers, put, transaction, indexSources, affectedWords, publish, close: () => db.close()};
}
