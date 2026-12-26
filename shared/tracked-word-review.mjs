import fs from 'node:fs';
import {fileURLToPath} from 'node:url';
import {writeChanged} from './write-generated-text.mjs';

const file = fileURLToPath(new URL('./word-review-decisions.json', import.meta.url));
const digest = /^[a-f0-9]{64}$/u;
const hasChinese = value => typeof value === 'string' && /\p{Script=Han}/u.test(value);

export function readReviewDecisions() {
  const data = JSON.parse(fs.readFileSync(file, 'utf8'));
  if (data.version !== 1 || !data.incremental || !data.grouped) throw new Error('Invalid tracked review data');
  for (const [id, item] of Object.entries(data.incremental)) {
    if (!digest.test(id) || !digest.test(item.identity) || !item.answer) throw new Error('Invalid incremental review decision: ' + id);
  }
  for (const [id, item] of Object.entries(data.grouped)) {
    if (!digest.test(id) || !Array.isArray(item.sources) || !item.decisions) throw new Error('Invalid grouped review decision: ' + id);
    for (const [field, decision] of Object.entries(item.decisions)) {
      if (!normalizeGroupedDecision(field, decision.action, decision)) throw new Error('Invalid grouped review field: ' + id + ' / ' + field);
    }
  }
  return data;
}

export function normalizeGroupedDecision(field, action, detail) {
  if (!detail || (field !== 'translation' && !/^usage:.+/u.test(field))) return null;
  const valueName = field === 'translation' ? 'translation' : 'meaning';
  const value = detail[valueName] ?? detail.new;
  if (!['retain', 'revise'].includes(action) || detail.rule || typeof detail.reason !== 'string' || !detail.reason.trim()
      || (action === 'revise' && !hasChinese(value))) return null;
  return {action, reason: detail.reason, ...(action === 'revise' ? {[valueName]: value} : {})};
}

function lockDecisions(lock) {
  const deadline = performance.now() + 5000;
  const wait = new Int32Array(new SharedArrayBuffer(4));
  for (;;) {
    try {
      return fs.openSync(lock, 'wx');
    } catch (error) {
      if (error.code !== 'EEXIST' || performance.now() >= deadline) throw error;
      Atomics.wait(wait, 0, 0, 100);
    }
  }
}

export function updateReviewDecisions(edit) {
  const lock = file + '.tmp';
  const descriptor = lockDecisions(lock);
  try {
    const decisions = readReviewDecisions();
    const updated = edit(decisions);
    for (const type of ['incremental', 'grouped']) {
      decisions[type] = Object.fromEntries(Object.entries(decisions[type]).sort(([a], [b]) => a.localeCompare(b)));
    }
    writeChanged(file, JSON.stringify(decisions, null, 2) + '\n');
    return updated;
  } finally {
    fs.closeSync(descriptor);
    fs.unlinkSync(lock);
  }
}

export function restoreGroupedReviewDecisions(db) {
  db.exec(`
    CREATE TEMP TABLE tracked_observations (
      id TEXT NOT NULL, field TEXT NOT NULL, outcome TEXT NOT NULL, reason TEXT NOT NULL,
      PRIMARY KEY (id, field)
    ) WITHOUT ROWID;
    CREATE TEMP VIEW effective_observations AS
      SELECT id, field, outcome, reason FROM tracked_observations
      UNION ALL
      SELECT o.id, o.field, o.outcome, o.reason FROM observations o
      WHERE NOT EXISTS (SELECT 1 FROM tracked_observations t WHERE t.id = o.id AND t.field = o.field);
  `);
  const save = db.prepare('INSERT INTO tracked_observations VALUES (?, ?, ?, ?)');
  const sensesFile = new URL('../games/fieldbook/shared-senses.json', import.meta.url);
  let senses;
  for (const [id, item] of Object.entries(readReviewDecisions().grouped)) {
    for (const [field, {action, proof, ...detail}] of Object.entries(item.decisions)) {
      if (action !== 'retain') continue;
      if (proof) {
        senses ??= JSON.parse(fs.readFileSync(sensesFile, 'utf8'));
        if (!field.startsWith('usage:') || !proof.owners.length || !proof.owners.every(owner =>
          senses[field.slice(6)]?.some(([owners, meaning]) => meaning === proof.meaning && owners.includes(owner)))) continue;
      }
      save.run(id, field, action, JSON.stringify(detail));
    }
  }
}

export function publishGroupedReviewDecisions(db) {
  const rows = db.prepare(`
    SELECT q.id, q.locators, o.field, o.outcome, o.reason
    FROM observations o JOIN quote q USING(id)
    WHERE o.outcome = 'retain'
      AND (o.field = 'translation' OR o.field LIKE 'usage:%')
      AND EXISTS (SELECT 1 FROM refs WHERE refs.id = q.id)
    ORDER BY q.id, o.field
  `);
  return updateReviewDecisions(data => {
    let published = 0;
    for (const {id, locators, field, outcome, reason} of rows.iterate()) {
      const sources = JSON.parse(locators).map(JSON.parse);
      if (!sources.some(([, , , recordId]) => recordId != null)) continue;
      const decision = normalizeGroupedDecision(field, outcome, JSON.parse(reason));
      if (!decision || decision.action !== 'retain') continue;
      data.grouped[id] ??= {sources, decisions: {}};
      if (Object.hasOwn(data.grouped[id].decisions, field)) continue;
      data.grouped[id].decisions[field] = decision;
      published++;
    }
    return {published};
  });
}
