import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {withReviewIndex} from './review-index.mjs';
import {withOriginalReader} from './review-originals.mjs';
import {reviewReport} from './review-report.mjs';
import {readReviewDecisions} from './tracked-word-review.mjs';
import {completedWords, publishedWords} from './review-status.mjs';

export function publicationIssues(words, passed, published) {
  const issues = [];
  for (const word of words) {
    if (!passed.has(word)) issues.push({word,problem:'未通过当前证据校对'});
    if (!published.has(word)) issues.push({word,problem:'发布后未置灰'});
  }
  return issues;
}

// 以本批明确要求验收的词为基准，防止发布候选筛选漏词后出现空集合假通过。
export function verifyReviewStatus(root, file) {
  const read = name => fs.readFileSync(path.join(root,name),'utf8');
  const expected = JSON.parse(fs.readFileSync(file,'utf8'));
  const words = Object.keys(expected);
  if (!words.length) throw Error('没有待验收词条');
  const asset = read('index.html').match(/shared\/hashed\/words\.([a-f0-9]{24})\.js/u);
  if (!asset) throw Error('首页未引用带版本的词库');
  const loader = read(asset[0]).replaceAll('\r\n','\n');
  if (createHash('sha256').update(loader).digest('hex').slice(0,24) !== asset[1] ||
      loader !== read('shared/words.js').replaceAll('\r\n','\n')) throw Error('发布词库版本不一致');
  const published = publishedWords(loader);
  const tracked = readReviewDecisions();
  const issues = [];
  let records = 0;
  withReviewIndex(root,index => withOriginalReader(root,readOriginals => {
    const report = reviewReport(root,index,words);
    for (const [word,row] of Object.entries(report)) {
      readOriginals(word,row,index.definition);
      const current = new Set(row.originals?.map(item=>item.version));
      records += current.size;
      for (const {version,project,id} of expected[word].originals ?? []) {
        if (!current.has(version)) issues.push({word,problem:project+'/'+id+' 原文版本已变化或缺失'});
      }
    }
    const passed = new Set(completedWords(report,tracked,index.definition,issues));
    issues.push(...publicationIssues(words,passed,published));
  }),loader);
  if (issues.length) throw Error(JSON.stringify(issues,null,2));
  console.log(JSON.stringify({verified:words.length,records,disabled:words.length}));
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.length !== 3) throw Error('请传入本批校对报告路径');
  verifyReviewStatus(fileURLToPath(new URL('../',import.meta.url)),process.argv[2]);
}
