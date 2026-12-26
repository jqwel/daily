// 只迁移已发布、仍通过旧版完整性检查且原文能逐条绑定例句的凭证。
import {readFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';
import {withReviewIndex} from './review-index.mjs';
import {reviewReport} from './review-report.mjs';
import {originalReader} from './review-originals.mjs';
import {normalizeOriginal} from './original-store.mjs';
import {reviewTasks, retained} from './review-tasks.mjs';
import {completedWords, publishedWords} from './review-status.mjs';
import {readReviewDecisions, updateReviewDecisions} from './tracked-word-review.mjs';

export function bindReviewedExamples(report,tracked,definition) {
  const legacy = Object.fromEntries(Object.entries(report).map(([word,row])=>{
    const {originals,originalCounts,...old} = row;
    return [word,old];
  }));
  const approved = new Set(completedWords(legacy,tracked,definition));
  const {tasks,rows} = reviewTasks(report);
  const additions = {};
  const skipped = [];
  for (const {word,evidence} of rows) {
    const missing = {};
    const originals = evidence.filter(item=>item.id.startsWith('original:'));
    const proof = new Map(evidence.filter(item=>item.previousTranslation).map(item=>[item.translation,item]));
    if (!approved.has(word) || !originals.length || originals.some(item=>!proof.has(item.translation))) {
      skipped.push(word);
      continue;
    }
    for (const item of originals) {
      const {project,id} = tasks.get(item.translation).input;
      const example = proof.get(item.translation);
      for (const [key,previous] of [[item.meaning,example.meaning],[item.translation,example.previousTranslation]]) {
        if (tracked.incremental[key]) {
          if (!retained(tracked.incremental[key].answer)) throw Error('校对记录冲突 '+word+' '+id);
          continue;
        }
        const usage = key === item.meaning;
        missing[key] = {identity:tasks.get(key).identity, answer:{action:'retain',
          reason:'原文与已通过校对的例句逐条匹配，沿用同一作品、记录、英文和有效译文的结论。',
          previous,...(usage ? {original:{project,id}} : {})},...(usage ? {word} : {})};
      }
    }
    const projected = {...tracked,incremental:{...tracked.incremental,...missing}};
    if (!completedWords({[word]:report[word]},projected,definition).length) skipped.push(word);
    else Object.assign(additions,missing);
  }
  return {additions,skipped};
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length && (args.length !== 1 || args[0] !== '--apply')) throw Error('仅支持 --apply');
  const root = fileURLToPath(new URL('../',import.meta.url));
  const loader = readFileSync(new URL('words.js',import.meta.url),'utf8');
  const migrate = tracked=>withReviewIndex(root,index=>{
    const normalized = new Set(Object.values(tracked.incremental).filter(item=>item.answer.original).map(item=>item.word));
    const words = [...publishedWords(loader)].filter(word=>!normalized.has(word));
    const report = reviewReport(root,index,words);
    const read = originalReader(root,({project},rows)=>Array.from(rows,row=>normalizeOriginal(project,row)));
    for (const [word,row] of Object.entries(report)) read(word,row,index.definition);
    const {additions,skipped} = bindReviewedExamples(report,tracked,index.definition);
    if (args.length && skipped.length) throw Error('无法证明等价，未写入 '+skipped.join('、'));
    Object.assign(tracked.incremental,additions);
    return {words:words.length,receipts:Object.keys(additions).length,skipped,applied:Boolean(args.length)};
  });
  console.log(JSON.stringify(args.length ? updateReviewDecisions(migrate) : migrate(readReviewDecisions())));
}
