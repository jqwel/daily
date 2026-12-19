import {spawn} from 'node:child_process';
import {existsSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import path from 'node:path';

const [checklist, ...flags] = process.argv.slice(2);
function option(flag) {
  const index = flags.indexOf(flag);
  if (index < 0) return null;
  const [, value] = flags.splice(index, 2);
  if (!value || value.startsWith('--')) throw Error(flag + ' requires a value');
  return value;
}
const reviewRun = option('--review-run');
const inputs = option('--dictionary-inputs') ?? process.env.DAILY_DICTIONARY_INPUTS;
const python = option('--python') ?? process.env.DAILY_PYTHON ?? 'python';
if (!checklist || checklist.startsWith('--') || flags.some(flag => !['--rebuild', '--full'].includes(flag))) {
  throw new Error('Usage: node shared/run-word-review-checks.mjs CHECKLIST [--review-run RUN_DIR] [--rebuild --dictionary-inputs DIR] [--python FILE] [--full]');
}

const root = fileURLToPath(new URL('../', import.meta.url));
const rebuild = flags.includes('--rebuild');
const dictionaries = inputs && path.resolve(inputs);
if (rebuild && (!dictionaries || !['ecdict.csv', 'en_US.txt', 'zhwiki-en.jsonl']
  .every(file => existsSync(path.join(dictionaries, file))))) {
  throw Error('Set --dictionary-inputs or DAILY_DICTIONARY_INPUTS to the local dictionary snapshots.');
}
const run = (label, file, args = [], executable = process.execPath) => new Promise(resolve => {
  const child = spawn(executable, [file, ...args], {cwd: root, windowsHide: true});
  let stdout = '', stderr = '';
  child.stdout.setEncoding('utf8').on('data', text => { stdout += text; });
  child.stderr.setEncoding('utf8').on('data', text => { stderr += text; });
  child.on('error', error => resolve({label, code: 1, stdout, stderr: error.message}));
  child.on('close', code => resolve({label, code: code ?? 1, stdout, stderr}));
});
function print({label, code, stdout, stderr}) {
  console.log('[' + label + '] ' + (code ? 'FAIL' : 'PASS'));
  if (stdout.trim()) console.log(stdout.trimEnd());
  if (stderr.trim()) console.error(stderr.trimEnd());
}

if (reviewRun) {
  const gate = await run('review gate', 'shared/group-word-review.mjs', ['gate', path.resolve(reviewRun)]);
  print(gate);
  if (gate.code) process.exitCode = 1;
}
if (!process.exitCode && rebuild) {
  const build = await run('build', 'shared/build-word-index.mjs', ['--defer-publish']);
  print(build);
  if (build.code) process.exitCode = 1;
  else {
    const dictionary = await run('example dictionary', 'shared/build_example_dictionary.py', [
      dictionaries, '--cache', path.join(root, '.local-game-inputs', 'example-dictionary-cache.json'), '--defer-publish',
    ], python);
    print(dictionary);
    if (dictionary.code) process.exitCode = 1;
    else {
      const publish = await run('publish', 'shared/publish-content-shards.mjs');
      print(publish);
      if (publish.code) process.exitCode = 1;
    }
  }
}
if (!process.exitCode) {
  const jobs = [run('changed entries', 'shared/verify-word-review.mjs', ['check', path.resolve(checklist)])];
  if (flags.includes('--full')) {
    jobs.push(run('game index', 'shared/verify-game-words.mjs'));
    jobs.push(run('example index', 'shared/verify-example-words.mjs'));
  }
  const results = await Promise.all(jobs);
  for (const result of results) print(result);
  if (results.some(result => result.code)) process.exitCode = 1;
}
