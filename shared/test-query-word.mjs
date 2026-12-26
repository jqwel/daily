import {test} from 'node:test';
import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import {queryWords} from './query-word.mjs';

test('全站查询按规范化词形合并，跨项目保留归属，短语和原句分别去重',()=>{
  const result = queryWords(fileURLToPath(new URL('../',import.meta.url)),
    ['  COPPER ','copper','fondue','cast','reflect  on','label','rhythm'],{examples:true});
  assert.equal(Object.keys(result).length,6);
  const {exact,related,sentences,sentenceCount} = result.copper;
  assert.deepEqual(exact.slice(0,3).map(item=>item.project),['atlas','games','elements']);
  const games = exact[1].games;
  assert.ok(games.length >= 5 && new Set(games.map(item=>item.project)).size === games.length);
  assert.ok(related.some(item=>item.word === 'copper wire'));
  assert.equal(Object.keys(sentences).length,sentenceCount);
  assert.ok(Object.values(sentences).some(refs=>refs.length>1));
  assert.ok(result.fondue.related.some(item=>item.project==='atlas' && item.word==='Cheese fondue'));
  assert.ok(result.cast.exact.some(item=>item.project==='screen-stars/index.html'));
  assert.ok(result.label.related.some(item=>item.project==='people/index.html'));
  assert.ok(result.rhythm.exact.some(item=>item.project==='culture/index.html'));
  assert.ok(result['reflect on'].sentenceCount>0);
  assert.ok(Object.keys(result['reflect on'].sentences).every(en=>/reflect on/i.test(en)));
});
