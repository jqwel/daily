import assert from 'node:assert/strict';
import {test} from 'node:test';
import {DatabaseSync} from 'node:sqlite';
import {normalizeOriginal, originalWriter} from './original-store.mjs';
import {completedWords, publishedWords} from './review-status.mjs';
import {publicationIssues} from './verify-review-status.mjs';
import {reviewTasks} from './review-tasks.mjs';

test('发布名单只剩三词时，验收准确列出漏掉的九词',()=>{
  const words = ['citizens','reflect on','swindle','breaking in','immaculately','muscle in',
    'criticizes','hamstring','rafted','optioned','crusted','even-keeled'];
  const passed = new Set(words);
  const partial = publishedWords('const reviewedWords = new Set(["hamstring","rafted","crusted"]);');
  const missing = publicationIssues(words,passed,partial);
  assert.equal(missing.length,9);
  assert.deepEqual(missing.map(item=>item.word),words.filter(word=>!partial.has(word)));
  assert.deepEqual(publicationIssues(words,passed,passed),[]);
  assert.equal(publicationIssues(words,new Set(),passed).length,12);
});

const lamp = {id:'42',en:'A lamp.',zh:'一盏灯。'};

test('同一原文跨词复用，不合并不同作品或不同记录，重排不改变版本', t=>{
  const db = new DatabaseSync(':memory:');
  t.after(()=>db.close());
  const write = originalWriter(db);
  const meta = {project:'a',word:'lamp',ipa:'læmp',senses:[],frequency:7,count:2};
  const rows = [lamp,{...lamp,id:'43'}];
  const first = write(meta,rows);
  assert.deepEqual(write.previous(meta),first);
  for (const change of [{count:1},{frequency:8},{ipa:"e"},{project:"b"},{senses:[["a","新义"]]}])
    assert.equal(write.previous({...meta,...change}),null);
  assert.deepEqual(write({...meta,frequency:9},rows.toReversed()),first.toReversed());
  assert.equal(write({...meta,word:'light'},[lamp,lamp]).length,1);
  write({...meta,project:'b'},rows);
  assert.equal(db.prepare('SELECT count(*) n FROM originals').get().n,4);
  assert.equal(db.prepare('SELECT count(*) n FROM links').get().n,5);
  assert.equal(db.prepare('SELECT count(*) n FROM terms').get().n,2);
  assert.deepEqual(db.prepare("SELECT frequency FROM entries WHERE word='lamp' ORDER BY project").all()
    .map(item=>item.frequency),[9,7]);
  assert.deepEqual(db.prepare("SELECT word FROM links WHERE project='a' AND id='42' ORDER BY word").all()
    .map(item=>item.word),['lamp','light']);
  const changes = db.prepare('SELECT total_changes() AS n');
  const before = changes.get().n;
  write({...meta,project:'b'},rows);
  assert.equal(changes.get().n,before);
  for (const where of ["word='lamp'","project='a' AND id='42'"]) {
    const plan = db.prepare('EXPLAIN QUERY PLAN SELECT * FROM links WHERE '+where).all();
    assert.ok(plan.every(step=>!step.detail.startsWith('SCAN ')), JSON.stringify(plan));
    assert.match(plan[0].detail, where.startsWith('word') ? /word=\?/ : /by_locator .*project=\? AND id=\?/);
  }
  assert.throws(()=>write(meta,[lamp]),/数量/);
  assert.throws(()=>write(meta,[lamp,{...lamp,zh:'冲突'}]),/冲突/);
  assert.throws(()=>write(meta,[lamp,{...lamp,id:''}]),/结构/);
});

function fixture() {
  // 词频 7，实际三条记录，例句只带一条定位。相同 ID 在不同作品中独立审核。
  const row = {
    projects: [['gta','lamp'],['book','lamp']],
    gameCatalogue: [['lamp','læmp',[[['gta','book'],'灯']],[['gta',5,null,'',1],['book',2,null,'',1]]]],
    references: [[['gta'],['游戏原文','A lamp.','一盏灯。']]],
    referenceSources: [{word:'lamp',sources:[{project:'gta',recordId:'42'}]}],
    originals: [normalizeOriginal('gta',lamp),normalizeOriginal('gta',{...lamp,id:'43'}),normalizeOriginal('book',lamp)],
    originalCounts: {gta:{total:2,distinct:2},book:{total:1,distinct:1}}
  };
  const report = {lamp:row};
  const definition = ()=>[null,null,null,{gta:[2,0,0]}, {gta:[0,2],book:[0,1,['locations',10,256]]}];
  const {tasks} = reviewTasks(report);
  const incremental = Object.fromEntries([...tasks.keys()].map(id=>[id,{answer:{action:'retain'}}]));
  const issues = [];
  return {row, issues, incremental, tasks, check:()=>completedWords(report,{incremental,grouped:{}},definition,issues)};
}

test('多渠道、独立位置表全部通过才置灰，改文、改译、改义、缺记录或读失败恢复反馈',()=>{
  for (const change of [
    row=>row.originals.pop(), row=>row.originals.push(normalizeOriginal('book',{...lamp,id:'44'})),
    row=>row.originals[0].en='Old lamp.', row=>row.originals[0].zh='一盏台灯。',
    row=>row.originals[0].note=['本站校译','台灯'], row=>row.originals[0].id='8',
    row=>row.gameCatalogue[0][2][0][1]='台灯', row=>row.sourceError='缺少本地原文',
    row=>row.originalCounts.gta.total++, row=>row.originals[0].zh=''
  ]) {
    const {row,check,issues} = fixture();
    assert.deepEqual(check(),['lamp']);
    row.originals.reverse();
    assert.deepEqual(check(),['lamp']);
    change(row);
    assert.deepEqual(check(),[]);
    assert.equal(issues[0].word,'lamp');
  }
});

test('同一原文关联不同词时译文只核一次，改义只重核对应词，改译重核所有引用',()=>{
  const {row} = fixture();
  const other = structuredClone(row);
  other.gameCatalogue[0][0] = 'light';
  const tasks = () => reviewTasks({lamp:row, light:other}).rows.map(entry=>
    entry.evidence.find(item=>item.id.startsWith('original:')));
  const [a,b] = tasks();
  assert.equal(a.translation,b.translation);
  assert.notEqual(a.meaning,b.meaning);
  other.gameCatalogue[0][2][0][1] = '灯光';
  const [c,d] = tasks();
  assert.deepEqual(c,a);
  assert.equal(d.translation,b.translation);
  assert.notEqual(d.meaning,b.meaning);
  for (const record of [row,other]) record.originals[0] = normalizeOriginal('gta',{...lamp,zh:'一盏台灯。'});
  const [e,f] = tasks();
  assert.equal(e.translation,f.translation);
  assert.notEqual(e.translation,a.translation);
  assert.notEqual(e.meaning,c.meaning);
  assert.notEqual(f.meaning,d.meaning);
});

test('单条审批缺失可定位到作品与记录 ID，恢复同版本结论后通过',()=>{
  const {incremental,tasks,check,issues} = fixture();
  const [id] = [...tasks].find(([,task])=>task.input.evidence?.id === '43');
  const previous = incremental[id];
  delete incremental[id];
  assert.deepEqual(check(),[]);
  assert.match(issues[0].problem,/gta\/43/);
  incremental[id] = previous;
  assert.deepEqual(check(),['lamp']);
  assert.throws(()=>publishedWords(''),/缺少/);
});
