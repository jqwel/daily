import assert from 'node:assert/strict';
import {test} from 'node:test';
import {completedWords} from './review-status.mjs';
import {reviewTasks} from './review-tasks.mjs';
import {groupedQuote} from './word-review-sources.mjs';

function fixture() {
  const report = {lamp: {
    projects: [['book', 'lamp']],
    gameCatalogue: [['lamp', 'læmp', [[['book'], '灯']], [['book', 1, null, '', 1]]]],
    references: [[['book'], ['语言表原文', 'A lamp.', '一盏灯。']]],
    referenceSources: [{word: 'lamp', sources: [{project: 'book', recordId: '42'}]}]
  }};
  const {tasks, rows} = reviewTasks(report);
  const incremental = Object.fromEntries([...tasks.keys()].map(id =>
    [id, {answer: {action: 'retain', reason: '词义和译文与原句一致。'}}]));
  const tracked = {incremental, grouped: {}};
  const refs = [['42']];
  const check = () => completedWords(report, tracked, () => [null, null, null, {book: refs}, {book: [0, refs.length]}]);
  return {check, row: report.lamp, tracked, refs, evidence: rows[0].evidence.at(-1)};
}

test('全部通过才禁用反馈，新增出处、改义、改译和空证据均恢复反馈', () => {
  for (const change of [
    ({refs}) => refs.push(['43']),
    ({row}) => row.gameCatalogue[0][2][0][1] = '台灯',
    ({row}) => row.references[0][1][2] = '一盏台灯。',
    ({row}) => row.references.push([['book'], ['本站例句', 'My lamp.', '我的灯。']]),
    ({row}) => row.references.length = 0,
    ({tracked, evidence}) => tracked.incremental[evidence.translation].answer.action = 'revise',
    ({tracked, evidence}) => delete tracked.incremental[evidence.meaning]
  ]) {
    const f = fixture();
    assert.deepEqual(f.check(), ['lamp']);
    change(f);
    assert.deepEqual(f.check(), []);
  }
});

test('GTA 单条出处须与词头和原文定位一致，改译或新增出处后恢复反馈', () => {
  const {row} = fixture();
  row.projects = [['gta', 'lamp']];
  row.gameCatalogue[0][2][0][0] = ['gta'];
  row.gameCatalogue[0][3] = [['gta', 1, null, '', 1, 'lamp']];
  row.references = [[['gta'], ['游戏原文 · 游戏简中', 'A lamp.', '灯。', null,
    ['lamp', ['core/42', 20], '本站校译：一盏灯。']]]];
  const source = {project: 'gta', sourcePath: 'games/gta-vi/tools/source-translations.json', recordId: 'core/42'};
  row.referenceSources[0].sources = [source];
  const report = {lamp: row};
  const incremental = Object.fromEntries([...reviewTasks(report).tasks.keys()].map(id =>
    [id, {answer: {action: 'retain'}}]));
  const check = (n = 1) => completedWords(report, {incremental, grouped: {}},
    () => [null, null, null, {gta: [n, 0, 0]}, {gta: [0, n]}]);
  assert.deepEqual(check(), ['lamp']);
  assert.deepEqual(check(2), []);
  row.references[0][1][4][0] = 'other';
  assert.deepEqual(check(), []);
  row.references[0][1][4][0] = 'lamp';
  row.references[0][1][4][2] = '本站校译：一盏台灯。';
  assert.deepEqual(check(), []);
});

test('分组校对可补齐同版本的译文和用法，不能替代变更后的结论', () => {
  const {row, tracked, evidence, check} = fixture();
  delete tracked.incremental[evidence.translation];
  delete tracked.incremental[evidence.meaning];
  const id = groupedQuote(row.references[0], row.referenceSources[0]).id;
  const decisions = {translation: {action: 'retain'}};
  tracked.grouped[id] = {decisions};
  assert.deepEqual(check(), []);
  decisions['usage:lamp'] = {action: 'retain'};
  assert.deepEqual(check(), ['lamp']);
  row.references[0][1][1] = 'The lamp.';
  assert.deepEqual(check(), []);
});
