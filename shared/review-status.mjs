import {native} from "./native.mjs";
import {publicationSources} from "./publication-sources.mjs";
import {singleGtaSource} from "./review-local-evidence.mjs";
import {libraryData} from './library-data.mjs';
import {spelling} from './words.js';
import {withOriginalReader} from './review-originals.mjs';
import {bilingual} from './original-store.mjs';
import {reviewReport} from './review-report.mjs';
import {reviewTasks, groupedApprovals, retained} from './review-tasks.mjs';
import {withReviewIndex} from './review-index.mjs';
import {readReviewDecisions} from './tracked-word-review.mjs';
import {effectiveTranslation, gameSourcePath, gameUsageInput, parseAssignment, reviewTaskId} from './word-review-sources.mjs';

export function publishedWords(loader) {
  const data = loader.match(/const reviewedWords = new Set\((\[.*\])\);/u);
  if (!data) throw Error('页面缺少校对状态清单');
  return new Set(JSON.parse(data[1]));
}

// 使用与校对队列相同的证据版本。词头、义项和每条例句的译文均须有通过结论。
export function completedWords(report, {incremental, grouped}, definition, issues = []) {
  const {rows, tasks} = reviewTasks(report);
  const passed = id => retained(incremental[id]?.answer);
  return rows.filter(({word, evidence, entry}) => {
    const row = report[word];
    const fail = problem => {
      issues.push({word,problem});
      return false;
    };
    if (row.sourceError) return fail(row.sourceError);
    if (entry || !row.references.length || !evidence.length) return fail('缺少已发布词条或例句');
    // 原文可能只有本地定位，不能因报告里只有用法例句而误判整词已完成。
    const game = row.gameCatalogue.find(([name]) => spelling(name) === word);
    if (game) {
      const [, , , sources, metadata] = definition(word);
      if (game[3].some(([owner]) => !metadata[owner])) return fail('缺少所属作品的原文清单');
      const located = new Set(row.referenceSources.flatMap(ref => ref.sources.map(
        source => JSON.stringify([source.project, String(source.recordId)]))));
      for (const [owner, [, count]] of Object.entries(metadata)) {
        if (row.originalCounts) {
          if (count === 0 && !game[3].find(([id])=>id === owner)?.[1]) continue;
          const summary = row.originalCounts[owner];
          const records = row.originals.filter(record => record.project === owner);
          if (!summary || summary.total !== count || !summary.distinct ||
              summary.distinct !== records.length || summary.distinct > count ||
              new Set(records.map(record=>record.id)).size !== records.length)
            return fail(owner+' 原文覆盖不完整，应有 '+count+' 条');
          continue;
        }
        // 兼容仅有例句任务的旧批次。只有定位已证明完整，才可沿用历史通过结论。
        const records = sources[owner] ?? [];
        if (records.length && records.every(Number.isSafeInteger)) {
          const listing = game[3].find(([id]) => id === owner);
          const matched = new Set();
          row.references.forEach(([, sample], i) => {
            if (!listing || sample?.[4]?.[0] !== (listing[5] ?? word)) return;
            for (const s of row.referenceSources[i].sources) {
              if (s.project === owner && s.sourcePath === gameSourcePath(owner) &&
                  s.recordId && s.recordId === sample[4][1]?.[0]) matched.add(s.recordId);
            }
          });
          if (matched.size !== count || records.reduce((sum,n)=>sum+n,0) !== count)
            return fail(owner+' 旧报告未覆盖完整原文');
          continue;
        }
        if (records.length !== count || records.some(record => !Array.isArray(record) ||
          !located.has(JSON.stringify([owner, String(record[0])])))) return fail(owner+' 旧报告缺少原文定位');
      }
    }
    return evidence.every(({id, meaning, translation}) => {
      if (id.startsWith('original:')) {
        const record = tasks.get(meaning).input.evidence;
        return (bilingual(record) && passed(meaning) && passed(translation)) || fail(record.project+'/'+record.id+' 缺少当前原文、译文或义项的通过记录');
      }
      if (!id.startsWith('example:')) return passed(meaning) || fail(id+' 义项未通过');
      if (!translation) return fail(id+' 缺少译文');
      const quote = tasks.get(translation).input;
      if (quote.version ? !bilingual(quote) : !quote.en?.trim() || !/\p{Script=Han}/u.test(effectiveTranslation(quote))) return fail(id+' 双语例句不完整');
      if (passed(meaning) && passed(translation)) return true;
      const i = Number(id.slice(8));
      const [usage, translated] = groupedApprovals(row,word,i,grouped,quote);
      return ((passed(meaning) || usage) && (passed(translation) || translated)) || fail(id+' 例句用法或译文未通过');
    });
  }).map(row => row.word);
}

export function publishReviewStatus(root, loader, catalogue, affected) {
  const tracked = readReviewDecisions();
  const candidates = new Set();
  const normalized = new Set();
  for (const item of Object.values(tracked.incremental)) {
    if (item.word && item.answer.original) normalized.add(spelling(item.word));
    if (item.word && retained(item.answer)) candidates.add(spelling(item.word));
  }
  for (const {decisions} of Object.values(tracked.grouped)) {
    for (const key of Object.keys(decisions)) if (key.startsWith('usage:')) candidates.add(spelling(key.slice(6)));
  }
  // 早期通过记录只有任务摘要，可由当前游戏词头反查。摘要命中只用于筛选候选。
  catalogue ??= parseAssignment(libraryData(root).games).value;
  for (const row of catalogue) {
    if (affected && !affected.has(spelling(row[0]))) continue;
    const input = gameUsageInput(row);
    if (retained(tracked.incremental[reviewTaskId('usage', input)]?.answer)) candidates.add(input.word);
    else candidates.delete(input.word);
  }
  const active = new Set(catalogue.map(([name])=>spelling(name)));
  const words = [...candidates].filter(word=>(!affected || affected.has(word)) && (!normalized.has(word) || active.has(word))).sort();
  const verified=affected || !native ? undefined : publicationSources(root,loader);
  const complete = !words.length && affected ? [] : withReviewIndex(root, index => withOriginalReader(root, read => {
    const result = [];
    const gtaSource=singleGtaSource(root);
    for (let i = 0; i < words.length; i += 64) {
      const report = reviewReport(root,index,words.slice(i,i+64),undefined,undefined,gtaSource);
      for (const [word,row] of Object.entries(report)) {
        // 正式发布一律回查完整原文，旧例句凭证仅在显式迁移时使用。
        if (!active.has(word)) continue;
        try {
          read(word,row,index.definition);
        } catch (error) {
          row.sourceError = error.message;
        }
      }
      const issues = [];
      result.push(...completedWords(report, tracked, index.definition, issues));
      for (const {word,problem} of issues) {
        if (normalized.has(word)) console.warn('保留反馈入口',word,problem);
      }
    }
    return result;
  },{verified}), loader);
  verified?.commit();
  if (affected) {
    for (const word of publishedWords(loader)) if (!affected.has(word)) complete.push(word);
    complete.sort();
  }
  const updated = loader.replace(/const reviewedWords = new Set\(\[.*\]\);/u,
    () => 'const reviewedWords = new Set(' + JSON.stringify(complete) + ');');
  const actual = publishedWords(updated);
  if (complete.length !== actual.size || complete.some(word=>!actual.has(word))) throw Error('发布置灰名单与校对结果不符');
  return updated;
}
