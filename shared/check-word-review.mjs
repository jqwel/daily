import {reviewTasks} from './review-tasks.mjs';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';

const [command, reportPath, decisionsPath, ...extra] = process.argv.slice(2);
if (!reportPath || extra.length ||
    !((command === 'template' && !decisionsPath) || (command === 'check' && decisionsPath))) {
  throw new Error('Usage: node shared/check-word-review.mjs template REPORT | check REPORT DECISIONS');
}

const reportBytes = readFileSync(reportPath);
const reportHash = createHash('sha256').update(reportBytes).digest('hex');
const report = JSON.parse(reportBytes.toString('utf8').replace(/^\ufeff/, ''));
// 模板、队列、验收共用证据标识，记录 ID 可含冒号。
const ids = new Map(reviewTasks(report).rows.map(({word,evidence})=>[word,evidence.map(item=>item.id)]));
function evidenceEnglish(row, id) {
  if (typeof id !== 'string') return undefined;
  const [group, index] = id.split(':');
  if (group === 'source') return row.candidate?.sources[index]?.en;
  if (group !== 'example') return undefined;
  const reference = row.references[index];
  return Array.isArray(reference?.[0]) ? reference[1][1] : reference?.[1];
}
const words = Object.entries(report);

if (command === 'template') {
  const decisions = Object.fromEntries(words.map(([word, row]) => [word, {
    ipa: '',
    meaning: '',
    example: null,
    evidence: Object.fromEntries(ids.get(word).map(id => [id, {action: 'pending', reason: ''}])),
  }]));
  console.log(JSON.stringify({reportHash, decisions}, null, 2));
} else {
  const {reportHash: reviewedHash, decisions} = JSON.parse(
    readFileSync(decisionsPath, 'utf8').replace(/^\ufeff/, ''),
  );
  if (reviewedHash !== reportHash) throw new Error('Decisions refer to a different report');
  const reasons = [];
  const ready = [];
  const present = value => typeof value === 'string' && value.trim().length > 0;
  const han = value => typeof value === 'string' && /\p{Script=Han}/u.test(value);
  for (const word of Object.keys(decisions)) {
    if (!Object.hasOwn(report, word)) reasons.push(word + ': unexpected word');
  }
  for (const [word, row] of words) {
    const decision = Object.hasOwn(decisions, word) ? decisions[word] : null;
    if (!decision || typeof decision.evidence !== 'object' || !decision.evidence) {
      reasons.push(word + ': missing decisions');
      continue;
    }
    const initialCount = reasons.length;
    const expected = new Set(ids.get(word));
    for (const [id, verdict] of Object.entries(decision.evidence)) {
      if (!expected.delete(id)) {
        reasons.push(word + ': unexpected evidence ' + id);
        continue;
      }
      const action = verdict?.action;
      if (!['retain', 'revise'].includes(action) || !present(verdict.reason)) {
        reasons.push(word + ': ' + id + ' needs a resolved action and reason');
      }
      if (action === 'revise' && !han(verdict.meaning) && !han(verdict.translation)) {
        reasons.push(word + ': ' + id + ' needs a revised Chinese meaning or translation');
      }
      const source = id.startsWith('source:') && row.candidate.sources[Number(id.split(':')[1])];
      if (source?.needsTranslation && (action !== 'revise' || !han(verdict.translation))) {
        reasons.push(word + ': ' + id + ' needs a Chinese source translation');
      }
    }
    for (const id of expected) reasons.push(word + ': missing evidence ' + id);
    if (row.candidate && (!/^\/[^/\r\n]+\/$/u.test(decision.ipa) || !han(decision.meaning)
        || !present(decision.example?.en) || !han(decision.example?.zh)
        || evidenceEnglish(row, decision.example?.evidenceId) !== decision.example?.en)) {
      reasons.push(word + ': import needs IPA, Chinese meaning and a bilingual example tied to evidence');
    }
    if (initialCount === reasons.length) ready.push(word);
  }
  console.log(JSON.stringify({ready, unresolved: reasons}, null, 2));
  if (reasons.length) process.exitCode = 1;
}
