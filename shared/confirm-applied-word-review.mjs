import {createHash} from 'node:crypto';
import fs from 'node:fs';
import vm from 'node:vm';
import {updateReviewDecisions} from './tracked-word-review.mjs';
import {fieldbookNotes, gameSourcePath} from './word-review-sources.mjs';

const file = relative => new URL('../' + relative, import.meta.url);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

function readGame(project) {
  const folder = 'games/' + project + '/';
  const data = vm.runInNewContext(fs.readFileSync(file(folder + 'data.js'), 'utf8') + '\ngameEntries');
  const script = fs.readFileSync(file(gameSourcePath(project)), 'utf8');
  const notes = JSON.parse(script.slice(script.indexOf(' = ') + 3).trim().slice(0, -1));
  const entries = new Map();
  for (const row of data) for (const [id, en, zh, , origin] of row[6]) {
    const key = JSON.stringify([String(id), en]);
    if (entries.has(key) && entries.get(key)?.zh !== zh) entries.set(key, null);
    else if (!entries.has(key)) entries.set(key, {zh, origin});
  }
  return {entries, notes};
}

export function confirmAppliedGroupedChanges(db) {
  const games = new Map();
  const proposals = db.prepare(`
    SELECT q.id, q.en, q.zh, q.locators, o.reason
    FROM quote q JOIN observations o USING(id)
    WHERE q.kind = 'machine' AND o.field = 'translation' AND o.outcome = 'revise'
      AND EXISTS (SELECT 1 FROM refs WHERE refs.id = q.id)
  `);
  const translations = new Map();
  for (const quote of proposals.iterate()) {
    const detail = JSON.parse(quote.reason);
    const expected = detail.translation ?? detail.new;
    if (!expected) continue;
    const stored = JSON.parse(quote.locators);
    const sources = stored.map(JSON.parse);
    if (!sources.length || !sources.every(([, project, , id]) => fieldbookNotes.has(project) && id != null)) continue;
    let label = null;
    const applied = sources.every(([, project, , id]) => {
      if (!games.has(project)) games.set(project, readGame(project));
      const {entries, notes} = games.get(project);
      const key = JSON.stringify([String(id), quote.en]);
      const source = entries.get(key);
      const note = notes[key] ?? notes[id];
      if (!source || source.zh !== quote.zh || source.origin !== 'machine'
          || note?.[1] !== expected || (label && label !== note[0])) return false;
      label = note[0];
      return true;
    });
    if (!applied) continue;
    const id = hash([quote.en, expected, '游戏原文 · ' + label, null, stored]);
    translations.set(id, {sources, decision: {
      action: 'retain', reason: '已在原始记录的译注核对英文、记录 ID 与写回的中文。'
    }});
  }
  const sharedSenses = JSON.parse(fs.readFileSync(file('games/fieldbook/shared-senses.json'), 'utf8'));
  const usage = [];
  const usageProposals = db.prepare(`
    SELECT q.id, q.locators, o.field, o.reason
    FROM quote q JOIN observations o USING(id)
    JOIN observations s ON s.id = q.id AND s.field = 'source' AND s.outcome = 'matched'
    WHERE o.field LIKE 'usage:%' AND o.outcome = 'revise'
      AND EXISTS (SELECT 1 FROM refs WHERE refs.id = q.id AND refs.word = substr(o.field, 7))
  `);
  for (const {id, locators, field, reason} of usageProposals.iterate()) {
    const word = field.slice(6);
    const {meaning} = JSON.parse(reason);
    const sources = JSON.parse(locators).map(JSON.parse);
    const owners = [...new Set(sources.map(([, project]) => project))];
    if (!meaning || !owners.length || !owners.every(owner => owner && sharedSenses[word]?.some(
      ([projects, value]) => value === meaning && projects.includes(owner)))) continue;
    usage.push({id, sources, field, decision: {
      action: 'retain', reason: '已在语料源核对该作品写回的义项。',
      proof: {owners, meaning}
    }});
  }
  if (!translations.size && !usage.length) return {appliedTranslations: 0, appliedUsage: 0, published: 0};
  return updateReviewDecisions(data => {
    let published = 0;
    for (const {id, sources, field, decision} of [
      ...[...translations].map(([id, match]) => ({id, field: 'translation', ...match})),
      ...usage,
    ]) {
      data.grouped[id] ??= {sources, decisions: {}};
      if (Object.hasOwn(data.grouped[id].decisions, field)) continue;
      data.grouped[id].decisions[field] = decision;
      published++;
    }
    return {appliedTranslations: translations.size, appliedUsage: usage.length, published};
  });
}
