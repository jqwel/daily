import {createHash} from 'node:crypto';
import {spelling} from './words.js';
import {gtaSourcePair} from './review-local-evidence.mjs';
import {pairedSourceReason} from './word-review-store.mjs';
import {effectiveTranslation, gameUsageInput, groupedQuote, reviewTaskId as taskId, reviewTranslationNote} from './word-review-sources.mjs';

const hash = value => createHash('sha256').update(value).digest('hex');
const present = value => typeof value === 'string' && value.trim().length > 0;

export function retained(answer) {
  return answer?.action === 'retain' && answer.reason !== pairedSourceReason;
}

// 分组与逐条任务共用同一证据版本。义项证明须在当前词库中仍然成立。
export function groupedApprovals(row, word, i, grouped, translationInput) {
  const key = groupedQuote(row.references[i], row.referenceSources?.[i]).id;
  const decisions = grouped[key]?.decisions;
  const usage = decisions?.['usage:' + word];
  const proof = usage?.proof;
  const valid = !proof || (proof.owners.length && proof.owners.every(owner => row.gameCatalogue.some(([name,, senses]) =>
    spelling(name) === word && senses.some(([owners, text]) => owners.includes(owner) && text === proof.meaning))));
  // 合并到带原文版本的任务后，例句分组结论不能替代原文通过凭证。
  const translated = !translationInput?.version && retained(decisions?.translation);
  return [valid && retained(usage) ? usage : null, translated ? decisions.translation : null];
}

// 只有作品、稳定定位、完整英文和实际采用的译文都相同，才共享原文翻译任务。
export function matchingOriginal(row, index, example, originals) {
  const sources = row.referenceSources?.[index]?.sources;
  if (sources?.length !== 1 || example.owners?.length !== 1) return;
  const [{project,recordId,collection,role}] = sources;
  if (!project || project !== example.owners[0] || recordId == null || collection || role === 'authored') return;
  const record = originals.get(JSON.stringify([project,String(recordId)]));
  if (!record || record.en !== example.en || !effectiveTranslation(record)?.trim() ||
      effectiveTranslation(record) !== effectiveTranslation(example)) return;
  return record;
}

export function reviewTasks(report) {
  const tasks = new Map();
  const previousTranslations = new Set();
  const aliases = new Map();
  const verifiedPairs = new Set();
  const directExamples = new Set();
  const observedPatterns = new Map();
  const observations = new Map();
  function task(kind, input, identity) {
    const id = taskId(kind, input);
    if (!tasks.has(id)) tasks.set(id, {kind, input, identity: hash(JSON.stringify([kind, identity]))});
    return id;
  }
  function observedForm(en, spellings) {
    if (!present(en)) return null;
    const text = spelling(en);
    const matches = spellings.filter(form => {
      if (!observedPatterns.has(form)) {
        const escaped = form.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
        observedPatterns.set(form, new RegExp("(?<![\\p{L}\\p{N}'-])" + escaped + "(?![\\p{L}\\p{N}'-])", 'u'));
      }
      return observedPatterns.get(form).test(text);
    });
    return matches.length === 1 ? matches[0] : null;
  }
  const rows = Object.entries(report).map(([word, row]) => {
    const evidence = [];
    const spellings = [...new Set(row.spellings ?? [word])].sort();
    const usageInput = (group, input, translation) => ({word, spellings, group, evidence: input,
      ...(translation ? {translationEvidence: translation} : {})});
    const usageIdentity = (group, identity) => [word, group, identity];
    const games = row.gameCatalogue.map(entry => {
      const input = gameUsageInput(entry);
      const {name, contexts} = input.evidence;
      return {name, contexts, input, previous: taskId('usage', usageInput('game', input.evidence))};
    });
    const gameByMember = new Map();
    const memberKey = (owner, name) => JSON.stringify([owner, spelling(name)]);
    for (const game of games) {
      for (const [owner, , , sourceKey] of game.contexts) {
        for (const name of new Set([game.name, sourceKey].filter(Boolean))) {
          const key = memberKey(owner, name);
          if (!gameByMember.has(key)) gameByMember.set(key, new Set());
          gameByMember.get(key).add(game);
        }
      }
    }
    const add = (group, index, input, identity, quote) => {
      const translation = quote ? task('translation', quote, identity) : null;
      const original = usageInput(group, input, translation);
      const id = group + ':' + index;
      const form = quote && observedForm(quote.en, spellings);
      if (!form) {
        const meaning = task('usage', original, usageIdentity(group, identity));
        const item = {id, meaning, translation};
        evidence.push(item);
        return item;
      }
      const meaning = task('usage', {...original, word: form, spellings: [form]}, [form, group, identity]);
      const previousMeaning = taskId('usage', original);
      if (form === word && meaning !== previousMeaning) {
        const matching = tasks.get(meaning).compatibleIds ?? new Set();
        matching.add(previousMeaning);
        tasks.get(meaning).compatibleIds = matching;
      }
      const item = {id, meaning, translation, previousMeaning};
      if (!observations.has(meaning)) observations.set(meaning, []);
      observations.get(meaning).push({item, word, form, original, identity: usageIdentity(group, identity)});
      evidence.push(item);
      return item;
    };
    row.projects.forEach((record, i) => {
      const source = row.projectSources?.[i];
      const input = source ? {record, marker: source.marker, text: source.text, inline: source.inline, ipa: source.ipa} : record;
      const matches = gameByMember.get(memberKey(...record));
      if (matches?.size !== 1 || source?.inline || source?.recordIds?.length || source?.text?.length) {
        add('project', i, input, source?.marker ?? record);
        return;
      }
      const [game] = matches;
      const meaning = taskId('usage', game.input);
      const id = 'project:' + i;
      // Keep previously reviewed entry drafts valid. Only the route to the judgment changes.
      const previousMeaning = taskId('usage', usageInput('project', input));
      evidence.push({id, meaning, translation: null, previousMeaning});
      if (!aliases.has(meaning)) aliases.set(meaning, []);
      aliases.get(meaning).push({id, project: record[0], entry: record[1]});
    });
    games.forEach(({input, name, previous}, i) => {
      const meaning = task('usage', input, [input.word, 'game', name]);
      if (meaning !== previous) {
        const matching = tasks.get(meaning).compatibleIds ?? new Set();
        matching.add(previous);
        tasks.get(meaning).compatibleIds = matching;
      }
      evidence.push({id: 'game:' + i, meaning, translation: null});
    });
    row.references.forEach((reference, i) => {
      const game = Array.isArray(reference[0]);
      const [label, en, zh, , external, note] = game ? reference[1] : reference;
      const sources = row.referenceSources?.[i]?.sources ?? [];
      const owners = game ? [...reference[0]].sort() : [];
      // Use the original record IDs, never the example's position in a generated shard.
      const locators = [...new Set(sources.map(source => JSON.stringify([
        source.collection ?? source.project ?? null, source.recordId ?? source.sourcePath ?? null,
        source.location ?? null,
      ])))].sort();
      const quote = present(en) ? {owners, locators, label, en, zh: zh ?? '', note: game ? reviewTranslationNote(note, external) : null,
        ...(locators.length ? {} : {unlocated: reference})} : null;
      const identity = locators.length ? [owners, locators.map(locator => JSON.parse(locator).slice(0, 2))] :
        [owners, label, game ? external?.[1]?.[0] ?? en : [reference[3], en]];
      const item = add('example', i, {owners, en, label, locators, ...(quote ? {} : {reference, external})}, identity, quote);
      if (row.referenceSources?.[i]?.word === word) {
        directExamples.add(item.meaning);
        if (item.previousMeaning) directExamples.add(item.previousMeaning);
        if (item.translation) directExamples.add(item.translation);
      }
      const pair = owners.includes('gta') && external ? gtaSourcePair(reference[1]) : null;
      if (item?.translation && pair && pair[1] === en && pair[2] === zh && !note && !external[2]
          && label === '游戏原文 · 游戏简中') verifiedPairs.add(item.translation);
    });
    // 原文与义项共同决定通过版本。分片路径、排序和词频不影响结论。
    if (row.originals?.length) {
      const senses = row.gameCatalogue.find(([name]) => spelling(name) === word)[2];
      for (const record of row.originals) {
        const {project, id} = record;
        const input = {word, group: 'original', evidence: record, senses};
        const meaning = task('usage', input, [word, 'original', project, id]);
        // 不同词引用同一记录时只校对一次译文；义项变化只重排本词用法。
        const translation = task('translation', record, ['original', project, id]);
        evidence.push({id: 'original:' + JSON.stringify([project, id]), meaning, translation});
        if (!aliases.has(translation)) aliases.set(translation, []);
        aliases.get(translation).push({word,project,id});
      }
    }
    if (row.originals?.length && !row.candidate) {
      const originals = new Map(row.originals.map(record=>[JSON.stringify([record.project,record.id]),record]));
      for (const item of evidence) {
        if (!item.id.startsWith('example:') || !item.translation) continue;
        const record = matchingOriginal(row,Number(item.id.slice(8)),tasks.get(item.translation).input,originals);
        if (!record) continue;
        // 保留例句用法的历史摘要。翻译仅派发一次，旧报告和已签收回执仍可比对。
        item.previousTranslation = item.translation;
        previousTranslations.add(item.translation);
        item.translation = taskId('translation',record);
        if (directExamples.has(item.previousTranslation)) directExamples.add(item.translation);
        aliases.get(item.translation).push({word,id:item.id});
      }
    }
    row.candidate?.sources.forEach((source, i) => {
      const {id, sourcePath, sourceIsInput, en, zh, context} = source;
      const quote = {project: row.candidate.project ?? null, id,
        sourcePath: sourceIsInput && row.candidate.project ? null : sourcePath ?? null,
        en, zh: zh ?? '', context: context ?? null};
      add('source', i, {project: quote.project, en, context: quote.context}, [quote.project, quote.sourcePath, id], quote);
    });
    const entry = row.candidate ? task('entry', {word, spellings, project: row.candidate.project,
      ipa: row.candidate.ipa, meaning: row.candidate.meaning,
      evidence: evidence.map(({id, meaning, translation, previousMeaning}) => ({
        id, meaning: previousMeaning ?? meaning, translation, example: tasks.get(translation)?.input.en ?? null,
      })),
    }, [row.candidate.project, word]) : null;
    return {word, evidence, entry};
  });
  for (const [meaning, entries] of observations) {
    const distinct = new Map(entries.map(entry => [entry.item.previousMeaning, entry]));
    if (distinct.size > 1) {
      aliases.set(meaning, [...distinct.values()].map(({item, word, form}) => ({id: item.id, word, observedForm: form})));
      continue;
    }
    const [{item, original, identity}] = entries;
    if (item.previousMeaning === meaning) continue;
    tasks.delete(meaning);
    const originalId = task('usage', original, identity);
    for (const entry of entries) entry.item.meaning = originalId;
  }
  for (const {evidence} of rows) for (const {translation} of evidence) previousTranslations.delete(translation);
  for (const id of previousTranslations) {
    tasks.delete(id);
    verifiedPairs.delete(id);
    directExamples.delete(id);
  }
  for (const [id,refs] of aliases) {
    if (refs.length === 1 && tasks.get(id)?.kind === 'translation') aliases.delete(id);
  }
  return {tasks, rows, aliases, verifiedPairs, directExamples};
}
