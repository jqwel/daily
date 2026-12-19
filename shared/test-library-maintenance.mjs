import {test} from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {activeGames} from './game-projects.mjs';
import {navigation,transition} from './game-lifecycle.mjs';
import {originalWriter,normalizeOriginal,removeProject} from './original-store.mjs';
import {migrateSourceIndex} from './word-review-store.mjs';
import {withReviewIndex,populate} from './review-index.mjs';
import {reviewTasks,groupedApprovals} from './review-tasks.mjs';
import {planChanges} from './apply-word-review.mjs';
import {groupedQuote} from './word-review-sources.mjs';
import {batchCoverage,unpublishedProofs} from './review-coverage.mjs';
import {effectiveTranslation} from './word-review-sources.mjs';
import {fileURLToPath} from 'node:url';

function memory(t) {
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  return db;
}

test('清退需指定存在的作品，屏蔽可逆，最后一款和目标不符时拒绝删除',()=>{
  const profiles = new Map([['alpha',{}],['beta',{}]]);
  const hidden=transition(profiles,{},'beta','hide');
  assert.deepEqual([...activeGames(profiles,hidden).keys()],['alpha']);
  assert.deepEqual(transition(profiles,hidden,'beta','restore'),{});
  assert.throws(()=>transition(profiles,hidden,'alpha','hide'));
  assert.throws(()=>transition(profiles,{},'beta','remove','alpha'));
  assert.throws(()=>transition(profiles,{},'../beta','hide'));
  assert.deepEqual(transition(profiles,hidden,'beta','remove','beta'),{beta:'removed'});
  const html='<a href="alpha">甲</a><a href="beta"><span>乙</span></a>';
  const off=navigation(html,'beta',true);
  assert.match(off,/甲<\/a><!-- daily-off/);
  assert.equal(navigation(off,'beta',true),off);
  assert.equal(navigation(off,'beta',false),html);
});

test('删除一作保留共享词、同号来源和其他作品关联，失败回滚，可重试',t=>{
  const db=memory(t);
  const write=originalWriter(db);
  const meta={project:'a',word:'copper',count:1,frequency:4,ipa:'x',senses:[]};
  const rows=[{id:'same',en:'Copper wire.',zh:'铜线。'}];
  write(meta,rows);
  write({...meta,word:'wire'},rows);
  write({...meta,project:'b'},rows);
  const active=[['copper','y',[[['b'],'铜']]]];
  assert.deepEqual(removeProject(db,'a',active,false),{project:'a',hidden:true});
  const shared=db.prepare("SELECT ipa,senses FROM entries WHERE word='copper' AND project='b'").get();
  assert.equal(shared.ipa,'y');
  assert.deepEqual(JSON.parse(shared.senses),active[0][2]);
  assert.equal(db.prepare('SELECT count(*) n FROM records').get().n,2);
  db.exec("CREATE TRIGGER stop BEFORE DELETE ON records BEGIN SELECT RAISE(ABORT,'stop'); END");
  assert.throws(()=>removeProject(db,'a'),/stop/);
  assert.equal(db.prepare('SELECT count(*) n FROM links').get().n,3);
  db.exec('DROP TRIGGER stop');
  assert.deepEqual(removeProject(db,'a'),{project:'a',terms:1,members:2,records:1});
  assert.deepEqual(db.prepare('SELECT * FROM links').all().map(r=>[r.word,r.project,r.id]),[['copper','b','same']]);
  assert.equal(removeProject(db,'a').members,0);
});

test('来源索引迁移保留空报告、同词跨报告、多词同源和待核记录，遇到孤立报告回滚',t=>{
  const db=memory(t);
  db.exec(`CREATE TABLE report_sources(report_hash TEXT,locator TEXT,word TEXT);
    CREATE TABLE indexed_reports(hash TEXT PRIMARY KEY);
    CREATE TABLE judgments(id TEXT,answer TEXT);
    INSERT INTO judgments VALUES('pending',NULL);
    INSERT INTO indexed_reports VALUES('a'),('empty');
    INSERT INTO report_sources VALUES('a','1','x'),('a','1','y'),('b','1','x');`);
  assert.throws(()=>migrateSourceIndex(db),/不完整/);
  assert.equal(db.prepare('SELECT count(*) n FROM report_sources').get().n,3);
  db.exec("INSERT INTO indexed_reports VALUES('b')");
  migrateSourceIndex(db);
  migrateSourceIndex(db);
  assert.equal(db.prepare('SELECT count(*) n FROM indexed_reports').get().n,3);
  assert.equal(db.prepare('SELECT count(*) n FROM report_sources').get().n,3);
  assert.equal(db.prepare('SELECT count(*) n FROM source_locators').get().n,1);
  assert.equal(db.prepare('SELECT count(*) n FROM judgments WHERE answer IS NULL').get().n,1);
});

test('从签收的原文反查漏灰，跳过已清退的游戏专词、旧例句和待核项',()=>{
  const proof=word=>({word,answer:{action:'retain',original:{project:'gta',id:'42'}}});
  const tracked={incremental:{a:proof('Citizens'),b:proof('citizens'),c:proof('swindle'),
    d:proof('removed'),e:{word:'entry',answer:{action:'retain'}},f:{word:'open',answer:{action:'revise',original:{}}}}};
  const active=new Set(['citizens','swindle','entry','open']);
  assert.deepEqual(unpublishedProofs(tracked,active,new Set(['swindle'])),['citizens']);
});

test('变更或删除一个分片只影响对应分片，未变的详情和例句保留',t=>{
  const db=memory(t);
  const lookup='const lookup = {};',games='const games = [];';
  const a='shared/game-words/1.js',b='shared/game-words/2.js',c='shared/example-words/sentences-0.js';
  const source={lookup,games,shards:[[a,'1'],[b,'2'],[c,'3']],unpack:f=>f===a?{a:1}:f===b?{b:2}:[['line']]};
  populate(db,source);
  assert.deepEqual(populate(db,source),[]);
  const read=[];
  const changed=populate(db,{...source,shards:[[a,'4'],[c,'3']],unpack:f=>{read.push(f);return {a:4};}});
  assert.deepEqual(changed,[a,b]);
  assert.deepEqual(read,[a]);
  assert.deepEqual(db.prepare('SELECT payload FROM definitions').all().map(row=>row.payload),['4']);
  assert.equal(db.prepare('SELECT count(*) n FROM sentences').get().n,1);
});

test('跨作品词形关系双向可查，保留短语和复合词的组成部分',()=>{
  withReviewIndex(fileURLToPath(new URL('../',import.meta.url)),index=>{
    assert.ok(index.family('citizens').forms.includes('citizen'));
    assert.ok(index.family('citizen').forms.includes('citizens'));
    assert.ok(index.family('breaking in').forms.includes('break in'));
    assert.deepEqual(index.family('even-keeled').parts,['even','keeled']);
  });
});

test('原文与完整例句共享校译任务，旧任务不重复派发，原文变更使对应凭证失效',()=>{
  const raw={id:'42',en:'The lamp.',zh:'灯。',note:['本站中文说明','本站校译：这盏灯。']};
  const record=normalizeOriginal('gta',raw);
  assert.equal(effectiveTranslation(record),'这盏灯。');
  const report={lamp:{projects:[],gameCatalogue:[['lamp','x',[],[['gta',1]]]],
    originals:[record],references:[[['gta'],['游戏原文',raw.en,raw.zh,null,['lamp',['42'],raw.note[1]]]]],
    referenceSources:[{sources:[{project:'gta',recordId:'42'}]}]}};
  const row=report.lamp;
  const key=groupedQuote(row.references[0],row.referenceSources[0]).id;
  const grouped={[key]:{decisions:{translation:{action:'retain'}}}};
  assert.equal(groupedApprovals(row,'lamp',0,grouped,record)[1],null);
  assert.equal(groupedApprovals(row,'lamp',0,grouped,{})[1].action,'retain');
  const original='original:'+JSON.stringify(['gta','42']);
  const answer={action:'revise',translation:'那盏灯。'};
  const evidence={[original]:answer};
  const plan=()=>planChanges(report,{lamp:{evidence}});
  assert.equal(plan().pending.length,1);
  evidence['example:0']=answer;
  assert.equal(plan().changes.length,1);
  assert.deepEqual(plan().pending,[]);
  evidence[original]={...answer,translation:'一盏灯。'};
  assert.throws(plan,/Conflicting/);
  const {tasks}=reviewTasks(report);
  assert.equal([...tasks.values()].filter(t=>t.kind==='translation').length,1);
  const tracked={grouped:{},incremental:Object.fromEntries([...tasks.keys()].map(id=>[id,{answer:{action:'retain'}}]))};
  assert.deepEqual(batchCoverage(report,tracked).pending,[]);
  report.lamp.originals=[normalizeOriginal('gta',{...raw,note:['本站校译','一盏灯。']})];
  assert.equal(batchCoverage(report,tracked).pending.length,1);
  assert.equal([...reviewTasks(report).tasks.values()].filter(t=>t.kind==='translation').length,2);
});
