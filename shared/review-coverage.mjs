// 批次按当前任务版本核对。全库统计按原文去重，未核与误译、漏义分开。
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {spelling} from './words.js';
import {fileURLToPath} from 'node:url';
import {gameProfiles} from './game-projects.mjs';
import {bilingual,withOriginalSnapshot,normalizeOriginal} from './original-store.mjs';
import {readReviewDecisions} from './tracked-word-review.mjs';
import {completedWords,publishedWords} from './review-status.mjs';
import {withReviewIndex} from './review-index.mjs';
import {reviewReport} from './review-report.mjs';
import {originalReader} from './review-originals.mjs';
import {reviewTasks,retained,groupedApprovals} from './review-tasks.mjs';
import {reportTarget,tsvRow} from './report-target.mjs';
import {auditTranslations} from './audit-originals.mjs';

export function batchCoverage(report,tracked) {
  const {tasks,rows}=reviewTasks(report);
  const reviewed=new Set([...tasks.keys()].filter(id=>retained(tracked.incremental[id]?.answer)));
  const pending=[];
  for (const {word,evidence} of rows) for (const {id,meaning,translation} of evidence) {
    if (!id.startsWith('example:')) continue;
    const [usage,translated]=groupedApprovals(report[word],word,Number(id.slice(8)),tracked.grouped,tasks.get(translation)?.input);
    if (usage) reviewed.add(meaning);
    if (translated) reviewed.add(translation);
  }
  for (const {word,evidence,entry} of rows) {
    const gaps=[];
    for (const {id,meaning,translation} of evidence) {
      const usage=!reviewed.has(meaning);
      const translate=translation ? !reviewed.has(translation) : id.startsWith('example:');
      if (usage || translate) gaps.push({id,usage,translate});
    }
    if (entry || gaps.length || !evidence.length) pending.push({word,gaps,entry});
  }
  return {words:rows.length,tasks:tasks.size,reviewed:reviewed.size,pending};
}

// 从原文凭证反推候选，独立于发布名单，防止名单漏词时验收仍然通过。
export function unpublishedProofs(tracked,active,published) {
  const missing=new Set();
  for (const {word,answer} of Object.values(tracked.incremental)) {
    if (!word || !answer.original || !retained(answer)) continue;
    const key=spelling(word);
    if (active.has(key) && !published.has(key)) missing.add(key);
  }
  return [...missing].sort();
}

export function siteCoverage(root,saveReport) {
  const gaps=saveReport && [tsvRow(['作品与原文定位','关联词数','证据版本'])];
  const published=publishedWords(readFileSync(path.join(root,'shared/words.js'),'utf8'));
  const active=new Set();
  const tracked=readReviewDecisions();
  const issues=[];
  const projects=withOriginalSnapshot(root,db=>{
    const counts=db.prepare('SELECT count(*) words FROM members WHERE project=?');
    const links=db.prepare('SELECT count(*) links FROM members JOIN occurrences USING(member) WHERE project=?');
    const records=db.prepare('SELECT record,id,en,zh,note FROM records WHERE project=? ORDER BY id');
    const detail=gaps && db.prepare(`SELECT lower(hex(version)) AS version,
      (SELECT count(*) FROM occurrences o WHERE o.record=r.record) AS links FROM records r WHERE record=?`);
    const covered=db.prepare('SELECT revision FROM coverage WHERE project=?');
    const owners=db.prepare('SELECT word FROM entries WHERE project=?');
    return [...gameProfiles.keys()].map(project=>{
      let originals=0,nonBilingual=0,disabled=0;
      const samples=[];
      for (const {word} of owners.iterate(project)) {
        active.add(word);
        if (published.has(word)) disabled++;
      }
      for (const row of records.iterate(project)) {
        originals++;
        if (!bilingual({...row,note:JSON.parse(row.note)})) {
          nonBilingual++;
          const locator=project+'#'+row.id;
          if (samples.length<3) samples.push(locator);
          if (gaps) {
            const {version,links}=detail.get(row.record);
            gaps.push(tsvRow([locator,links,version]));
          }
        }
      }
      if (!covered.get(project)) issues.push({project,problem:'尚未全作转存'});
      return {project,...counts.get(project),...links.get(project),originals,nonBilingual,samples,disabled};
    });
  });
  const stats=withReviewIndex(root,index=>{
    const report=reviewReport(root,index,[...published]);
    const read=originalReader(root,({project},rows)=>[...new Map(Array.from(rows,r=>[r.id,normalizeOriginal(project,r)])).values()]);
    for (const [word,row] of Object.entries(report)) read(word,row,index.definition);
    completedWords(report,tracked,index.definition,issues);
    const omitted=unpublishedProofs(tracked,active,published);
    const reopened=[];
    for (let i=0;i<omitted.length;i+=64) {
      const batch=reviewReport(root,index,omitted.slice(i,i+64));
      for (const [word,row] of Object.entries(batch)) read(word,row,index.definition);
      for (const word of completedWords(batch,tracked,index.definition,reopened))
        issues.push({word,problem:'已通过当前原文校对却未置灰'});
    }
    const translations=Object.values(report).some(row=>row.originals?.length) ? auditTranslations(report) : {conflicts:[]};
    issues.push(...translations.conflicts);
    return {...batchCoverage(report,tracked),translations,reopened};
  });
  if (gaps) saveReport(gaps.join('\n')+'\n');
  return {projects,disabled:published.size,stats,issues};
}

if (import.meta.main) {
  const args=process.argv.slice(2);
  const file=args[0] && !args[0].startsWith('--') ? args[0] : null;
  if (file && args.length>1) throw Error('仅接受一份校对报告');
  const result=file ? batchCoverage(JSON.parse(readFileSync(file,'utf8').replace(/^\ufeff/u,'')),readReviewDecisions())
    : siteCoverage(fileURLToPath(new URL('../',import.meta.url)),reportTarget(args));
  console.log(JSON.stringify(result,null,2));
  if (result.issues?.length || result.stats?.pending.length || result.pending?.length) process.exitCode=1;
}
