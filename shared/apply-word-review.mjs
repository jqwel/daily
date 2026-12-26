import {shardStore} from './shard-store.mjs';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath, pathToFileURL} from 'node:url';
import {authoredExampleIndex, authoredExamplePath, effectiveTranslation, fieldbookNotes, gameSourcePath,
  gtaEditorialPrefix, parseAssignment, parseNamedAssignment, referenceQuote, sourceLocator} from './word-review-sources.mjs';
import {writeChanged} from './write-generated-text.mjs';
import {spelling} from './words.js';
import {watchDogsSourceText} from '../games/watch-dogs-legion/lookup-collection.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const local = path.join(root, '.local-game-inputs');
const read = file => fs.readFileSync(file, 'utf8').replace(/^\ufeff/u, '');
const json = file => JSON.parse(read(file));
const encode = data => JSON.stringify(data, null, 2) + '\n';
const gtaText = 'games/gta-vi/lexicon/example-translations.js';
const fieldbookText = 'games/fieldbook/example-translations.json';
const han = /\p{Script=Han}/u;
const gtaFolder = 'games/gta-vi/lexicon/';

function localFile(file) {
  const output = path.resolve(file);
  const name = path.relative(local, output);
  if (!name || name.split(path.sep).includes('..') || path.isAbsolute(name)) throw Error('Use a file under .local-game-inputs/');
  return output;
}

function adapter(source) {
  if (source.collection === 'Tatoeba') return source.sourcePath === gtaText ? 'gta-licensed' : 'licensed';
  if (source.role === 'authored') return source.sourcePath && authoredExamplePath(source.project) === source.sourcePath ? 'authored' : null;
  if (source.project === 'gta') return 'gta-original';
  if (fieldbookNotes.has(source.project)) return 'fieldbook';
  if (source.project === 'watch-dogs-legion') return 'watch-dogs';
  return null;
}

function checkPlaceholders(source, english, translation, locator) {
  if (source.project !== 'the-sims') return;
  const tokens = text => new Set(text.match(/\{[MFSP]?\d+\.[^{}\r\n]{1,70}\}/gu) ?? []);
  const original = tokens(english);
  const current = tokens(translation);
  const missing = [...original].filter(token => /^\{\d/u.test(token) && !current.has(token));
  const extra = [...current].filter(token => !original.has(token));
  if (missing.length || extra.length) {
    throw Error('Placeholder mismatch: ' + locator + ' ' + JSON.stringify({missing, extra}));
  }
}

export function plan(reportFile, decisionsFile) {
  const bytes = fs.readFileSync(reportFile);
  const reportHash = createHash('sha256').update(bytes).digest('hex');
  const report = json(reportFile);
  const decisions = json(decisionsFile);
  if (decisions.reportHash !== reportHash) throw Error('Decisions refer to another report');
  return {version: 1, reportHash, ...planChanges(report,decisions.decisions)};
}

export function planChanges(report, decisions) {
  const changes = new Map();
  const pending = [];
  const originals = [];
  for (const [word, decision] of Object.entries(decisions)) {
    if (!Object.hasOwn(report, word)) throw Error('Unknown word: ' + word);
    for (const [id, answer] of Object.entries(decision.evidence)) {
      if (answer.action !== 'revise' || !answer.translation) continue;
      if (!han.test(answer.translation)) throw Error('Missing Chinese translation: ' + id);
      if (id.startsWith('original:')) {
        const record = report[word].originals?.find(row=>'original:'+JSON.stringify([row.project,row.id])===id);
        if (!record) throw Error('找不到原文 '+word+' '+id);
        if (effectiveTranslation(record)!==answer.translation) originals.push({word,id,record,answer});
        continue;
      }
      if (!/^example:\d+$/u.test(id)) {
        pending.push({word, id, reason: '该证据的语料源需另行写回。'});
        continue;
      }
      const index = Number(id.slice(8));
      const row = report[word];
      const quote = referenceQuote(row.references[index]);
      const previous = effectiveTranslation(quote);
      if (previous === answer.translation) continue;
      const sources = row.referenceSources?.[index]?.sources ?? [];
      if (!sources.length || sources.some(source => !adapter(source) || !sourceLocator(source, quote.en)) ||
          (quote.note && !quote.note[0]?.includes('译')) ||
          (quote.external?.[2] && !quote.external[2].startsWith(gtaEditorialPrefix))) {
        pending.push({word, id, reason: '缺少可自动写回的精确来源。'});
        continue;
      }
      for (const source of sources) {
        const kind = adapter(source);
        const locator = sourceLocator(source, quote.en);
        checkPlaceholders(source, quote.en, answer.translation, locator);
        const key = JSON.stringify([kind, locator]);
        const change = {kind, locator, source, en:quote.en, previous, translation:answer.translation,
          ...(kind === 'gta-original' ? {offset: quote.external?.[1]?.[1]} : {})};
        const existing = changes.get(key);
        if (existing && (existing.translation !== change.translation || existing.previous !== previous)) {
          throw Error('Conflicting translations: ' + locator);
        }
        changes.set(key, change);
      }
    }
  }
  // 同一修改可能从例句和原文两条路径返回。只有精确对应的例句写回才能覆盖原文待办。
  for (const {word,id,record,answer} of originals) {
    const source = {project:record.project,recordId:record.id};
    const locator = sourceLocator(source,record.en);
    const change = changes.get(JSON.stringify([adapter(source),locator]));
    if (!change || change.previous!==effectiveTranslation(record)) {
      pending.push({word,id,reason:'该原文需另行写回。'});
    } else if (change.translation!==answer.translation) throw Error('Conflicting translations: '+locator);
  }
  return {changes: [...changes.values()], pending};
}

function dataFile(file, name) {
  const raw = read(file);
  return {raw, ...parseNamedAssignment(raw, name)};
}

function formatData(file, data, previousRows) {
  if (file.includes('/date-everything/')) return data.prefix + JSON.stringify(data.value, null, 2) + ';\n';
  let index = 0;
  const output = data.raw.replace(/^\[.*\](,?)$/gmu, (line, comma) => {
    const row = data.value[index];
    const previous = previousRows[index++];
    if (!row || JSON.stringify(JSON.parse(line.replace(/,$/u, ''))) !== previous) {
      throw Error('Cannot safely preserve the game data layout: ' + file);
    }
    const encoded = JSON.stringify(row);
    return encoded === previous ? line : encoded + comma;
  });
  if (index !== data.value.length) throw Error('Game data row count changed: ' + file);
  return output;
}

export function apply({version, changes, pending = []}, workspace = root, {check = false} = {}) {
  if (version !== 1 || !Array.isArray(changes)) throw Error('Invalid write plan');
  const relative = file => path.join(workspace, file);
  const files = new Map();
  const render = new Map();
  const once = (file, load) => {
    if (!files.has(file)) files.set(file, load());
    return files.get(file);
  };
  const store=shardStore(workspace);
  const assignment = file => once(file, () => parseAssignment(store.text(relative(file)).replace(/^\ufeff/u,'')));
  const object = file => once(file, () => json(relative(file)));
  const gameData = project => {
    const file = 'games/' + project + '/data.js';
    return once(file, () => {
      const date = project === 'date-everything';
      const data = dataFile(relative(file), date ? 'dateEverythingEntries' : 'gameEntries');
      const previousRows = data.value.map(row => JSON.stringify(row));
      render.set(file, () => data.value.every((row, index) => JSON.stringify(row) === previousRows[index])
        ? data.raw : formatData(file, data, previousRows));
      return data.value;
    });
  };
  const licensed = changes.filter(change => ['licensed', 'gta-licensed'].includes(change.kind));
  const edited = new Set();
  const conflicts = new Map();
  const verifyOld = (actual, change) => {
    if (actual === change.previous || actual === change.translation) return;
    const {kind, locator, source, en, previous, translation} = change;
    conflicts.set(JSON.stringify([kind, locator, actual]), {kind, locator, source, en, previous, current:actual, translation});
  };

  for (const change of changes) {
    const {kind, source, en, translation, locator} = change;
    if (kind !== adapter(source) || locator !== sourceLocator(source, en) || !han.test(translation)) {
      throw Error('Invalid source locator or translation');
    }
    checkPlaceholders(source, en, translation, locator);
    const rid = String(source.recordId);
    if (kind === 'gta-licensed') {
      const {value} = once('gta-examples', () => assignment('games/gta-vi/lexicon/data.js'));
      const records = once('gta-example-ids', () => new Map(value.examples.map(row => [String(row[0]), row])));
      const record = records.get(rid);
      if (record?.[1] !== en) throw Error('English example changed: ' + locator);
      const translations = assignment(gtaText);
      verifyOld(translations.value[rid] ?? record[4]?.[1] ?? '', change);
      translations.value[rid] = translation;
      render.set(gtaText, () => translations.prefix + JSON.stringify(translations.value) + ';\n');
    } else if (kind === 'gta-original') {
      const offset = change.offset;
      if (!Number.isSafeInteger(offset) || offset < 0) throw Error('Missing GTA source offset: ' + locator);
      const chunk = Math.floor(offset / 65536);
      const indexFile = gtaFolder + 'source-index/chunks/' + chunk + '.js';
      const sourceFile = gtaFolder + 'local-source/chunks/' + chunk + '.js';
      const records = assignment(indexFile);
      const record = records.value[offset];
      const pair = assignment(sourceFile).value[offset];
      if (record?.[0] !== rid || pair?.[0] !== rid || pair[1] !== en) throw Error('GTA source fragment changed: ' + locator);
      if (record[5] && !record[5].startsWith(gtaEditorialPrefix)) throw Error('GTA source already has an editorial note: ' + locator);
      verifyOld(record[5]?.slice(gtaEditorialPrefix.length) ?? pair[2], change);
      record[5] = gtaEditorialPrefix + translation;
      const file = gameSourcePath('gta');
      const notes = object(file);
      if (notes[rid] && !notes[rid].startsWith(gtaEditorialPrefix)) throw Error('GTA source note conflict: ' + locator);
      if (notes[rid]) verifyOld(notes[rid].slice(gtaEditorialPrefix.length), change);
      notes[rid] = record[5];
      const extraFile = gtaFolder + 'extra-examples.js';
      const extra = assignment(extraFile);
      for (const sample of Object.values(extra.value)) {
        if (sample[0] === rid && sample[1] === offset) sample[5] = record[5];
      }
      render.set(extraFile, () => extra.prefix + '{\n' + Object.entries(extra.value)
        .map(([word, sample]) => JSON.stringify(word) + ':' + JSON.stringify(sample)).join(',\n') + '\n};\n');
      render.set(indexFile, () => records.prefix + JSON.stringify(records.value) + ';\n');
      render.set(file, () => encode(notes));
    } else if (kind === 'fieldbook') {
      const file = gameSourcePath(source.project);
      const notes = assignment(file);
      const records = once('records:' + source.project, () => {
        const index = new Map();
        for (const row of gameData(source.project)) {
          for (const record of row[6]) {
            const key = JSON.stringify([String(record[0]), record[1]]);
          if (!index.has(key)) index.set(key, record);
          else if (index.get(key)?.[2] !== record[2] || index.get(key)?.[4] !== record[4]) index.set(key, null);
          }
        }
        return index;
      });
      const key = JSON.stringify([rid, en]);
      const record = records.get(key);
      if (!record) throw Error('English source fragment changed: ' + locator);
      verifyOld((notes.value[key] ?? notes.value[rid])?.[1] ?? record[2] ?? '', change);
      notes.value[key] = [record[4] === true ? '本站校译' : '本站译文', translation];
      render.set(file, () => notes.prefix + JSON.stringify(notes.value) + ';\n');
    } else if (kind === 'authored') {
      const file = authoredExamplePath(source.project);
      const data = object(file);
      const {byId} = once('authored:' + file, () => authoredExampleIndex(data));
      const record = byId.get(rid);
      if (record?.example[0] !== en) throw Error('Authored example changed: ' + locator);
      verifyOld(record.example[1], change);
      record.example[1] = translation;
      render.set(file, () => encode(data));
      const date = source.project === 'date-everything';
      const matches = gameData(source.project).filter(row => spelling(row[0]) === record.word && (date ? row[3] : row[3][0]) === en);
      if (matches.length !== 1) throw Error('Published example changed: ' + locator);
      const sample = date ? matches[0] : matches[0][3];
      const index = date ? 4 : 1;
      verifyOld(sample[index], change);
      sample[index] = translation;
    } else if (kind === 'watch-dogs') {
      const file = gameSourcePath(source.project);
      const corpus = object(file);
      const record = corpus.records[rid];
      if (!record || watchDogsSourceText(record[0]) !== en) throw Error('English source fragment changed: ' + locator);
      verifyOld(record[1].replace(/\[(?:LF|CR)\]/gu, '\n'), change);
      record[1] = translation;
      render.set(file, () => encode(corpus));
    } else if (kind !== 'licensed') {
      throw Error('Unsupported source: ' + locator);
    }
  }

  const fieldbook = new Map(licensed.filter(item => item.kind === 'licensed')
    .map(item => [String(item.source.recordId), item]));
  if (fieldbook.size) {
    const translations = object(fieldbookText);
    for (const project of [...fieldbookNotes, 'date-everything']) {
      const date = project === 'date-everything';
      for (const row of gameData(project)) {
        const sample = date ? [row[3], row[4], row[9]] : row[3];
        if (!Array.isArray(sample?.[2])) continue;
        const rid = String(sample[2][0]);
        const change = fieldbook.get(rid);
        if (!change) continue;
        if (sample[0] !== change.en) throw Error('Licensed sentence ID has different English: ' + change.locator);
        verifyOld(sample[1], change);
        if (Object.hasOwn(translations, rid)) verifyOld(translations[rid], change);
        sample[1] = change.translation;
        sample[2] = sample[2].slice(0, 3);
        if (date) [row[3], row[4], row[9]] = sample;
        translations[rid] = change.translation;
        edited.add(rid);
      }
    }
    if (edited.size !== fieldbook.size) throw Error('Some licensed example IDs could not be located');
    render.set(fieldbookText, () => encode(translations));
  }

  if (check) return {changes: changes.length, conflicts: [...conflicts.values()], pending};
  if (conflicts.size) throw Error('Source text changed: ' + [...conflicts.values()]
    .map(({source, locator}) => source.sourcePath + ' ' + locator).join('\n'));
  // Validate all changes and render every file before replacing any source.
  const outputs = [...render].map(([file, format]) => [relative(file), format()]);
  for (const [file, content] of outputs) {
    writeChanged(file, content);
    if (read(file) !== content) throw Error('Source readback failed: ' + file);
  }
  return {applied: changes.length, files: outputs.length, pending};
}

function verify({changes, pending = []}, report) {
  const translations = new Map();
  for (const row of Object.values(report)) {
    row.references.forEach((reference, index) => {
      const quote = referenceQuote(reference);
      for (const source of row.referenceSources?.[index]?.sources ?? []) {
        const locator = sourceLocator(source, quote.en);
        if (!locator) continue;
        const key = JSON.stringify([adapter(source), locator]);
        if (!translations.has(key)) translations.set(key, new Set());
        translations.get(key).add(effectiveTranslation(quote));
      }
    });
  }
  const unresolved = changes.filter(({kind, locator, translation}) => {
    const found = translations.get(JSON.stringify([kind, locator]));
    return found?.size !== 1 || !found.has(translation);
  });
  console.log(JSON.stringify({verified: changes.length - unresolved.length, unresolved, pending}));
  if (unresolved.length || pending.length) process.exitCode = 1;
}

function main([command, input, decisions, output, ...extra]) {
  if (!extra.length && command === 'plan' && input && decisions && output) {
    const result = plan(localFile(input), localFile(decisions));
    fs.writeFileSync(localFile(output), encode(result), {flag: 'wx'});
    console.log(JSON.stringify({changes: result.changes.length, pending: result.pending}));
  } else if (['apply','check'].includes(command) && input && !decisions) {
    const result = apply(json(localFile(input)), root, {check: command === 'check'});
    console.log(JSON.stringify(result));
    if (command === 'check' && (result.conflicts.length || result.pending.length)) process.exitCode = 1;
  } else if (command === 'verify' && input && decisions && !output) {
    verify(json(localFile(input)), json(localFile(decisions)));
  } else {
    throw Error('Usage: apply-word-review.mjs plan REPORT DECISIONS PLAN | apply PLAN | check PLAN | verify PLAN REBUILT_REPORT');
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main(process.argv.slice(2));
