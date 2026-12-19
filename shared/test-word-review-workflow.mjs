import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import {test} from 'node:test';
import {fileURLToPath} from 'node:url';
import vm from 'node:vm';
import {DatabaseSync} from 'node:sqlite';
import gameCollection from '../games/fieldbook/collection.mjs';
import {apply, plan} from './apply-word-review.mjs';
import {pickGameWords} from './random-word-review.mjs';
import {authoredExampleIndex, authoredExamplePath, gameReviewPages, gameUsageInput, reviewTaskId, sourceLocator, parseAssignment,
  parseNamedAssignment} from './word-review-sources.mjs';
import {openReviewStore, pairedSourceReason} from './word-review-store.mjs';

function fixture(t) {
  const root = fileURLToPath(new URL('../.local-game-inputs/', import.meta.url));
  fs.mkdirSync(root, {recursive:true});
  const dir = fs.mkdtempSync(path.join(root, 'test-review-workflow-'));
  t.after(() => fs.rmSync(dir, {recursive:true, force:true}));
  const write = (file, text) => {
    const location = path.join(dir, file);
    fs.mkdirSync(path.dirname(location), {recursive:true});
    fs.writeFileSync(location, text);
    return location;
  };
  return {dir, write, read: file => fs.readFileSync(path.join(dir, file), 'utf8')};
}

test('GTA scene and lexicon checks use the shared GTA entry page', () => {
  assert.deepEqual(gameReviewPages('pick up', ['gta','missions']), [
    'games/gta-vi/index.html#entry=pick%20up',
    'games/all/index.html#entry=pick%20up',
    'shared/selection-lookup.html#pick%20up',
  ]);
});

test('an editorial note targets an exact fragment and retrying is idempotent', t => {
  const f = fixture(t);
  const source = {project:'the-sims', recordId:'r1'};
  const game = 'games/the-sims/';
  const original = ['test', 'tɛst', '测试', ['This is test.', '这是测试。', 'source'], 1, '',
    [['r1','First excerpt.','第一段。','room','machine'], ['r1','Second excerpt.','第二段。','room','machine']]];
  f.write(game+'data.js', 'const gameEntries = [\n'+JSON.stringify(original)+'\n];\n');
  const noteFile = game+'translation-notes.js';
  f.write(noteFile, 'const gameTranslationNotes = {};\n');

  const report = JSON.stringify({test:{references:[
    [['the-sims'], ['游戏原文 · 本站机译','First excerpt.','第一段。']],
    [['the-sims'], ['游戏原文 · 本站机译','Second excerpt.','第二段。']],
  ], referenceSources:[{sources:[source]}, {sources:[source]}]}});
  const input = f.write('report.json', report);
  const decisions = f.write('decisions.json', JSON.stringify({
    reportHash:createHash('sha256').update(report).digest('hex'),
    decisions:{test:{evidence:{'example:1':{action:'revise',translation:'第二段的校译。'}}}},
  }));
  const planned = plan(input, decisions);
  assert.equal(planned.changes.length, 1);
  assert.notEqual(sourceLocator(source, 'First excerpt.'), planned.changes[0].locator);
  assert.equal(apply(planned, f.dir).applied, 1);
  assert.equal(apply(planned, f.dir).applied, 1);
  const notes = parseAssignment(f.read(noteFile)).value;
  assert.deepEqual(notes, {'["r1","Second excerpt."]':['本站译文','第二段的校译。']});
  const reader = fs.readFileSync(new URL('../games/fieldbook/evidence.js', import.meta.url), 'utf8');
  const findNote = vm.runInNewContext(reader + '\ngameSources.translationNote');
  assert.equal(findNote(notes, original[6][0]), undefined);
  assert.equal(findNote(notes, original[6][1])[1], '第二段的校译。');

  const stale = structuredClone(planned.changes[0]);
  stale.translation = '其他译文。';
  assert.throws(() => apply({...planned, changes:[stale]}, f.dir), /Source text changed/u);
  const secondStale = {...stale, en:'First excerpt.', locator:sourceLocator(source, 'First excerpt.')};
  const preflight = apply({...planned, changes:[stale,secondStale]}, f.dir, {check:true});
  assert.deepEqual(preflight.conflicts.map(({current}) => current), ['第二段的校译。','第一段。']);
  assert.deepEqual(parseAssignment(f.read(noteFile)).value, notes);
});

test('the shared index keeps one primary quote when a game example receives an editorial translation', () => {
  const english = 'Review the report.';
  const old = '回顾报告。';
  const corrected = '复核报告。';
  const book = fs.readFileSync(new URL('../games/fieldbook/evidence.js', import.meta.url), 'utf8');
  const reader = vm.runInNewContext(book + '\n[gameSources.translation,gameSources.translationNote,fieldbookEvidenceBucket]');
  const fixture = {
    'book.js': {id:'the-sims',title:'模拟人生 4'},
    'data.js': [['review','rɪˈvju','复核',[english,old,'source'],1,'',
      [['r1',english,old,'scene','machine']]]],
    '../fieldbook/lexicon-ui.js': () => [],
    '../fieldbook/evidence.js': reader,
    'translation-notes.js': {['["r1","Review the report."]']: ['本站译文',corrected]},
  };
  const result = gameCollection(file => fixture[file] ?? {review:[[1]]}).words[0].definition;
  assert.equal(result.examples.length,1);
  assert.deepEqual(result.examples[result.primary], ['游戏原文 · 本站译文',english,corrected]);
  assert.equal(result.evidence[0][3],result.primary);
});

test('a licensed GTA revision keeps the original sentence and credits available', t => {
  const f = fixture(t);
  const folder = 'games/gta-vi/lexicon/';
  const original = {examples:[[321,'Sentence.', 'en-author', 1, [999,'初译。','zh-author',0]]]};
  f.write(folder+'data.js', 'const gtaLexicon = '+JSON.stringify(original)+';\n');
  f.write(folder+'example-translations.js', 'const exampleTranslations = {};\n');
  const source = {collection:'Tatoeba',sourcePath:folder+'example-translations.js',recordId:321};
  const en = 'Sentence.';
  apply({version:1,changes:[{kind:'gta-licensed',locator:sourceLocator(source,en),source,en,
    previous:'初译。',translation:'校译。'}]}, f.dir);
  assert.deepEqual(parseAssignment(f.read(folder+'data.js')).value, original);
  assert.equal(parseAssignment(f.read(folder+'example-translations.js')).value[321], '校译。');
});

test('authored revisions use stable source IDs and compose with licensed edits in the same file', t => {
  const f = fixture(t);
  const date = 'date-everything';
  const cyberpunk = 'cyberpunk-2077';
  const dateFile = authoredExamplePath(date);
  const cyberpunkFile = authoredExamplePath(cyberpunk);
  const dateQuotes = [
    ['bird','bɝd','鸟','A bird sang.','鸟唱了。',1,1,0,1,null],
    ['dog','dɑɡ','狗','A dog barked.','狗在说话。',1,1,0,1,[42,'Author','CC BY 2.0']],
  ];
  const dateQuote = {word:'bird',exampleId:'authored-11',example:['A bird sang.','鸟唱了。']};
  const cyberpunkQuote = {word:'Take shard',exampleId:'authored-31',example:['Choose “Take shard”.','取零件。',null]};
  const dateRelease = 'games/date-everything/data.js';
  const cyberpunkRelease = 'games/cyberpunk-2077/data.js';
  f.write(dateRelease, 'const blockSize = 8;\nconst dateEverythingEntries = '+JSON.stringify(dateQuotes,null,2)+';\n');
  const cyberpunkEntry = ['Take shard','teɪk ʃɑrd','操作选项',cyberpunkQuote.example,1,'界面操作',[]];
  f.write(cyberpunkRelease, 'const gameEntries = [\n'+JSON.stringify(cyberpunkEntry)+'\n];\n');
  f.write(dateFile, JSON.stringify([dateQuote],null,2)+'\n');
  f.write(cyberpunkFile, JSON.stringify([cyberpunkQuote],null,2)+'\n');
  const licensedPath = 'games/fieldbook/example-translations.json';
  f.write(licensedPath, '{}\n');
  for (const project of ['disco-elysium','the-sims']) {
    f.write('games/'+project+'/data.js', 'const gameEntries = [];\n');
  }
  const change = (kind,source,en,previous,translation) => ({kind,source,locator:sourceLocator(source,en),en,previous,translation});
  const dateSource = {project:date, sourcePath:dateFile, role:'authored', recordId:'authored-11'};
  const cyberpunkSource = {project:cyberpunk,sourcePath:cyberpunkFile,role:'authored',recordId:'authored-31'};
  const updates = {version:1,changes:[
    change('authored',dateSource,'A bird sang.','鸟唱了。','有只鸟鸣叫起来。'),
    change('authored',cyberpunkSource,'Choose “Take shard”.','取零件。','选择「拿取数据分离芯片」。'),
    change('licensed',{collection:'Tatoeba',sourcePath:licensedPath,recordId:42},'A dog barked.','狗在说话。','一只狗叫了。'),
  ]};
  assert.deepEqual(apply(updates,f.dir,{check:true}),{changes:3,conflicts:[],pending:[]});
  assert.equal(apply(updates,f.dir).applied,3);
  const storedDate = parseNamedAssignment(f.read(dateRelease),'dateEverythingEntries').value;
  assert.deepEqual(storedDate.map(row=>row[4]),['有只鸟鸣叫起来。','一只狗叫了。']);
  const storedDateSource = JSON.parse(f.read(dateFile));
  assert.equal(storedDateSource[0].example[1],'有只鸟鸣叫起来。');
  assert.equal(authoredExampleIndex(storedDateSource).byQuote.get(JSON.stringify(['bird','A bird sang.'])),'authored-11');
  assert.equal(JSON.parse(f.read(cyberpunkFile))[0].example[1],'选择「拿取数据分离芯片」。');
  assert.equal(parseNamedAssignment(f.read(cyberpunkRelease),'gameEntries').value[0][3][1],'选择「拿取数据分离芯片」。');
  assert.throws(()=>authoredExampleIndex({entries:[dateQuote,dateQuote]}),/Duplicate authored example/u);
  assert.throws(()=>apply({version:1,changes:[change('authored',dateSource,'Changed.','鸟唱了。','有只鸟鸣叫起来。')]},f.dir),
    /Authored example changed/u);
});

test('Sims translation review preserves value placeholders and rejects invented ones', t => {
  const f = fixture(t);
  const source = {project:'the-sims',recordId:'r1'};
  const en = '{0.SimFirstName} thanked {M0.his}{F0.her} teammate.';
  const report = JSON.stringify({thank:{references:[
    [['the-sims'],['游戏原文 · 本站机译',en,'原文。']],
  ],referenceSources:[{sources:[source]}]}});
  const file = f.write('report.json', report);
  const decisions = translation => f.write('decisions.json', JSON.stringify({
    reportHash:createHash('sha256').update(report).digest('hex'),
    decisions:{thank:{evidence:{'example:0':{action:'revise',translation}}}},
  }));
  assert.throws(() => plan(file,decisions('向队友道谢。')), /Placeholder mismatch/u);
  assert.throws(() => plan(file,decisions('{0.SimFirstName} 向{M0.他的}队友道谢。')), /Placeholder mismatch/u);
  assert.equal(plan(file,decisions('{0.SimFirstName} 向队友道谢。')).changes.length,1);
});

test('a GTA game-source revision preserves the official quote and updates its published note', t => {
  const {dir, write, read} = fixture(t);
  const folder = 'games/gta-vi/lexicon/';
  const id = 'story/test';
  const en = 'The actual quote.';
  const source = {project:'gta',recordId:id};
  const index = folder + 'source-index/chunks/0.js';
  const raw = folder + 'local-source/chunks/0.js';
  const notes = 'games/gta-vi/tools/source-translations.json';
  write(index, 'document.currentScript.records = {"20":["story/test",30,0,40,50]};\n');
  write(raw, 'document.currentScript.records = {"20":["story/test","The actual quote.","原译。"]};\n');
  write(notes, '{}\n');
  write(folder + 'extra-examples.js', 'const extraExamples = {"quote":["story/test",20,30,40,50]};\n');
  apply({version:1,changes:[{kind:'gta-original',locator:sourceLocator(source,en),source,en,offset:20,
    previous:'原译。',translation:'校译。'}]}, dir);
  assert.equal(parseAssignment(read(raw)).value[20][2], '原译。');
  assert.equal(parseAssignment(read(index)).value[20][5], '本站校译：校译。');
  assert.equal(parseAssignment(read(folder + 'extra-examples.js')).value.quote[5], '本站校译：校译。');
  assert.equal(JSON.parse(read(notes))[id], '本站校译：校译。');
});

test('random batches spread across games, skip earlier words and deduplicate shared words', () => {
  const row = (word, owners) => [word, 'ipa', [], owners.map(owner => [owner])];
  const list = [row('seen',['gta']), row('shared',['missions','the-sims']), row('exclusive',['the-sims'])];
  const selected = pickGameWords(list,['gta','missions','the-sims'],['seen'],50,()=>0);
  assert.deepEqual(selected, [{project:'gta',word:'shared'},{project:'the-sims',word:'exclusive'}]);
  assert.throws(() => pickGameWords(list,[],[],51), /Batch size/u);
});

test('reviewing a game entry through a related word shares the same cache key', t => {
  const f = fixture(t);
  const entry = ['lantern', 'ˈlæntɚn', [[['the-sims'], '灯笼']], [['the-sims', 2, null, '', 1]]];
  const row = {status: 'pending', projects: [], references: [], gameCatalogue: [entry]};
  const report = f.write('report.json', JSON.stringify({
    lamp: {...row, spellings: ['lamp', 'lantern']},
    lantern: {...row, spellings: ['lantern']},
  }));
  const cache = path.join(f.dir, 'cache');
  const runner = fileURLToPath(new URL('./incremental-word-review.mjs', import.meta.url));
  const prepare = name => {
    const output = path.join(f.dir, name);
    const result = JSON.parse(execFileSync(process.execPath, [runner, 'prepare', report, cache, output, '50']));
    return {result, queue: JSON.parse(f.read(name))};
  };
  const first = prepare('first.json');
  const own = gameUsageInput(entry);
  assert.deepEqual(first.queue.batches.flatMap(Object.keys), [reviewTaskId('usage', own)]);
  const previous = reviewTaskId('usage', {...own, word: 'lamp', spellings: ['lamp', 'lantern']});
  const receipt = JSON.stringify({[previous]: {action: 'retain', reason: '已核对。'}});
  f.write('cache/' + createHash('sha256').update(receipt).digest('hex') + '.json', receipt);
  const second = prepare('second.json');
  assert.equal(second.result.cached, 1);
  assert.equal(second.result.pending, 0);
});

test('a revised GTA note controls translation review and has its own evidence version', t => {
  const f = fixture(t);
  const runner = fileURLToPath(new URL('./incremental-word-review.mjs', import.meta.url));
  const cache = path.join(f.dir, 'cache');
  const run = (...args) => JSON.parse(execFileSync(process.execPath, [runner, ...args]));
  const prepare = (name, chinese) => {
    const report = f.write(name + '-report.json', JSON.stringify({lamp: {
      status: 'pending', projects: [], gameCatalogue: [],
      references: [[['gta'], ['游戏原文', 'Switch on the lamp.', '', null,
        ['lamp', ['record'], '本站校译：' + chinese]]]],
      referenceSources: [{sources: [{project: 'gta', recordId: 'record'}]}],
    }}));
    const queue = path.join(f.dir, name + '-queue.json');
    run('prepare', report, cache, queue, '50');
    const packet = JSON.parse(fs.readFileSync(queue, 'utf8'));
    const [translation] = packet.batches.flatMap(Object.entries).filter(([, task]) => task.kind === 'translation');
    return {queue, translation};
  };
  const original = prepare('original', '把灯打开。');
  const [id, task] = original.translation;
  assert.deepEqual(task.input.note, ['本站校译', '把灯打开。']);
  const response = f.write('response.json', JSON.stringify({[id]: {action: 'retain', reason: '译注吻合。'}}));
  assert.equal(run('record-local', cache, original.queue, response).recorded, 1);
  const updated = prepare('updated', '把台灯打开。');
  assert.notEqual(updated.translation[0], id);
  assert.equal(updated.translation[1].status, 'changed');
});

test('legacy matching-source judgments are reopened without clearing editorial verdicts', t => {
  const {dir} = fixture(t);
  openReviewStore(dir, {reuseTracked:false}).close();
  const db = new DatabaseSync(path.join(dir,'review.sqlite3'));
  db.exec('DELETE FROM receipts');
  const add = db.prepare('INSERT INTO judgments VALUES (?, ?, ?)');
  add.run('old','pair',JSON.stringify({action:'retain',reason:pairedSourceReason}));
  add.run('kept','editorial',JSON.stringify({action:'retain',reason:'语境吻合。'}));
  db.close();
  const store = openReviewStore(dir, {reuseTracked:false});
  try {
    const result = store.answers(['old','kept']);
    assert.equal(result.has('old'),false);
    assert.equal(result.get('kept').reason,'语境吻合。');
  } finally {
    store.close();
  }
});
