import {parseAssignment} from './word-review-sources.mjs';
import {libraryData} from './library-data.mjs';
import fs from 'node:fs';
import {spelling} from './words.js';

const rule = 'exact-unambiguous-contraction-v1';
const contractions = new Map([
  ["don't", ['do not', /\bdo not\b/iu]],
  ["didn't", ['did not', /\bdid not\b/iu]],
  ["can't", ['cannot', /\bcannot\b|不能/u]],
  ["won't", ['will not', /\bwill not\b/iu]],
  ["isn't", ['is not', /\bis not\b/iu]],
  ["aren't", ['are not', /\bare not\b/iu]],
  ["couldn't", ['could not', /\bcould not\b/iu]],
  ["wouldn't", ['would not', /\bwould not\b/iu]],
  ["haven't", ['have not', /\bhave not\b/iu]],
  ["hasn't", ['has not', /\bhas not\b/iu]],
  ["hadn't", ['had not', /\bhad not\b/iu]],
  ["i'm", ['I am', /\bi am\b/iu]],
  ["i'll", ['I will', /\bi will\b/iu]],
  ["i've", ['I have', /\bi have\b/iu]],
  ["you're", ['you are', /\byou are\b/iu]],
  ["you've", ['you have', /\byou have\b/iu]],
  ["we're", ['we are', /\bwe are\b/iu]],
  ["we've", ['we have', /\bwe have\b/iu]],
  ["they're", ['they are', /\bthey are\b/iu]],
]);
const patterns = new Map([...contractions.keys()].map(word =>
  [word, new RegExp("(?<![\\p{L}\\p{N}'-])" + word + "(?![\\p{L}\\p{N}'-])", 'gu')]));

function coveredContractions() {
  const directory = new URL('../', import.meta.url);
  const {value:catalogue} = parseAssignment(libraryData().games);
  const overrides = JSON.parse(fs.readFileSync(new URL('games/fieldbook/shared-senses.json', directory), 'utf8'));
  const covered = new Map();
  for (const [display, , senses, listings] of catalogue) {
    const word = spelling(display);
    const definition = contractions.get(word);
    if (!definition) continue;
    const [expansion, glossPattern] = definition;
    const reviewedSenses = Object.hasOwn(overrides, word) ? overrides[word] : [];
    const hasCoverage = listings.every(([owner]) => {
      const revised = reviewedSenses.filter(([owners]) => owners.includes(owner));
      const available = revised.length ? revised : senses.filter(([owners]) => owners.includes(owner));
      return available.some(([, gloss]) => glossPattern.test(gloss));
    });
    if (hasCoverage) covered.set(word, expansion);
  }
  return covered;
}

export function matchesContraction(word, english) {
  if (!english || !contractions.has(word)) return false;
  const text = spelling(english);
  const hits = [...text.matchAll(patterns.get(word))];
  if (!hits.length) return false;
  return hits.every(hit => {
    const before = text.slice(0, hit.index);
    const after = text.slice(hit.index + word.length);
    if (word === "aren't" && /^\s+i\b/u.test(after)) return false;
    // Mentions of the spelling and noun uses require the sentence's context.
    if (/\b(?:a|an|the|word|term|spelling|contraction|say|says|said)\s+["“']?\s*$/u.test(before)) return false;
    return !/^["”']\s*(?:is|means|stands for|has)\b/u.test(after);
  });
}

export function applyGroupedReviewRules(db) {
  const covered = coveredContractions();
  const candidates = db.prepare(`
    SELECT DISTINCT r.id, r.word, q.en
    FROM refs r JOIN quote q USING(id)
    WHERE r.word IN (SELECT value FROM json_each(?))
  `);
  const save = db.prepare(`
    INSERT OR IGNORE INTO observations VALUES (?, ?, 'retain', ?)
  `);
  const clearStale = db.prepare(`
    WITH automatic AS (
      SELECT id, field, CASE WHEN json_valid(reason) THEN json_extract(reason, '$.rule') END AS version
      FROM observations WHERE field LIKE 'usage:%'
    )
    DELETE FROM observations
    WHERE (id, field) IN (
      SELECT id, field FROM automatic WHERE version LIKE 'exact-unambiguous-contraction-v%'
        AND (version <> ? OR substr(field, 7) NOT IN (SELECT value FROM json_each(?)))
    )
  `);
  const words = JSON.stringify([...covered.keys()]);
  let applied = 0;
  let matched = 0;
  db.exec('BEGIN IMMEDIATE');
  try {
    clearStale.run(rule, words);
    for (const {id, word, en} of candidates.iterate(words)) {
      if (!matchesContraction(word, en)) continue;
      matched++;
      const detail = JSON.stringify({rule, reason: '原句有独立匹配的固定缩约，现有义项覆盖其展开式。', expansion: covered.get(word)});
      applied += save.run(id, 'usage:' + word, detail).changes;
    }
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    throw error;
  }
  return {rules: {coveredWords: covered.size, matched, applied}};
}
