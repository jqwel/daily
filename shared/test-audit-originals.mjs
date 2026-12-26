import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {test} from 'node:test';
import {auditProject, auditTranslations} from './audit-originals.mjs';
import {normalizeOriginal, originalWriter, splitLocator} from './original-store.mjs';

const line = {id:'1', en:'Body of copper.', zh:'铜制外壳。'};
const meta = {project:'a',word:'body',ipa:'bɑdi',senses:[],count:1,frequency:2};
const other = {...meta,word:'copper'};

function fixture(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const write = originalWriter(db);
  write(meta,[line]);
  write({...other,project:'b'},[line]);
  return {write, check(scan,options) {
    db.exec('PRAGMA query_only=ON');
    return auditProject(db,'a',scan,options);
  }};
}

test('反查命中仍可漏词，未转换的原文另计，相同记录 ID 按作品隔离', t=>{
  const {check} = fixture(t);
  const result = check(visit=>{
    visit(meta,[line]);
    visit({...other,count:2},[line,{...line,id:'2'}]);
  },{focus:'1'});
  assert.deepEqual(result.source,{id:'1',stored:['body'],published:['body','copper']});
  assert.equal(result.absentRecords,1);
  assert.equal(result.partialRecords,1);
  assert.equal(result.missingOnKnownRecords,1);
  assert.equal(result.matched,1);
  assert.equal(result.links,3);
  assert.equal(result.complete,false);
});

test('总数相等也能发现错位关联、残留词条、过期译文和释义', t=>{
  const {write,check} = fixture(t);
  write(other,[{...line,id:'2'}]);
  const drift = check(visit=>{
    visit(meta,[{...line,id:'2'}]);
    visit(other,[line]);
  });
  assert.equal(drift.words,drift.storedWords);
  assert.equal(drift.links,2);
  assert.equal(drift.matched,0);
  assert.equal(drift.staleLinks,2);
  assert.equal(drift.missingOnKnownRecords,2);
  assert.equal(drift.complete,false);
  const changed = check(visit=>visit({...meta,senses:['外壳']},[{...line,zh:''}]),{published:new Set(['body'])});
  assert.equal(changed.changedEntries,1);
  assert.equal(changed.staleLinks,1);
  assert.equal(changed.changedLinks,1);
  assert.deepEqual(changed.disabledWithoutTranslation,['body']);
  assert.equal(changed.complete,false);
});

test('同句多词和同 ID 重复引用按各词去重，内容冲突或数量不符时中止', t=>{
  const {write,check} = fixture(t);
  const twice = {...other,count:2};
  write(twice,[line,line]);
  const result = check(visit=>{
    visit(twice,[line,line]);
    visit(meta,[line]);
  });
  assert.equal(result.records,1);
  assert.equal(result.links,2);
  assert.equal(result.matched,2);
  assert.equal(result.complete,true);
  assert.throws(()=>check(visit=>visit(twice,[line])),/数量不符/);
  assert.throws(()=>check(visit=>visit(twice,[line,{...line,zh:'变化'}])),/版本冲突/);
  assert.deepEqual(splitLocator('game#record#1'),['game','record#1']);
  for (const bad of ['game','game#','#id']) assert.throws(()=>splitLocator(bad),/记录ID/);
});

test('同一原文与例句共用定位时比对有效译文，跨作同号、截句、授权例句不混入',()=>{
  const row = {
    projects:[], gameCatalogue:[['body','bɑdi',[],[['gta',1]]]],
    originals:[normalizeOriginal('gta',line)],
    references:[], referenceSources:[]
  };
  function add(source,en = line.en) {
    row.references.push([['gta'],['游戏原文',en,line.zh,null,['body',['1'],'本站校译：铜制机身。']]]);
    row.referenceSources.push({sources:[{project:'gta',recordId:'1',...source}]});
  }
  add({project:'b'});
  add({collection:'Tatoeba'});
  add({},'Body');
  assert.equal(auditTranslations({body:row}).matchedPairs,0);
  add({});
  const result = auditTranslations({body:row});
  assert.equal(result.matchedPairs,1);
  assert.equal(result.separateTranslationKeys,0);
  assert.equal(result.conflicts[0].fromExample,'铜制机身。');
  assert.equal(result.conflicts[0].fromOriginal,'铜制外壳。');
  row.originals = [normalizeOriginal('gta',{...line,note:['本站校译','铜制机身。']})];
  const same = auditTranslations({body:row});
  assert.equal(same.separateTranslationKeys,0);
  assert.deepEqual(same.conflicts,[]);
  assert.throws(()=>auditTranslations({}),/没有可对照/);
});
