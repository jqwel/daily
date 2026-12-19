// 同一请求共用一个全站索引快照。默认只显示索引摘要，按需回查本地逐条原文。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseArgs} from 'node:util';
import {spelling,sentenceText} from './words.js';
import {gameProfiles,gamePage} from './game-projects.mjs';
import {withReviewIndex} from './review-index.mjs';
import {reviewReport} from './review-report.mjs';
import {wordsForSources} from './original-store.mjs';
import {withOriginalReader} from './review-originals.mjs';
import {referenceQuote,effectiveTranslation} from './word-review-sources.mjs';

function summarize(word,row,index,order,examples) {
  const exact = [], related = [];
  function add(item) {
    (spelling(item.word) === word ? exact : related).push(item);
  }
  row.projects.forEach(([project,name],i)=>{
    if (gameProfiles.has(project) || project === 'missions') return;
    const {href,text,inline,ipa} = row.projectSources[i];
    add({project,word:name,href,text,inline,ipa});
  });
  for (const [name,ipa,senses,listings] of row.gameCatalogue) {
    const key = spelling(name);
    const metadata = index.definition(key)[4];
    const games = listings.map(([project,frequency])=>({
      project,frequency,records:metadata[project][1],href:gamePage(project)+'#entry='+encodeURIComponent(name)
    }));
    add({project:'games',word:name,ipa,senses,games});
  }
  const byProject = (a,b)=>(order.get(a.project) ?? Infinity)-(order.get(b.project) ?? Infinity);
  const sentences = new Map();
  row.references.forEach((ref,i)=>{
    const quote = referenceQuote(ref);
    if (!quote.en) return;
    const en = sentenceText(quote.en);
    if (!sentences.has(en)) sentences.set(en,[]);
    if (examples) sentences.get(en).push({
      owners:Array.isArray(ref[0]) ? ref[0] : [quote.label],
      translation:effectiveTranslation(quote),sources:row.referenceSources[i].sources
    });
  });
  return {family:index.family(word),exact:exact.sort(byProject),related:related.sort(byProject),sentenceCount:sentences.size,
    ...(examples ? {sentences:Object.fromEntries(sentences)} : {}),
    ...(row.originals ? {originals:row.originals} : {})};
}

export function queryWords(root,values,{examples=false,originals=false,family=false}={}) {
  const words = [...new Set(values.map(spelling).filter(Boolean))];
  if (!words.length) throw Error('请提供词形，可一次查询多词，短语用引号包裹');
  const order = new Map(JSON.parse(fs.readFileSync(path.join(root,'shared/lookup-project-order.json'),'utf8'))
    .map((project,i)=>[project,i]));
  return withReviewIndex(root,index=>{
    if (family) {
      const expanded = new Set(words);
      for (const word of words) for (const form of index.family(word).forms) expanded.add(form);
      words.splice(0,words.length,...expanded);
    }
    const report = reviewReport(root,index,words);
    if (originals) withOriginalReader(root,read=>{
      for (const word of words) read(word,report[word],index.definition);
    });
    return Object.fromEntries(words.map(word=>[word,summarize(word,report[word],index,order,examples)]));
  });
}

if (import.meta.main) {
  const {positionals,values} = parseArgs({allowPositionals:true,options:{
    'words-only':{type:'boolean'},family:{type:'boolean'},examples:{type:'boolean'},originals:{type:'boolean'},source:{type:'string',multiple:true}
  }});
  const root = fileURLToPath(new URL('../',import.meta.url));
  if (values.source) positionals.push(...wordsForSources(root,values.source));
  if (values['words-only'] && (!values.source || values.examples || values.originals || values.family))
    throw Error('--words-only 只适用于原文反查');
  const result = values['words-only'] ? [...new Set(positionals.map(spelling))] : queryWords(root,positionals,values);
  console.log(JSON.stringify(result,null,2));
}
