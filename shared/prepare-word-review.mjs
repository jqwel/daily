import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spelling} from './words.js';
import {withReviewIndex} from './review-index.mjs';
import {withOriginalStore} from './original-store.mjs';
import {withOriginalReader} from './review-originals.mjs';
import {reviewReport} from './review-report.mjs';

const args = process.argv.slice(2);
function option(flag) {
  const index = args.indexOf(flag);
  if (index < 0) return undefined;
  assertOption(args[index + 1], flag);
  return args.splice(index, 2)[1];
}
function assertOption(value, flag) {
  if (!value || value.startsWith('--')) throw new Error(flag + ' requires a value');
}
const expand = args.indexOf('--expand');
if (expand >= 0) args.splice(expand,1);
const sourcePath = option('--source');
const project = option('--project');
const [mode, inputPath, reportPath, familiesPath, ...extra] = args;
if (!['existing', 'import'].includes(mode) || !inputPath || !reportPath || extra.length) {
  throw new Error('Usage: node shared/prepare-word-review.mjs <existing|import> INPUT REPORT [FAMILIES_JSON] [--expand] [--source PATH] [--project ID]');
}
if ((sourcePath || project) && mode !== 'import') throw new Error('--source and --project require import mode');
if (project && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(project)) throw new Error('Invalid project ID');

const root = fileURLToPath(new URL('../', import.meta.url));
const localRoot = path.join(root, '.local-game-inputs');
const output = path.resolve(reportPath);
const relativeOutput = path.relative(localRoot, output);
if (!relativeOutput || relativeOutput.startsWith('..' + path.sep) || path.isAbsolute(relativeOutput)
    || path.extname(output) !== '.json') {
  throw new Error('Report must be a JSON file under .local-game-inputs/');
}
if ([inputPath, familiesPath].some(file => file && path.resolve(file) === output)) {
  throw new Error('Report must use a separate path from the input');
}

const read = file => fs.readFileSync(file, 'utf8').replace(/^\ufeff/, '');
const normalize = spelling;
function existingWords(markdown) {
  const lines = markdown.split(/\r?\n/);
  const heading = lines.findIndex(line => /^## 待校对词汇\s*$/.test(line));
  if (heading < 0) throw new Error('Missing 待校对词汇 heading');
  const words = [];
  for (const line of lines.slice(heading + 1)) {
    if (/^#{1,2}\s/.test(line)) break;
    const word = line.trim().replace(/^[-*+]\s+/, '').replace(/^`([^`]+)`$/, '$1');
    if (word) words.push(word);
  }
  return words;
}

const input = read(inputPath);
const candidates = new Map();
if (mode === 'import') withOriginalStore(root, save => {
  for (const [word, count, ipa, meaning, rows] of JSON.parse(input)) {
    const key = normalize(word);
    if (!key || candidates.has(key) || !Number.isSafeInteger(count) || count < 1 || !rows?.length) {
      throw new Error('Invalid or duplicate candidate: ' + word);
    }
    const records = save({project:project ?? 'unassigned',word:key,ipa:ipa ?? '',senses:meaning ?? '',
      frequency:count,count:rows.length},rows.map(([id,en,zh,,context]) => ({
        id:String(id ?? ''), en, zh:zh ?? '', place:typeof context === 'string' ? context : (JSON.stringify(context) ?? '')
      })));
    if (records.length !== rows.length) throw Error('候选词存在重复原文定位 '+word);
    const sources = records.map(({en,zh},i) => {
      const [id,,,location,context] = rows[i];
      return {id, sourcePath: location ?? sourcePath ?? inputPath, sourceIsInput: !location && !sourcePath, en, zh: zh ?? '',
        ...(context != null ? {context} : {}),
        needsTranslation: !/\p{Script=Han}/u.test(zh ?? '')};
    });
    candidates.set(key, {project: project ?? null, count, ipa, meaning, sources});
  }
}, {batch:[project,sourcePath,input]});

const relatedByWord = new Map(Object.entries(familiesPath ? JSON.parse(read(familiesPath)) : {})
  .map(([word, related]) => [normalize(word), related]));
const words = mode === 'import' ? [...candidates.keys()] : existingWords(input).map(normalize);
const report = withReviewIndex(root, index => {
  if (expand >= 0) for (const word of words) {
    const forms = index.family(word).forms.map(form=>form.replaceAll(' ','_'));
    relatedByWord.set(word,[...new Set([...forms,...(relatedByWord.get(word) ?? '').split(' ').filter(Boolean)])].join(' '));
  }
  const report = reviewReport(root, index, words, relatedByWord, mode === 'import' ? candidates : null);
  if (mode === 'existing') {
    withOriginalReader(root, read => {
      for (const [word, row] of Object.entries(report)) read(word, row, index.definition);
    });
  }
  return report;
});
fs.mkdirSync(path.dirname(output), {recursive: true});
fs.writeFileSync(output, JSON.stringify(report, null, 2) + '\n', {flag: 'wx'});
console.log('Entries:', Object.keys(report).length, 'example references:',
  Object.values(report).reduce((total, row) => total + row.references.length, 0));
