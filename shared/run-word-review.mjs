import {execFileSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeGeneratedText} from './write-generated-text.mjs';

const [command, ...args] = process.argv.slice(2);
const root = fileURLToPath(new URL('../', import.meta.url));
const local = path.join(root, '.local-game-inputs');
const encode = value => JSON.stringify(value, null, 2) + '\n';
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
function localPath(file) {
  const resolved = path.resolve(file);
  const relative = path.relative(local, resolved);
  if (!relative || relative.split(path.sep).includes('..') || path.isAbsolute(relative)) {
    throw new Error('Use a path under .local-game-inputs/: ' + file);
  }
  return resolved;
}

function option(name, fallback) {
  const index = args.indexOf(name);
  if (index < 0) return fallback;
  const [, value] = args.splice(index, 2);
  if (!value || value.startsWith('--')) throw new Error('Missing value for ' + name);
  return value;
}
function run(script, ...parameters) {
  return execFileSync(process.execPath, [path.join(root, 'shared', script), ...parameters], {
    cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'],
  });
}
const review = (...parameters) => JSON.parse(run('incremental-word-review.mjs', ...parameters));

function advance(folder, config) {
  const report = path.join(folder, 'report.json');
  if (!fs.existsSync(report)) {
    const temporary = path.join(folder, 'report-' + randomUUID() + '.json');
    if (config.mode === 'report') {
      review('hydrate', config.input, temporary);
    } else {
      run('prepare-word-review.mjs', config.mode, config.input, temporary, ...config.reportOptions);
    }
    fs.renameSync(temporary, report);
  }
  const decisions = path.join(folder, 'decisions.json');
  if (fs.existsSync(decisions)) {
    console.log(encode({status: 'complete', decisions}).trimEnd());
    return;
  }
  const queue = path.join(folder, 'queue-' + randomUUID() + '.json');
  const summary = review('prepare', report, config.cache, queue, config.size,
    '--max-batches', config.packets, ...config.force);
  if (summary.pending === 0 && summary.waiting === 0 && summary.blocked === 0) {
    const temporary = path.join(folder, 'decisions-' + randomUUID() + '.json');
    let assembled;
    try {
      assembled = review('assemble', report, config.cache, temporary, ...config.force);
      run('check-word-review.mjs', 'check', report, temporary);
      fs.renameSync(temporary, decisions);
    } finally {
      fs.rmSync(temporary, {force: true});
      fs.rmSync(queue, {force: true});
    }
    console.log(encode({status: 'complete', decisions, ...summary, ...assembled}).trimEnd());
    return;
  }
  console.log(encode({status: summary.pending ? 'pending' : 'blocked', queue, ...summary}).trimEnd());
}

if (command === 'start') {
  const cache = localPath(option('--cache', path.join(local, 'review-cache')));
  const size = option('--size', '25');
  const packets = option('--packets', '4');
  const families = option('--families');
  const project = option('--project');
  const source = option('--source');
  const force = option('--force');
  const [mode, input, runDir] = args;
  if (!['existing', 'import', 'report'].includes(mode) || !input || !runDir || args.length !== 3) {
    throw new Error('Usage: run-word-review.mjs start <existing|import|report> INPUT RUN_DIR [options]');
  }
  if (mode !== 'import' && (project || source) || mode === 'report' && families) {
    throw new Error('Report options do not apply to this input mode');
  }
  if (![size, packets].every(value => Number.isSafeInteger(Number(value)) && Number(value) > 0)) {
    throw new Error('--size and --packets must be positive integers');
  }
  if (force && !/^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(force)) throw new Error('Invalid forced review name');
  const folder = localPath(runDir);
  fs.mkdirSync(path.dirname(folder), {recursive: true});
  try {
    fs.mkdirSync(folder);
  } catch (error) {
    if (error.code !== 'EEXIST' || fs.readdirSync(folder).length) throw error;
  }
  const config = {mode, input: path.resolve(input), cache, size, packets,
    force: force ? ['--force', force] : [],
    reportOptions: [...(families ? [path.resolve(families)] : []),
      ...(project ? ['--project', project] : []), ...(source ? ['--source', source] : [])]};
  writeGeneratedText(path.join(folder, 'run.json'), encode(config));
  advance(folder, config);
} else if (command === 'resume' && args.length >= 1 && args.length !== 2) {
  const [runDir, originalQueue, ...responses] = args;
  const folder = localPath(runDir);
  const config = read(path.join(folder, 'run.json'));
  if (originalQueue) {
    const queue = path.resolve(originalQueue);
    if (path.dirname(queue) !== folder || !/^queue-[a-f0-9-]+\.json$/u.test(path.basename(queue))) {
      throw new Error('Use the original queue from this run');
    }
    review('record', config.cache, queue, ...responses.map(file => path.resolve(file)));
  }
  advance(folder, config);
} else {
  throw new Error('Usage: run-word-review.mjs start MODE INPUT RUN_DIR [options] | resume RUN_DIR [QUEUE RESPONSE...]');
}
