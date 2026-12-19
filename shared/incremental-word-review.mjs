import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {openReviewStore} from './word-review-store.mjs';
import {bilingual} from './original-store.mjs';
import {reviewTasks, groupedApprovals} from './review-tasks.mjs';
import {hydrateLocalEvidence} from './review-local-evidence.mjs';
import {effectiveTranslation, reviewRules as rules, reviewTaskId as taskId} from './word-review-sources.mjs';

const [command, ...args] = process.argv.slice(2);
const forceAt = args.indexOf('--force');
const force = forceAt < 0 ? null : args.splice(forceAt, 2)[1];
if (forceAt >= 0 && (!['prepare', 'assemble'].includes(command) || !validRun(force))) {
  throw new Error('--force requires a named run on prepare or assemble');
}
const maxAt = args.indexOf('--max-batches');
const maxBatches = maxAt < 0 ? null : Number(args.splice(maxAt, 2)[1]);
if (maxAt >= 0 && (command !== 'prepare' || !Number.isSafeInteger(maxBatches) || maxBatches < 1)) {
  throw new Error('--max-batches requires a positive integer on prepare');
}
const local = fileURLToPath(new URL('../.local-game-inputs/', import.meta.url));
const read = file => JSON.parse(fs.readFileSync(file, 'utf8').replace(/^\ufeff/, ''));
const hash = value => createHash('sha256').update(value).digest('hex');
const encode = value => JSON.stringify(value, null, 2) + '\n';
const present = value => typeof value === 'string' && value.trim().length > 0;
const chinese = value => typeof value === 'string' && /\p{Script=Han}/u.test(value);

function localPath(file) {
  const resolved = path.resolve(file);
  const relative = path.relative(local, resolved);
  if (!relative || relative.split(path.sep).includes('..') || path.isAbsolute(relative)) {
    throw new Error('Use a path under .local-game-inputs/: ' + file);
  }
  return resolved;
}

function validRun(name) {
  return typeof name === 'string' && /^[a-z0-9]+(?:-[a-z0-9]+)*$/u.test(name);
}

function cachePath(file, run = null) {
  const directory = localPath(file);
  if (run === null) return directory;
  if (!validRun(run)) throw new Error('Invalid forced review run');
  return path.join(directory, 'forced', run);
}

function reportTasks(file) {
  const bytes = fs.readFileSync(file);
  const report = JSON.parse(bytes.toString('utf8').replace(/^\ufeff/, ''));
  return {reportHash: hash(bytes), report, ...reviewTasks(report)};
}

function reviewPriority(id, task, directExamples) {
  if (task.kind === 'translation' && !chinese(effectiveTranslation(task.input))) return 0;
  if (directExamples.has(id)) return 1;
  if (task.kind === 'usage' && ['game', 'project'].includes(task.input.group)) return 2;
  return 3;
}

function sourceLinks(report) {
  const links = [];
  for (const [word, row] of Object.entries(report)) {
    const locators = new Set();
    function locate(file, id) {
      if (file) locators.add(file);
      if (id != null) {
        locators.add(String(id));
        if (file) locators.add(file + '#' + id);
      }
    }
    for (const source of row.projectSources ?? []) {
      const file = source.href?.split('#')[0];
      for (const id of [source.marker, ...(source.recordIds ?? [])]) locate(file, id);
    }
    for (const {project, id} of row.originals ?? []) locate(project, id);
    for (const ref of row.referenceSources ?? []) {
      locate(null, ref.marker);
      for (const source of ref.sources) {
        locate(source.sourcePath, source.recordId);
        if (source.locator) locate(null, source.locator);
      }
    }
    for (const source of row.candidate?.sources ?? []) locate(source.sourcePath, source.id);
    for (const locator of locators) links.push([locator,word]);
  }
  return links;
}

function withStore(cache, work) {
  const store = openReviewStore(cache, {reuseTracked: !path.relative(local, cache).split(path.sep).includes('forced')});
  try { return work(store); }
  finally { store.close(); }
}

function classify(store, tasks, rows, report) {
  const {done, status, deferred} = store.classify(tasks);
  const compatible = new Set();
  for (const [id, task] of tasks) if (!done.has(id)) {
    for (const previous of task.compatibleIds ?? []) compatible.add(previous);
  }
  const old = compatible.size ? store.answers(compatible) : new Map();
  for (const [id, task] of tasks) {
    if (done.has(id)) continue;
    const answers = [...(task.compatibleIds ?? [])].map(previous => old.get(previous)).filter(Boolean);
    if (!answers.length || answers.some(answer =>
      answer.action !== answers[0].action || answer.meaning !== answers[0].meaning)) continue;
    done.set(id, answers[0]);
    status.set(id, 'reviewed');
  }
  for (const {word,evidence,entry} of rows) {
    for (const {id,meaning,translation} of evidence) {
      if (!entry && store.grouped && id.startsWith('example:') && translation &&
          (!done.has(meaning) || !done.has(translation)) && chinese(effectiveTranslation(tasks.get(translation).input))) {
        const [usage,translated] = groupedApprovals(report[word],word,Number(id.slice(8)),store.grouped,tasks.get(translation).input);
        for (const [key,answer] of [[meaning,usage],[translation,translated]]) {
          if (!answer || done.has(key)) continue;
          done.set(key,answer);
          status.set(key,'reviewed');
        }
      }
      if (done.has(translation) && status.get(meaning) === 'never') status.set(meaning, 'incomplete');
      if (done.has(meaning) && status.get(translation) === 'never') status.set(translation, 'incomplete');
    }
    if (status.get(entry) === 'never' && evidence.some(item => done.has(item.meaning) || done.has(item.translation))) {
      status.set(entry, 'incomplete');
    }
  }
  return {done, status, deferred};
}

function validate(task, answer, done) {
  if (task.kind === 'entry') {
    const {ipa, meaning, example} = answer;
    const evidence = task.reviewed?.find(item => item.id === example?.evidenceId);
    const expected = task.input.evidence.find(item => item.id === example?.evidenceId);
    const expectedQuote = evidence?.quote && taskId('translation', evidence.quote);
    if (!/^\/[^/\r\n]+\/$/u.test(ipa) || !chinese(meaning) || !chinese(example?.zh)
        || !present(example?.en) || evidence?.quote?.en !== example.en
        || !expected?.translation || expectedQuote !== expected.translation || !done.has(expected.translation)
        || (done.get(expected.translation).translation ?? effectiveTranslation(evidence.quote)) !== example.zh) {
      throw new Error('Entry needs IPA, a Chinese meaning, and a bilingual example tied to evidence');
    }
    return {ipa, meaning, example: {en: example.en, zh: example.zh, evidenceId: example.evidenceId}};
  }
  const {action, reason} = answer;
  if (!['retain', 'revise'].includes(action) || !present(reason)) {
    throw new Error('Answer needs a resolved action and reason');
  }
  if (task.input.group === 'original') {
    const {project, id} = task.input.evidence;
    if (action === 'retain') {
      if (!present(task.input.evidence.en))
        throw Error('英文原文缺失 ' + project + '/' + id);
      return {action, reason, original: {project, id}};
    }
  }
  if (task.kind === 'translation' && task.input.version && action === 'retain') {
    if (!bilingual(task.input)) throw Error('中文译文缺失 '+task.input.project+'/'+task.input.id);
    return {action,reason};
  }
  const field = task.kind === 'translation' ? 'translation' : 'meaning';
  if ((action === 'revise' && !chinese(answer[field])) ||
      (task.kind === 'translation' && !chinese(effectiveTranslation(task.input)) && action !== 'revise')) {
    throw new Error('Answer needs a Chinese ' + field);
  }
  return {action, reason, ...(action === 'revise' ? {[field]: answer[field]} : {})};
}

if (command === 'prepare' && (args.length === 3 || args.length === 4)) {
  const [report, cacheArg, output, limit = '100'] = args;
  const size = Number(limit);
  if (!Number.isSafeInteger(size) || size < 1) throw new Error('Packet size must be a positive integer');
  const cache = cachePath(cacheArg, force);
  const {reportHash, report: snapshot, tasks, rows, aliases, verifiedPairs, directExamples} = reportTasks(report);
  const {done, status, deferred} = withStore(cache, store => {
    store.indexSources(reportHash, () => sourceLinks(snapshot));
    return classify(store, tasks, rows, snapshot);
  });
  const gaps = {never: 0, changed: 0, incomplete: 0};
  for (const state of status.values()) if (state !== 'reviewed') gaps[state]++;
  let waiting = 0;
  let pending = 0;
  const blocked = [];
  const priorities = Array.from({length: 4}, () => []);
  const deferredQueue = [];
  const entryDependencies = new Map(rows.filter(row => row.entry).map(row => [row.entry, row.evidence]));
  const capacity = (maxBatches ?? Infinity) * size;
  const isImport = rows.some(row => row.entry);
  for (const [id, task] of tasks) {
    if (done.has(id)) continue;
    const input = task.input.evidence;
    if (task.kind === 'usage' && task.input.group === 'example' && !present(input.en)) {
      blocked.push({id, word: task.input.word, reason: 'missing-English', owners: input.owners, source: input.external ?? null});
      continue;
    }
    const dependencies = entryDependencies.get(id);
    if (dependencies?.some(item =>
      !done.has(item.meaning) || (item.translation && !done.has(item.translation)))) {
      waiting++;
      continue;
    }
    pending++;
    const priority = isImport ? 0 : reviewPriority(id, task, directExamples);
    const target = deferred.has(id) ? deferredQueue : priorities[priority];
    if (target.length < capacity) target.push(id);
  }
  const selected = priorities.flat().concat(deferredQueue).slice(0, capacity).map(id => {
    const task = tasks.get(id);
    const dependencies = entryDependencies.get(id);
    if (task.kind !== 'entry') {
      const {compatibleIds, ...packetTask} = task;
      return [id, {...packetTask, ...(aliases.has(id) ? {alsoChecks: aliases.get(id)} : {}), status: status.get(id)}];
    }
    const reviewed = dependencies.map(item => ({
      id: item.id, usage: done.get(item.meaning),
      ...(item.translation ? {quote: tasks.get(item.translation).input, verdict: done.get(item.translation)} : {}),
    }));
    return [id, {...task, reviewed, status: status.get(id)}];
  });
  const merged = [...aliases.values()].reduce((total, matches) =>
    total + matches.length - Number(Boolean(matches[0].observedForm || matches[0].word)), 0);
  const batches = [];
  for (let i = 0; i < selected.length; i += size) batches.push(Object.fromEntries(selected.slice(i, i + size)));
  fs.writeFileSync(localPath(output), encode({rules, reportHash, ...(force ? {force} : {}), gaps, blocked, sourceMatched: [...verifiedPairs], batches}), {flag: 'wx'});
  console.log(JSON.stringify({cached: done.size, mechanical: 0, sourceMatched: verifiedPairs.size, pending, waiting, blocked: blocked.length,
    dispatched: selected.length, batches: batches.length, merged, gaps}));
} else if (command === 'publish' && args.length === 1) {
  console.log(JSON.stringify(withStore(cachePath(args[0]), store => store.publish())));
} else if (['record', 'record-local'].includes(command) && args.length >= 3) {
  const [cacheArg, packet, ...responses] = args;
  const {rules: version, force: run = null, batches} = read(packet);
  const cache = cachePath(cacheArg, run);
  if (version !== rules) throw new Error('Review rules changed. Prepare new packets.');
  const requested = new Map(batches.flatMap(batch => Object.entries(batch)));
  const result = withStore(cache, store => {
    const recorded = store.transaction(() => {
      const ids = new Set(requested.keys());
      for (const task of requested.values()) if (task.kind === 'entry') {
        for (const item of task.input.evidence) if (item.translation) ids.add(item.translation);
      }
      const done = store.answers(ids);
      let count = 0;
      for (const response of responses) {
        for (const [id, answer] of Object.entries(read(response))) {
          const task = requested.get(id);
          if (!task || id !== taskId(task.kind, task.input)) throw new Error('Unknown task: ' + id);
          const result = answer?.action === 'pending' ? null : validate(task, answer, done);
          store.put(id, task.identity, result, task.kind === 'usage' ? task.input.word : null);
          if (result && !done.has(id)) {
            done.set(id, result);
            count++;
          }
        }
      }
      return count;
    });
    return {recorded, ...(command === 'record' && run === null ? store.publish() : {})};
  });
  console.log(JSON.stringify(result));
} else if (command === 'hydrate' && args.length === 2) {
  const payload = read(args[0]);
  const resolved = hydrateLocalEvidence(payload);
  fs.writeFileSync(localPath(args[1]), encode(payload), {flag: 'wx'});
  console.log(JSON.stringify({resolved}));
} else if (command === 'impact' && args.length >= 4) {
  const [reportPath, cache, output, ...locators] = args;
  const bytes = fs.readFileSync(reportPath);
  const reportHash = hash(bytes);
  const report = JSON.parse(bytes.toString('utf8').replace(/^\ufeff/, ''));
  const matches = withStore(cachePath(cache), store => {
    store.indexSources(reportHash, () => sourceLinks(report));
    return store.affectedWords(reportHash, locators);
  });
  const matched = new Set(matches.map(row => row.locator));
  const words = new Set(matches.map(row => row.word));
  const unmatched = [...new Set(locators)].filter(locator => !matched.has(locator));
  if (unmatched.length) throw new Error('Source not found in this report: ' + unmatched.join(', '));
  fs.writeFileSync(localPath(output), encode(Object.fromEntries([...words].sort().map(word => [word, report[word]]))), {flag: 'wx'});
  console.log(JSON.stringify({matched: matched.size, affected: words.size}));
} else if (command === 'import-legacy' && args.length === 3) {
  const [report, cache, decisionsFile] = args;
  const {reportHash, tasks, rows} = reportTasks(report);
  const {reportHash: reviewedHash, decisions} = read(decisionsFile);
  if (reportHash !== reviewedHash) throw new Error('Legacy decisions refer to a different report');
  const imported = withStore(cachePath(cache), store => store.transaction(() => {
    const done = store.answers(tasks.keys());
    let count = 0;
    function importAnswer(id, answer) {
      const task = tasks.get(id);
      const result = validate(task, answer, done);
      if (done.has(id)) {
        const previous = done.get(id);
        if (['action', 'translation', 'meaning'].some(field => previous[field] !== result[field])) {
          throw new Error('Conflicting legacy judgment for ' + id);
        }
        return;
      }
      store.put(id, task.identity, result, task.kind === 'usage' ? task.input.word : null);
      done.set(id, result);
      count++;
    }
    for (const {word, evidence} of rows) {
      for (const {id, meaning, translation} of evidence) {
        const verdict = Object.hasOwn(decisions, word) ? decisions[word].evidence?.[id] : null;
        if (!present(verdict?.reason)) continue;
        if (verdict.action === 'retain') importAnswer(meaning, {action: 'retain', reason: verdict.reason});
        if (verdict.action !== 'revise') continue;
        if (chinese(verdict.meaning)) importAnswer(meaning, {action: 'revise', reason: verdict.reason, meaning: verdict.meaning});
        if (translation && chinese(verdict.translation)) {
          importAnswer(translation, {action: 'revise', reason: verdict.reason, translation: verdict.translation});
        }
      }
    }
    return count;
  }));
  console.log(JSON.stringify({imported}));
} else if (command === 'assemble' && args.length === 3) {
  const [report, cache, output] = args;
  const {reportHash, report:snapshot, tasks, rows} = reportTasks(report);
  const done = withStore(cachePath(cache, force), store => classify(store, tasks, rows, snapshot).done);
  const missing = [...tasks.keys()].filter(id => !done.has(id));
  if (missing.length) throw new Error(missing.length + ' judgments still pending; run prepare to resume');
  const decisions = Object.fromEntries(rows.map(({word, evidence, entry}) => [word, {
    ...(entry ? done.get(entry) : {}),
    evidence: Object.fromEntries(evidence.map(({id, meaning, translation}) => {
      const usage = done.get(meaning);
      const quote = done.get(translation);
      return [id, {action: usage.action === 'revise' || quote?.action === 'revise' ? 'revise' : 'retain',
        reason: [usage.reason, quote?.reason].filter(Boolean).join(' / '),
        ...(usage.meaning ? {meaning: usage.meaning} : {}),
        ...(quote?.translation ? {translation: quote.translation} : {})}];
    })),
  }]));
  fs.writeFileSync(localPath(output), encode({reportHash, decisions}), {flag: 'wx'});
  console.log(JSON.stringify({words: rows.length, judgments: tasks.size}));
} else {
  throw new Error('Usage: incremental-word-review.mjs prepare REPORT CACHE QUEUE [SIZE] [--force RUN] | record|record-local CACHE QUEUE RESPONSE... | publish CACHE | impact REPORT CACHE OUTPUT LOCATOR... | import-legacy REPORT CACHE DECISIONS | assemble REPORT CACHE DECISIONS [--force RUN]');
}
