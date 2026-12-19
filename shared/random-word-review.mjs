import {createHash, randomInt} from 'node:crypto';
import {execFileSync} from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {libraryData} from './library-data.mjs';
import {withReviewIndex} from './review-index.mjs';
import {spelling} from './words.js';
import {parseAssignment} from './word-review-sources.mjs';
import {publishedWords} from './review-status.mjs';
import {writeGeneratedText} from './write-generated-text.mjs';

const workspace = fileURLToPath(new URL('../', import.meta.url));
const local = path.join(workspace, '.local-game-inputs');
const read = file => fs.readFileSync(file, 'utf8');
const json = file => JSON.parse(read(file).replace(/^\ufeff/u, ''));
const encode = value => JSON.stringify(value, null, 2) + '\n';
const fingerprint = value => createHash('sha256').update(value).digest('hex');
const normalize = id => id === 'missions' ? 'gta' : id;

function gameProjects() {
  const script = read(path.join(workspace, 'shared/word-index.js'));
  return Object.keys(JSON.parse(script.match(/^const gameWordProjects = (\{[^\r\n]+\});/mu)[1]));
}

export function pickGameWords(catalogue, projects, skip, size, draw = randomInt) {
  if (!Number.isSafeInteger(size) || size < 1 || size > 50) throw Error('Batch size must be 1–50');
  const used = new Set(skip);
  const pools = new Map([...new Set(projects.map(normalize))].map(project => [project, []]));
  for (const [name, , , listings] of catalogue) {
    const word = spelling(name);
    if (!word || used.has(word)) continue;
    for (const owner of new Set(listings.map(([id]) => normalize(id)))) pools.get(owner)?.push(word);
  }
  const selected = [];
  while (selected.length < size) {
    const available = [...pools.keys()].filter(owner => pools.get(owner).length);
    if (!available.length) break;
    while (available.length && selected.length < size) {
      const [project] = available.splice(draw(available.length), 1);
      const candidates = pools.get(project);
      while (candidates.length) {
        const index = draw(candidates.length);
        const word = candidates[index];
        candidates[index] = candidates.at(-1);
        candidates.pop();
        if (used.has(word)) continue;
        used.add(word);
        selected.push({project, word});
        break;
      }
    }
  }
  return selected;
}

function next(folder, settings, advance) {
  const snapshots = path.join(folder, 'samples');
  fs.mkdirSync(snapshots, {recursive: true});
  const names = fs.readdirSync(snapshots).filter(name => /^\d{6}\.json$/u.test(name)).sort();
  const state = names.map(name => json(path.join(snapshots, name)));
  let sample = state.at(-1);
  const run = sample && path.join(folder, sample.batch);
  if (settings.until && Date.now() >= Date.parse(settings.until)) {
    return {status: 'deadline', batches: state.length, lastBatch: sample?.batch ?? null};
  }
  if (!advance && sample && !fs.existsSync(path.join(run, 'decisions.json'))) {
    const config = path.join(run, 'run.json');
    if (fs.existsSync(config)) return command('resume', run);
    return start(folder, sample, settings);
  }
  const raw = libraryData(workspace).games;
  const {value: catalogue} = parseAssignment(raw);
  const done = new Set(state.flatMap(batch => batch.selected.map(item => item.word)));
  // 单个词头有结论不代表其例句和出处已通过，未完成的词仍可进入后续校对。
  for (const word of publishedWords(read(path.join(workspace,'shared/words.js')))) done.add(word);
  const selected = pickGameWords(catalogue, gameProjects(), done, settings.size);
  if (!selected.length) return {status:'exhausted', batches:state.length};
  const batch = String(state.length + 1).padStart(6, '0');
  sample = {batch, selected, inputVersion: fingerprint(raw), sampledAt: new Date().toISOString()};
  writeGeneratedText(path.join(snapshots, batch + '.json'), encode(sample));
  return start(folder, sample, settings);
}

function command(...args) {
  const result = execFileSync(process.execPath, [path.join(workspace, 'shared/run-word-review.mjs'), ...args],
    {cwd:workspace, encoding:'utf8'});
  return JSON.parse(result);
}

function start(folder, {batch, selected}, settings) {
  const words = path.join(folder, 'samples', batch + '.md');
  const families = path.join(folder, 'samples', batch + '-families.json');
  writeGeneratedText(words, '## 待校对词汇\n\n' + selected.map(({word}) => word).join('\n') + '\n');
  if (!fs.existsSync(families)) {
    const manual = settings.families ? json(settings.families) : {};
    const expanded = withReviewIndex(workspace,index=>Object.fromEntries(selected.map(({word})=>{
      const forms = index.family(word).forms.map(form=>form.replaceAll(' ','_'));
      return [word,[...new Set([...forms,...(manual[word] ?? [])])].join(' ')];
    })));
    writeGeneratedText(families, encode(expanded));
  }
  return {batch, selected, ...command('start', 'existing', words, path.join(folder, batch), '--families', families)};
}

function main([mode, directory, ...args]) {
  if (!['next', 'resume'].includes(mode) || !directory) {
    throw Error('Usage: random-word-review.mjs next RUN_DIR [--until ISO_TIME --size 1..50 --families FILE --advance] | resume RUN_DIR BATCH [QUEUE RESPONSE...]');
  }
  const folder = path.resolve(directory);
  const name = path.relative(local, folder);
  if (!name || path.isAbsolute(name) || name.split(path.sep).includes('..')) throw Error('Use a run directory under .local-game-inputs/');
  if (mode === 'resume') {
    const [batch, ...responses] = args;
    if (!/^\d{6}$/u.test(batch ?? '')) throw Error('Expected a six-digit batch number');
    console.log(JSON.stringify({batch, ...command('resume', path.join(folder, batch), ...responses)}));
    return;
  }
  const advanceAt = args.indexOf('--advance');
  if (advanceAt >= 0) args.splice(advanceAt, 1);
  const file = path.join(folder, 'sampling.json');
  fs.mkdirSync(folder, {recursive:true});
  const lock = path.join(folder, '.advance.lock');
  const fd = fs.openSync(lock, 'wx');
  try {
    let config = fs.existsSync(file) ? json(file) : {size: 21};
    if (args.length % 2) throw Error('Sampling options require values');
    for (let i = 0; i < args.length; i += 2) {
      const [flag, value] = args.slice(i, i + 2);
      if (flag === '--until' && /(?:Z|[+-]\d{2}:\d{2})$/u.test(value)) config.until = value;
      else if (flag === '--size') config.size = Number(value);
      else if (flag === '--families') config.families = path.resolve(value);
      else throw Error('Invalid sampling option: ' + flag);
    }
    if (config.until !== undefined && !Number.isFinite(Date.parse(config.until))) {
      throw Error('Provide --until with an explicit time zone');
    }
    if (!Number.isSafeInteger(config.size) || config.size < 1 || config.size > 50) throw Error('Batch size must be 1–50');
    writeGeneratedText(file, encode(config));
    console.log(JSON.stringify(next(folder, config, advanceAt >= 0)));
  } finally {
    fs.closeSync(fd);
    fs.unlinkSync(lock);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
