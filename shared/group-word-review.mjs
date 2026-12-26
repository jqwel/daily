import {groupedQuote} from './word-review-sources.mjs';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {DatabaseSync} from 'node:sqlite';
import {spelling} from './words.js';
import {verifyGroupedReviewSources} from './review-grouped-sources.mjs';
import {applyGroupedReviewRules} from './review-grouped-rules.mjs';
import {confirmAppliedGroupedChanges} from './confirm-applied-word-review.mjs';
import {publishGroupedReviewDecisions, restoreGroupedReviewDecisions} from './tracked-word-review.mjs';

const root = fileURLToPath(new URL('../.local-game-inputs/', import.meta.url));
const [command, directory, packetFile, ...options] = process.argv.slice(2);
const [argument] = options;
const maxQuotes = 100;
const maxCharacters = 24_000;
const maxPages = 20;
const emptyPacket = JSON.stringify({evidence: []}) + '\n';
const paginated = ['paginate', 'advance'].includes(command);
const [quoteArgument, characterArgument] = paginated ? options.slice(1) : options;
const pageLimit = paginated ? Number(argument ?? 4) : 1;
const limit = Number(quoteArgument ?? maxQuotes);
const characterBudget = Number(characterArgument ?? maxCharacters);
const validArgs = {
  collect: !packetFile,
  'verify-sources': !packetFile,
  'check-rules': !packetFile,
  'confirm-applied': !packetFile,
  publish: !packetFile,
  status: !packetFile,
  gate: !packetFile,
  packet: packetFile && options.length <= 2,
  paginate: packetFile && options.length <= 3,
  advance: packetFile && options.length <= 3,
  record: packetFile && options.length === 1,
  'record-local': packetFile && options.length === 1,
};
if (!directory || !Object.hasOwn(validArgs, command) || !validArgs[command]) {
  throw new Error('Usage: node shared/group-word-review.mjs collect|verify-sources|check-rules|confirm-applied|status|gate|publish RUN_DIR | packet RUN_DIR OUTPUT [SIZE] [CHARACTERS] | paginate|advance RUN_DIR OUTPUT_DIR [PAGES] [SIZE] [CHARACTERS] | record|record-local RUN_DIR PACKET ANSWERS');
}
if ((command === 'packet' || paginated) && (!Number.isSafeInteger(limit) || limit < 1 || limit > maxQuotes
    || !Number.isSafeInteger(characterBudget) || characterBudget < emptyPacket.length || characterBudget > maxCharacters)) {
  throw new Error(`Packet limits: 1–${maxQuotes} quotes and ${emptyPacket.length}–${maxCharacters} characters`);
}
if (!Number.isSafeInteger(pageLimit) || pageLimit < 1 || pageLimit > maxPages) {
  throw new Error(`Pagination supports 1–${maxPages} pages per run`);
}
function localPath(file) {
  const resolved = path.resolve(file);
  const relative = path.relative(root, resolved);
  if (!relative || path.isAbsolute(relative) || relative.split(path.sep).includes('..')) {
    throw new Error('Use a path under .local-game-inputs/: ' + file);
  }
  return resolved;
}
const folder = localPath(directory);
const packetPath = packetFile && localPath(packetFile);
const db = new DatabaseSync(path.join(folder, 'evidence-review.sqlite3'));
const hash = value => createHash('sha256').update(value).digest('hex');
const hasChinese = value => typeof value === 'string' && /\p{Script=Han}/u.test(value);
db.exec(`
  PRAGMA busy_timeout = 5000;
  PRAGMA journal_mode = WAL;
  PRAGMA foreign_keys = ON;
  CREATE TABLE IF NOT EXISTS quote (
    id TEXT PRIMARY KEY, en TEXT, zh TEXT, label TEXT NOT NULL,
    note TEXT, locators TEXT NOT NULL, kind TEXT NOT NULL
  ) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS refs (
    id TEXT NOT NULL, word TEXT NOT NULL, batch TEXT NOT NULL, direct INTEGER NOT NULL,
    PRIMARY KEY (id, word, batch)
  ) WITHOUT ROWID;
  CREATE INDEX IF NOT EXISTS refs_batch ON refs (batch);
  CREATE TABLE IF NOT EXISTS batches (name TEXT PRIMARY KEY, digest TEXT NOT NULL) WITHOUT ROWID;
  CREATE TABLE IF NOT EXISTS observations (
    id TEXT NOT NULL, field TEXT NOT NULL, outcome TEXT NOT NULL, reason TEXT NOT NULL,
    PRIMARY KEY (id, field)
  ) WITHOUT ROWID;
`);
restoreGroupedReviewDecisions(db);

function collect() {
  const names = fs.readdirSync(folder, {withFileTypes: true})
    .filter(item => item.isDirectory() && fs.existsSync(path.join(folder, item.name, 'report.json')))
    .map(item => item.name).sort();
  if (!names.length) throw new Error('No batch directories containing report.json');
  const active = new Set(names);
  const previous = db.prepare('SELECT digest FROM batches WHERE name = ?');
  const dropRefs = db.prepare('DELETE FROM refs WHERE batch = ?');
  const insertQuote = db.prepare('INSERT OR IGNORE INTO quote VALUES (?, ?, ?, ?, ?, ?, ?)');
  const insertRef = db.prepare(`
    INSERT INTO refs VALUES (?, ?, ?, ?) ON CONFLICT(id, word, batch)
    DO UPDATE SET direct = max(direct, excluded.direct)
  `);
  const save = db.prepare(`
    INSERT INTO batches VALUES (?, ?) ON CONFLICT(name) DO UPDATE SET digest = excluded.digest
  `);
  let rescanned = 0;
  for (const batch of names) {
    const raw = fs.readFileSync(path.join(folder, batch, 'report.json'));
    const digest = hash(raw);
    if (previous.get(batch)?.digest === digest) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      dropRefs.run(batch);
      for (const [word, row] of Object.entries(JSON.parse(raw.toString('utf8').replace(/^\ufeff/u, '')))) {
        for (const [index, reference] of row.references.entries()) {
          const source = row.referenceSources?.[index];
          const {id, en, zh, label, note, locators, kind} = groupedQuote(reference, source);
          insertQuote.run(id, en ?? null, zh ?? null, label, note ? JSON.stringify(note) : null, JSON.stringify(locators), kind);
          insertRef.run(id, word, batch, Number(Boolean(source?.word) && spelling(source.word) === spelling(word)));
        }
      }
      save.run(batch, digest);
      db.exec('COMMIT');
      rescanned++;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  const remove = db.prepare('DELETE FROM batches WHERE name = ?');
  for (const {name} of db.prepare('SELECT name FROM batches').all()) {
    if (active.has(name)) continue;
    db.exec('BEGIN IMMEDIATE');
    try {
      dropRefs.run(name);
      remove.run(name);
      db.exec('COMMIT');
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }
  return {rescanned};
}

function status() {
  const batches = db.prepare('SELECT count(*) AS n FROM batches').get().n;
  const groups = db.prepare(`
    WITH current AS (SELECT id, max(direct) AS direct FROM refs GROUP BY id)
    SELECT kind, count(*) AS total, sum(direct) AS direct,
      sum(t.outcome = 'retain') AS translationReviewed,
      sum(t.outcome = 'revise') AS translationProposed,
      sum(s.outcome = 'matched') AS sourceMatched
    FROM current JOIN quote USING(id)
    LEFT JOIN effective_observations t ON t.id = current.id AND t.field = 'translation'
    LEFT JOIN effective_observations s ON s.id = current.id AND s.field = 'source'
    GROUP BY kind ORDER BY kind
  `).all().map(row => ({...row, translationReviewed: row.translationReviewed ?? 0,
    translationProposed: row.translationProposed ?? 0, sourceMatched: row.sourceMatched ?? 0}));
  const proposedUsage = db.prepare(`
    WITH active AS (SELECT DISTINCT id, word FROM refs)
    SELECT count(*) AS n FROM active
    JOIN observations u ON u.id = active.id AND u.field = 'usage:' || active.word AND u.outcome = 'revise'
    WHERE NOT EXISTS (
      SELECT 1 FROM tracked_observations t WHERE t.id = u.id AND t.field = u.field
    )
  `).get().n;
  const pendingUsage = db.prepare(`
    WITH active AS (SELECT DISTINCT id, word FROM refs)
    SELECT count(*) AS n FROM active
    LEFT JOIN tracked_observations tu ON tu.id = active.id AND tu.field = 'usage:' || active.word
    LEFT JOIN observations u ON u.id = active.id AND u.field = 'usage:' || active.word
    WHERE coalesce(tu.outcome, u.outcome, '') NOT IN ('retain', 'revise')
  `).get().n;
  const fullyReviewed = db.prepare(`
    WITH current AS (SELECT DISTINCT id FROM refs)
    SELECT count(*) AS n FROM current c
    JOIN observations s ON s.id = c.id AND s.field = 'source' AND s.outcome = 'matched'
    LEFT JOIN tracked_observations tt ON tt.id = c.id AND tt.field = 'translation'
    LEFT JOIN observations t ON t.id = c.id AND t.field = 'translation'
    WHERE coalesce(tt.outcome, t.outcome, '') = 'retain'
      AND NOT EXISTS (
        SELECT 1 FROM refs r
        LEFT JOIN tracked_observations tu ON tu.id = r.id AND tu.field = 'usage:' || r.word
        LEFT JOIN observations u ON u.id = r.id AND u.field = 'usage:' || r.word
        WHERE r.id = c.id AND coalesce(tu.outcome, u.outcome, '') <> 'retain'
      )
  `).get().n;
  return {batches, fullyReviewed, pendingUsage, proposedUsage, groups};
}

function reviewPages() {
  const selected = db.prepare(`
    WITH current AS (SELECT id, max(direct) AS direct FROM refs GROUP BY id)
    SELECT q.*, coalesce(tt.outcome, t.outcome) AS translationOutcome, s.outcome AS sourceOutcome
    FROM current JOIN quote q USING(id)
    LEFT JOIN tracked_observations tt ON tt.id = q.id AND tt.field = 'translation'
    LEFT JOIN observations t ON t.id = q.id AND t.field = 'translation'
    LEFT JOIN observations s ON s.id = q.id AND s.field = 'source'
    WHERE q.kind <> 'no-english' AND (
      coalesce(tt.outcome, t.outcome, '') NOT IN ('retain', 'revise')
      OR EXISTS (
        SELECT 1 FROM refs r
        LEFT JOIN tracked_observations tu ON tu.id = r.id AND tu.field = 'usage:' || r.word
        LEFT JOIN observations u ON u.id = r.id AND u.field = 'usage:' || r.word
        WHERE r.id = q.id AND coalesce(tu.outcome, u.outcome, '') NOT IN ('retain', 'revise')
      )
    )
    ORDER BY EXISTS (
      SELECT 1 FROM observations deferred WHERE deferred.id = q.id AND deferred.outcome = 'pending'
        AND (deferred.field = 'translation' OR deferred.field LIKE 'usage:%')
        AND NOT EXISTS (
          SELECT 1 FROM tracked_observations settled
          WHERE settled.id = deferred.id AND settled.field = deferred.field
        )
    ), (q.kind = 'no-chinese') DESC, current.direct DESC,
      (q.kind = 'machine') DESC, q.id
  `);
  const usage = db.prepare(`
    SELECT r.word, max(r.direct) AS direct
    FROM refs r
    LEFT JOIN tracked_observations tu ON tu.id = r.id AND tu.field = 'usage:' || r.word
    LEFT JOIN observations u ON u.id = r.id AND u.field = 'usage:' || r.word
    WHERE r.id = ? AND coalesce(tu.outcome, u.outcome, '') NOT IN ('retain', 'revise')
    GROUP BY r.word ORDER BY direct DESC, r.word
  `);
  const pages = [];
  const oversized = [];
  let evidence = [];
  let characters = emptyPacket.length;
  let hasMore = false;
  function closePage() {
    pages.push(evidence);
    evidence = [];
    characters = emptyPacket.length;
  }
  for (const {id, en, zh, label, locators, note, translationOutcome, sourceOutcome} of selected.iterate()) {
    const quote = {
      id, en, zh, label, note: note && JSON.parse(note),
      sources: JSON.parse(locators).map(JSON.parse).map(([collection, project, sourcePath, recordId, location]) =>
        ({collection, project, sourcePath, recordId, location})),
      sourceOutcome, reviewTranslation: !['retain', 'revise'].includes(translationOutcome),
      words: usage.all(id),
    };
    const size = JSON.stringify(quote).length;
    if (emptyPacket.length + size > characterBudget) {
      oversized.push({id, characters: emptyPacket.length + size});
      continue;
    }
    if (evidence.length === limit || characters + Number(evidence.length > 0) + size > characterBudget) {
      closePage();
      if (pages.length === pageLimit) {
        hasMore = true;
        break;
      }
    }
    characters += Number(evidence.length > 0) + size;
    evidence.push(quote);
  }
  if (evidence.length) closePage();
  return {pages, oversized, hasMore};
}

function writePacket(file, evidence) {
  const body = JSON.stringify({evidence}) + '\n';
  fs.writeFileSync(file, body, {flag: 'wx'});
  return {dispatched: evidence.length, characters: body.length};
}

function packet() {
  const {pages, oversized, hasMore} = reviewPages();
  return {...writePacket(packetPath, pages[0] ?? []), oversized, hasMore};
}

function paginate() {
  const {pages, oversized, hasMore} = reviewPages();
  fs.mkdirSync(packetPath);
  const packets = pages.map((evidence, index) => {
    const file = 'page-' + String(index + 1).padStart(2, '0') + '.json';
    return {file, ...writePacket(path.join(packetPath, file), evidence)};
  });
  const manifest = {
    packets,
    dispatched: packets.reduce((total, item) => total + item.dispatched, 0),
    hasMore,
    oversized,
  };
  fs.writeFileSync(path.join(packetPath, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', {flag: 'wx'});
  return manifest;
}

function checkCurrentEvidence() {
  return {...collect(), ...verifyGroupedReviewSources(db), ...applyGroupedReviewRules(db)};
}

function releaseGate(summary) {
  const total = summary.groups.reduce((count, group) => count + group.total, 0);
  const pendingEvidence = total - summary.fullyReviewed;
  const ready = total > 0 && pendingEvidence === 0;
  if (!ready) process.exitCode = 1;
  return {ready, total, pendingEvidence};
}

function record() {
  const readJson = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/u, ''));
  const {evidence} = readJson(packetPath);
  const answers = readJson(localPath(argument));
  const offered = new Map(evidence.map(quote => [quote.id, quote]));
  const lookup = db.prepare('SELECT en, zh FROM quote WHERE id = ?');
  const activeQuote = db.prepare('SELECT 1 FROM refs WHERE id = ?');
  const active = db.prepare('SELECT 1 FROM refs WHERE id = ? AND word = ?');
  const sourceStatus = db.prepare("SELECT outcome FROM observations WHERE id = ? AND field = 'source'");
  const previous = db.prepare('SELECT outcome, reason FROM effective_observations WHERE id = ? AND field = ?');
  const save = db.prepare(`
    INSERT INTO observations VALUES (?, ?, ?, ?)
    ON CONFLICT(id, field) DO UPDATE SET outcome = excluded.outcome, reason = excluded.reason
    WHERE observations.outcome = 'pending'
  `);
  let recorded = 0;
  function persist(id, field, verdict, valueName, existingTranslation) {
    const {action, reason} = verdict;
    if (!['retain', 'revise', 'pending'].includes(action) || typeof reason !== 'string' || !reason.trim()
        || (action === 'revise' && !hasChinese(verdict[valueName]))
        || (field === 'translation' && action === 'retain' && !hasChinese(existingTranslation))) {
      throw new Error('Incomplete decision for ' + id + ' / ' + field);
    }
    if (action !== 'pending' && sourceStatus.get(id)?.outcome === 'different') {
      throw new Error('Original source differs. Refresh the evidence before completing ' + id);
    }
    const detail = JSON.stringify({reason, ...(action === 'revise' ? {[valueName]: verdict[valueName]} : {})});
    const stored = previous.get(id, field);
    if (stored?.outcome === action && stored.reason === detail) return;
    if (stored && stored.outcome !== 'pending') {
      throw new Error('Conflicting decision for ' + id + ' / ' + field);
    }
    save.run(id, field, action, detail);
    recorded++;
  }
  db.exec('BEGIN IMMEDIATE');
  try {
    for (const [id, answer] of Object.entries(answers)) {
      const quote = offered.get(id);
      const row = lookup.get(id);
      if (!quote || !row || row.en !== quote.en || row.zh !== quote.zh || !activeQuote.get(id)) {
        throw new Error('Quote is absent from the current reports: ' + id);
      }
      if (answer.translation) {
        if (!quote.reviewTranslation) throw new Error('Translation was already reviewed in the packet: ' + id);
        persist(id, 'translation', answer.translation, 'translation', row.zh);
      }
      const words = new Set(quote.words.map(item => item.word));
      for (const [word, verdict] of Object.entries(answer.usage ?? {})) {
        if (!words.has(word) || !active.get(id, word)) throw new Error('Word is absent from this quote: ' + word);
        persist(id, 'usage:' + word, verdict, 'meaning');
      }
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {recorded, ...(command === 'record' ? publishGroupedReviewDecisions(db) : {})};
}

try {
  const handlers = {
    collect, packet, paginate, record, 'record-local': record,
    advance: () => ({...checkCurrentEvidence(), ...paginate()}),
    gate: checkCurrentEvidence,
    publish: () => publishGroupedReviewDecisions(db),
    'verify-sources': () => verifyGroupedReviewSources(db),
    'check-rules': () => applyGroupedReviewRules(db),
    'confirm-applied': () => confirmAppliedGroupedChanges(db),
    status: () => ({}),
  };
  const result = handlers[command]();
  const summary = status();
  const gate = command === 'gate' ? releaseGate(summary) : {};
  console.log(JSON.stringify({...result, ...summary, ...gate}));
} finally {
  db.close();
}
