import {definitionText,locationPages} from './shard-store.mjs';
import {libraryData} from './library-data.mjs';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {existsSync, readFileSync, writeFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {definitionBucket, spelling} from './words.js';
import {shardRevisions,shardManifest} from './check-shard-diff.mjs';
import {gameReviewPages,parseAssignment} from './word-review-sources.mjs';

const [command, input, decisionsFile, output, ...extra] = process.argv.slice(2);
const root = fileURLToPath(new URL('../', import.meta.url));
const read = file => readFileSync(file, 'utf8').replace(/^\ufeff/, '');
const json = file => JSON.parse(read(file));
function writeChecklist(output, checks, manual) {
  const relative = path.relative(path.join(root, '.local-game-inputs'), path.resolve(output));
  assert.ok(relative && !relative.split(path.sep).includes('..') && !path.isAbsolute(relative),
    'Checklist must be under .local-game-inputs/');
  const unique = [...new Map(checks.map(check => [JSON.stringify(check), check])).values()];
  writeFileSync(output, JSON.stringify({checks: unique, manual}, null, 2) + '\n', {flag: 'wx'});
  console.log(JSON.stringify({checks: unique.length, manual: manual.length}));
}

if (command === 'plan-staged' && input && decisionsFile && output && extra.length === 1) {
  const report = json(input);
  const entries = json(decisionsFile);
  const notes = json(output);
  const checks = [];
  const located = new Set();
  for (const [word, entry] of Object.entries(entries)) {
    const candidate = report[word]?.candidate;
    assert.ok(candidate && entry.word === word, 'Missing staged source for ' + word);
    const owners = [candidate.project ?? 'date-everything'];
    const pages = gameReviewPages(word, owners);
    const [en, zh] = entry.example;
    checks.push({word, owners, meaning: entry.meaning, ipa: entry.ipa, en, zh, pages});
    for (const source of candidate.sources) {
      if (!Object.hasOwn(notes, source.id)) continue;
      located.add(source.id);
      checks.push({word, owners, sourceTranslation: true, recordId: source.id,
        en: source.en, zh: notes[source.id], pages});
    }
  }
  for (const id of Object.keys(notes)) assert.ok(located.has(id), 'Staged note has no source: ' + id);
  writeChecklist(extra[0], checks, []);
} else if (command === 'plan' && input && decisionsFile && output && !extra.length) {
  const bytes = readFileSync(input);
  const report = JSON.parse(bytes.toString('utf8').replace(/^\ufeff/, ''));
  const {reportHash, decisions} = json(decisionsFile);
  assert.equal(reportHash, createHash('sha256').update(bytes).digest('hex'), 'Decisions refer to another report');
  const checks = [];
  const manual = [];
  for (const [word, decision] of Object.entries(decisions)) {
    assert.ok(Object.hasOwn(report, word), 'Missing report word: ' + word);
    const row = report[word];
    if (decision.example && decision.meaning && decision.ipa && row.candidate) {
      assert.ok(row.candidate.project, 'Set the import project with --project before planning: ' + word);
      checks.push({word, owners: [row.candidate.project], meaning: decision.meaning, ipa: decision.ipa,
        en: decision.example.en, zh: decision.example.zh, pages: gameReviewPages(word, [row.candidate.project])});
    }
    for (const [id, verdict] of Object.entries(decision.evidence)) {
      if (verdict.action !== 'revise') continue;
      const [kind, index] = id.split(':');
      const ref = kind === 'example' ? row.references[index] : null;
      if (ref && Array.isArray(ref[0]) && verdict.translation) {
        const [owners, [, en, zh]] = ref;
        const locator = row.referenceSources?.[index];
        if (verdict.translation !== zh && locator?.word && en) {
          checks.push({word: locator.word, owners, en, zh: verdict.translation,
            sources: locator.sources, pages: gameReviewPages(locator.word, owners)});
        } else if (verdict.translation !== zh) {
          manual.push({word, evidence: id, reason: 'Missing indexed source locator'});
        }
      } else if (kind === 'source' && verdict.translation && row.candidate?.project) {
        const source = row.candidate.sources[index];
        if (source && source.zh !== verdict.translation) {
          const owners = [row.candidate.project];
          checks.push({word, owners, sourceTranslation: true, recordId: source.id, en: source.en,
            zh: verdict.translation, pages: gameReviewPages(word, owners)});
        }
      } else if (kind === 'game' && verdict.meaning && row.gameCatalogue[index]) {
        const [name, , senses, listings] = row.gameCatalogue[index];
        const owners = [...new Set(listings.map(([owner]) => owner))];
        if (!owners.every(owner => senses.some(([projects, meaning]) => projects.includes(owner) && meaning === verdict.meaning))) {
          checks.push({word: name, owners, meaning: verdict.meaning, pages: gameReviewPages(name, owners)});
        }
      } else {
        const target = kind === 'project' ? row.projects[index] : null;
        if (target && verdict.meaning && row.gameCatalogue.some(([name, , , listings], gameIndex) =>
          spelling(name) === spelling(target[1]) && listings.some(([owner]) => owner === target[0]) &&
          decision.evidence['game:' + gameIndex]?.meaning === verdict.meaning)) continue;
        manual.push({word, evidence: id, ...(target ? {project: target[0], entry: target[1]} : {}),
          reason: verdict.reason, meaning: verdict.meaning, translation: verdict.translation});
      }
    }
  }
  writeChecklist(output, checks, manual);
} else if (command === 'check' && input && !decisionsFile) {
  const {checks, manual} = json(input);
  const file = relative => path.join(root, relative);
  const locationPage = locationPages(file('games/date-everything'));
  const payloads = new Map();
  const payload = relative => {
    if (!payloads.has(relative)) {
      payloads.set(relative, parseAssignment(definitionText(read(file(relative)))).value);
    }
    return payloads.get(relative);
  };
  const wordsScript = read(file('shared/words.js'));
  const indexes = shardRevisions(wordsScript);
  const definitions = 'shared/game-words';
  const shardMap = shardManifest(name=>read(file(name)),definitions,indexes[definitions]);
  const data=libraryData(root);
  const lookup = parseAssignment(data.lookup).value;
  const catalogue = new Map(parseAssignment(data.games).value.map(row => [spelling(row[0]), row]));
  const shards = new Map();
  const errors = [];
  for (const check of checks) {
    try {
      for (const url of check.pages) assert.ok(existsSync(file(url.split('#')[0])), 'Missing page ' + url);
      const key = spelling(check.word);
      const catalogued = catalogue.get(key);
      assert.ok(catalogued, 'Missing combined catalogue entry');
      for (const project of check.owners) {
        assert.ok(lookup[project]?.some(([name]) => spelling(name) === key), 'Missing lookup entry for ' + project);
        assert.ok(catalogued[3].some(([owner]) => owner === project), 'Missing catalogue owner ' + project);
      }
      const bucket = definitionBucket(key);
      if (!shards.has(bucket)) {
        shards.set(bucket, payload(definitions + '/hashed/' + bucket + '.' + shardMap[bucket + '.js'] + '.js'));
      }
      const definition = shards.get(bucket)[key];
      assert.ok(definition, 'Missing published definition');
      if (check.ipa) {
        const readings = new Set(definition[0].map(ipa => ipa.replace(/^\/|\/$/gu, '')));
        const expected = check.ipa.replace(/^\/|\/$/gu, '').split(/,\s*/u);
        assert.ok(expected.every(ipa => readings.has(ipa)), 'Published IPA differs');
      }
      if (check.meaning) for (const owner of check.owners) {
        assert.ok(catalogued[2].some(([owners, sense]) => owners.includes(owner) && sense === check.meaning),
          'Published meaning differs for ' + owner);
      }
      if (check.sourceTranslation && check.owners[0] === 'date-everything') {
        const [, total, [, start, blockSize]] = definition[4]['date-everything'];
        assert.ok(Array.from({length: Math.ceil((start % blockSize + total) / blockSize)}, (_, page) => {
          const block = Math.floor(start / blockSize) + page;
          const first = Math.max(0, start - block * blockSize);
          const last = Math.min(blockSize, start + total - block * blockSize);
          return locationPage(block).slice(first, last).some(([id]) => id === check.recordId);
        }).some(Boolean), 'Missing source record ID');
        const folder = 'games/date-everything/local-source/';
        const locator = payload(folder + 'index.js')[key];
        assert.ok(locator, 'Missing local bilingual source locator');
        const records = payload(folder + (locator[2] || locator[0]) + '.js');
        const pages = Array.isArray(records) ? [records] : records.shards.map(id => payload(folder + id + '.js'));
        assert.ok(pages.some(rows => rows.some(([, en, zh, , note]) =>
          en === check.en && (zh === check.zh || note === check.zh))), 'Published source translation differs');
      } else if (check.en != null || check.zh != null) {
        assert.ok(definition[1].some(([owners, sample]) =>
          check.owners.every(owner => owners.includes(owner)) && sample[1] === check.en &&
          (sample[2] === check.zh || sample[5]?.[1] === check.zh)), 'Published bilingual example differs');
      }
    } catch (error) {
      errors.push({word: check.word, pages: check.pages, problem: error.message});
    }
  }
  console.log(JSON.stringify({passed: checks.length - errors.length, errors, manual}, null, 2));
  if (errors.length) process.exitCode = 1;
} else {
  throw new Error('Usage: node shared/verify-word-review.mjs plan REPORT DECISIONS CHECKLIST | plan-staged REPORT ENTRIES NOTES CHECKLIST | check CHECKLIST');
}
