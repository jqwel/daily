// 从已发布词条逐作回读出处，独立核对本地同构库。不会触发同步或登记校对结论。
// node shared/audit-originals.mjs [作品ID ...] [--strict]
// --source "作品ID#记录ID" 扫描整作并列出指定记录在两端的词形。
// --report 报告路径 单独检查已有校对报告。--strict 遇到覆盖缺口或译文冲突时返回失败。
import {readFileSync} from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {gameProfiles} from './game-projects.mjs';
import {bilingual, normalizeOriginal, splitLocator, withOriginalSnapshot} from './original-store.mjs';
import {reviewSnapshot} from './review-index.mjs';
import {originalReader} from './review-originals.mjs';
import {publishedWords} from './review-status.mjs';
import {reviewTasks} from './review-tasks.mjs';
import {effectiveTranslation, referenceQuote, parseAssignment} from './word-review-sources.mjs';
import {spelling} from './words.js';

// 按作品隔离记录 ID。分别统计整条未转换、反查部分命中、旧关联残留和内容变化。
export function auditProject(db, project, scan, {focus, published = new Set()} = {}) {
  const stored = new Map();
  for (const entry of db.prepare('SELECT * FROM entries WHERE project=?').iterate(project))
    stored.set(entry.word,entry);
  const ids = new Set();
  for (const {id} of db.prepare(`SELECT id FROM records r WHERE project=? AND EXISTS
    (SELECT 1 FROM occurrences o WHERE o.record=r.record)`).iterate(project)) ids.add(id);
  const lookup = db.prepare(`SELECT r.id,lower(hex(r.version)) AS version FROM terms
    JOIN members m USING(term) JOIN occurrences o USING(member) JOIN records r USING(record)
    WHERE m.project=? AND word=? AND r.project=m.project ORDER BY o.position`);
  const summary = {project, storedWords:stored.size, words:0, records:0, links:0, matched:0,
    absentRecords:0, partialRecords:0, missingOnKnownRecords:0, staleLinks:0, changedLinks:0,
    changedEntries:0, nonBilingual:0, disabledWithoutTranslation:[], samples:[]};
  const partial = new Set(), versions = new Map(), flagged = new Set(), visited = new Set();
  const sample = (problem,word,id) => {
    if (summary.samples.length < 5) summary.samples.push({problem,word,id});
  };
  if (focus) summary.source = {id:focus, stored:db.prepare(
    'SELECT word FROM links WHERE project=? AND id=? ORDER BY word').all(project,focus).map(row=>row.word), published:[]};
  function compare({word,project:owner,count,frequency,ipa,senses},rows) {
    if (owner !== project || visited.has(word) || !rows.length || count !== rows.length)
      throw Error('词条重复、作品或原文数量不符 '+project+'/'+word);
    visited.add(word);
    const entry = stored.get(word);
    if (entry && (entry.source_count !== count || entry.frequency !== frequency ||
        entry.ipa !== ipa || entry.senses !== JSON.stringify(senses))) {
      summary.changedEntries++;
      sample('词条信息已变化',word);
    }
    const expected = new Map();
    for (const row of rows) {
      const {id,version} = normalizeOriginal(project,row);
      if (!versions.has(id)) {
        versions.set(id,version);
        if (!ids.has(id)) summary.absentRecords++;
        if (!bilingual(row)) summary.nonBilingual++;
      } else if (versions.get(id) !== version) throw Error('同一原文版本冲突 '+project+'/'+id);
      if (published.has(word) && !bilingual(row)) flagged.add(word);
      expected.set(id,version);
    }
    if (expected.has(focus)) summary.source.published.push(word);
    summary.links += expected.size;
    if (entry) {
      stored.delete(word);
      for (const {id,version} of lookup.iterate(project,word)) {
        if (!expected.has(id)) {
          summary.staleLinks++;
          sample('多余关联',word,id);
        } else if (expected.get(id) !== version) {
          summary.changedLinks++;
          sample('证据版本已变化',word,id);
        } else summary.matched++;
        expected.delete(id);
      }
    }
    for (const id of expected.keys()) if (ids.has(id)) {
      partial.add(id);
      summary.missingOnKnownRecords++;
      sample('反查漏词',word,id);
    }
    return rows;
  }
  scan(compare);
  if (!visited.size) throw Error('没有待核对的已发布词条 '+project);
  for (const word of stored.keys()) {
    summary.staleLinks += lookup.all(project,word).length;
    sample('词条已移除',word);
  }
  summary.words = visited.size;
  summary.records = versions.size;
  summary.partialRecords = partial.size;
  summary.disabledWithoutTranslation = [...flagged].sort();
  summary.complete = !stored.size && !summary.staleLinks && !summary.changedEntries && summary.links === summary.matched;
  if (focus) summary.source.published.sort();
  return summary;
}

export function audit(root, projects, focus, file) {
  const loader = () => readFileSync(path.join(root,'shared/words.js'),'utf8');
  const before = loader();
  const snapshot = reviewSnapshot(root,before);
  const published = publishedWords(before);
  const catalogue = new Map(parseAssignment(snapshot.games).value.map(game=>[spelling(game[0]),game]));
  const shards = snapshot.shards.filter(([file])=>file.startsWith('shared/game-words/'));
  const results = withOriginalSnapshot(root, db => projects.map(project => auditProject(db,project,compare=>{
    const read = originalReader(root,compare);
    const remaining = new Set();
    for (const [word,game] of catalogue) if (game[3].some(([owner])=>owner===project)) remaining.add(word);
    for (const [file,hash] of shards) {
      for (const [word,definition] of Object.entries(snapshot.unpack(file,hash))) {
        if (!remaining.delete(word)) continue;
        read(word,{gameCatalogue:[catalogue.get(word)]},()=>definition,project);
      }
    }
    if (remaining.size) throw Error(project+' 缺少词典详情 '+[...remaining].slice(0,5).join('、'));
  },{focus,published})),file);
  if (loader() !== before || reviewSnapshot(root).version !== snapshot.version)
    throw Error('检查期间发布版本发生变化，请重试');
  return {version:snapshot.version,results};
}

// 在同一份报告内比对两条校对路径。译文相同仍可能有不同上下文，只提示复用机会。
export function auditTranslations(report) {
  const {rows,tasks} = reviewTasks(report);
  const seen = new Set(), split = new Set(), conflicts = [];
  let originals = 0;
  for (const {word,evidence} of rows) {
    const records = new Map();
    for (const {id,translation} of evidence) if (id.startsWith('original:')) {
      const {project,id:recordId} = tasks.get(translation).input;
      records.set(JSON.stringify([project,recordId]),translation);
      originals++;
    }
    for (const {id,translation,previousTranslation} of evidence) {
      if (!translation || !id.startsWith('example:')) continue;
      const example = previousTranslation ? referenceQuote(report[word].references[Number(id.slice(8))]) : tasks.get(translation).input;
      const ref = report[word].referenceSources[Number(id.slice(8))];
      for (const {project,recordId,collection,role} of ref.sources) {
        if (!project || recordId == null || collection || role === 'authored') continue;
        const key = records.get(JSON.stringify([project,String(recordId)]));
        if (!key) continue;
        const original = tasks.get(key).input;
        const pair = key + '/' + translation;
        if (original.en !== example.en || seen.has(pair)) continue;
        seen.add(pair);
        const fromOriginal = effectiveTranslation(original), fromExample = effectiveTranslation(example);
        if (fromOriginal !== fromExample) conflicts.push({word,project,recordId,fromOriginal,fromExample});
        else if (fromOriginal?.trim() && key !== translation) split.add(key);
      }
    }
  }
  if (!originals) throw Error('报告中没有可对照的原文任务');
  return {words:rows.length, originals, matchedPairs:seen.size, separateTranslationKeys:split.size, conflicts};
}

export function passesAudit(report) {
  return !report.results.some(row=>!row.complete || row.disabledWithoutTranslation.length ||
      (row.source && !row.source.published.length));
}

function main() {
  const {positionals,values} = parseArgs({allowPositionals:true,options:{
    source:{type:'string'},report:{type:'string'},strict:{type:'boolean'}
  }});
  if (values.report !== undefined) {
    if (values.source !== undefined || positionals.length) throw Error('--report 只检查指定报告，不能另传作品或原文');
    const result = auditTranslations(JSON.parse(readFileSync(values.report,'utf8').replace(/^\ufeff/,'')));
    console.log(JSON.stringify(result,null,2));
    if (values.strict && result.conflicts.length) process.exitCode = 1;
    return;
  }
  if (values.source !== undefined && positionals.length) throw Error('--source 已指定作品，不能另传作品 ID');
  const [owner,focus] = values.source === undefined ? [] : splitLocator(values.source);
  const projects = owner ? [owner] : positionals.length ? [...new Set(positionals)] : [...gameProfiles.keys()];
  for (const id of projects) if (!gameProfiles.has(id)) throw Error('未知作品 '+id);
  const report = audit(fileURLToPath(new URL('../',import.meta.url)),projects,focus);
  console.log(JSON.stringify(report,null,2));
  if (values.strict && !passesAudit(report)) process.exitCode = 1;
}

if (import.meta.main) main();
