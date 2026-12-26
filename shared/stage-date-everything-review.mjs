import {execFileSync} from 'node:child_process';
import {existsSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spelling} from './words.js';
import {writeGeneratedText} from './write-generated-text.mjs';

const [manifestArg, batch, reportArg, decisionsArg, ...extra] = process.argv.slice(2);
if (!manifestArg || !/^[a-z0-9][a-z0-9-]*$/u.test(batch ?? '') || !reportArg || !decisionsArg || extra.length) {
  throw new Error('Usage: node shared/stage-date-everything-review.mjs MANIFEST BATCH REPORT DECISIONS');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const manifestPath = path.resolve(manifestArg);
const work = path.dirname(manifestPath);
const local = path.relative(path.join(root, '.local-game-inputs'), manifestPath);
if (local === '..' || local.startsWith('..' + path.sep) || path.isAbsolute(local)) {
  throw new Error('Manifest must be in .local-game-inputs/');
}

const reportPath = path.resolve(reportArg);
const decisionsPath = path.resolve(decisionsArg);
if ([reportPath, decisionsPath].some(file => path.dirname(file) !== work)) {
  throw new Error('Report and decisions must be beside the manifest');
}
const read = file => JSON.parse(readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
const manifest = read(manifestPath);
if (Object.hasOwn(manifest.batches, batch)) throw new Error('Batch already registered: ' + batch);
const verifier = fileURLToPath(new URL('./check-word-review.mjs', import.meta.url));
const {ready} = JSON.parse(execFileSync(process.execPath, [verifier, 'check', reportPath, decisionsPath], {
  encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
}));
if (!ready.length) throw new Error('Batch has no reviewed entries');

const report = read(reportPath);
const {decisions} = read(decisionsPath);
const known = new Set(read(path.join(root, 'games/fieldbook/date-everything-reviewed.json'))
  .map(row => spelling(row.word)));
for (const item of Object.values(manifest.batches)) {
  for (const word of item.words) known.add(spelling(word));
}
const entries = {};
const notes = new Map();
for (const word of ready) {
  const row = report[word];
  if (!row.candidate || known.has(spelling(word))) throw new Error('Not a new candidate: ' + word);
  known.add(spelling(word));
  const {ipa, meaning, example, evidence} = decisions[word];
  entries[word] = {word, ipa, meaning, example: [example.en, example.zh]};
  for (const [index, source] of row.candidate.sources.entries()) {
    const verdict = evidence['source:' + index];
    if (verdict.action !== 'revise' || !verdict.translation) continue;
    if (notes.has(source.id) && notes.get(source.id) !== verdict.translation) {
      throw new Error('Conflicting translations for ' + source.id);
    }
    notes.set(source.id, verdict.translation);
  }
}
const item = {entries: batch + '-preview.json', translationNotes: batch + '-notes.json',
  reviewReport: path.basename(reportPath), reviewDecisions: path.basename(decisionsPath), words: ready};
const files = [[item.entries, entries], [item.translationNotes, Object.fromEntries(notes)]];
for (const [file] of files) {
  if (existsSync(path.join(work, file))) throw new Error('Output already exists: ' + file);
}
for (const [file, data] of files) writeGeneratedText(path.join(work, file), JSON.stringify(data, null, 2) + '\n');
manifest.batches[batch] = item;
writeGeneratedText(manifestPath, JSON.stringify(manifest, null, 2) + '\n');
console.log(JSON.stringify({entries: ready.length, translations: notes.size}));
