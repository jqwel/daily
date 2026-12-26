import fs from 'node:fs';
import {backup,DatabaseSync} from 'node:sqlite';
import {randomUUID} from 'node:crypto';
import {audit} from './audit-originals.mjs';
import {originalDirectory, originalDatabase, splitLocator, wordsForSources, withOriginalSnapshot} from './original-store.mjs';
import {writeGeneratedText} from './write-generated-text.mjs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spelling} from './words.js';
import {gameProfiles,gameAvailability} from './game-projects.mjs';
import {parseAssignment} from './word-review-sources.mjs';
import {reviewSnapshot,withReviewIndex} from './review-index.mjs';
import {streamOriginals} from './stream-originals.mjs';
import {native} from './native.mjs';
import {withOriginalReader} from './review-originals.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
const all = process.argv.length === 3 && process.argv[2] === '--all';
const locators = process.argv[2] === '--source' ? process.argv.slice(3) : null;
const projects = new Set(all ? gameProfiles.keys() : locators ? locators.map(id=>splitLocator(id)[0]) : process.argv.slice(2));
if (!projects.size || [...projects].some(id => !gameProfiles.has(id)))
  throw Error('请指定 project.json 中的作品 ID，可一次传入多款游戏');
const {games,version} = reviewSnapshot(root);
const catalogue = parseAssignment(games).value;
const dir = originalDirectory(root);
const database = all ? 'originals-'+randomUUID()+'.sqlite3' : null;
const file = all ? path.join(dir,database) : undefined;

// 只处理本轮明确持有的快照。遇到未关闭的读者或 WAL，保留文件，避免干扰仍在执行的查询。
function discardSnapshot(target) {
  if (!target || path.dirname(target)!==dir || !/^originals-[0-9a-f-]{36}\.sqlite3$/.test(path.basename(target))) return;
  try {
    if (target===originalDatabase(root) || !fs.lstatSync(target,{throwIfNoEntry:false})?.isFile()) return;
    if (['-shm','-wal','-journal'].some(suffix=>fs.existsSync(target+suffix))) return;
    fs.unlinkSync(target);
  } catch (error) {
    console.warn('已保留未使用的快照',target,error.message);
  }
}

// 按作品提交，续做只替换当前作品。记录级更新限定于不改变英文和成员关系的校译。

async function sync(project) {
  const start = performance.now();
  const selected = locators?.filter(value=>splitLocator(value)[0]===project);
  const affected = selected && new Set(wordsForSources(root,selected));
  if (native) {
    console.log(JSON.stringify(await streamOriginals(root,project,catalogue,version,file,affected)));
    return;
  }
  const before = selected && withOriginalSnapshot(root,db=>{
    const get = db.prepare('SELECT word,en FROM links WHERE project=? AND id=?');
    return new Map(selected.map(locator=>{
      const [,id]=splitLocator(locator);
      const rows=get.all(project,id);
      if (!rows.length || rows.some(row=>row.en!==rows[0].en)) throw Error('原文存在多份版本，请全作同步 '+project);
      return [id,{en:rows[0].en,words:new Set(rows.map(row=>row.word))}];
    }));
  });
  const stats = withOriginalReader(root, read => withReviewIndex(root, index => {
    let words = 0, links = 0;
    for (const game of catalogue) {
      if (!game[3].some(([owner])=>owner === project)) continue;
      const key = spelling(game[0]);
      if (affected && !affected.delete(key)) continue;
      const row = {gameCatalogue:[game]};
      read(key,row,index.definition,project);
      if (before) for (const record of row.originals) {
        const previous = before.get(record.id);
        if (!previous) continue;
        if (!previous.words.delete(key) || previous.en!==record.en)
          throw Error('英文已变化，需全作重建关联 '+project+'/'+record.id);
      }
      words++;
      links += row.originals.length;
    }
    if (affected?.size || (before && [...before.values()].some(item=>item.words.size))) throw Error('关联已移除，请全作同步 '+project);
    if (!words) throw Error('没有可转换的词条 '+project);
    if (reviewSnapshot(root).version !== version) throw Error('词库版本已变化');
    return {project, words, links, seconds:Math.round((performance.now()-start)/1000)};
  }),{replaceProject:affected ? undefined : project,file,version});
  console.log(JSON.stringify(stats));
}

function publish() {
  // 读者直到所有作品在同一版本完成独立回查才能看到新库。
  const report = audit(root,[...projects],undefined,file);
  if (report.version !== version || report.results.some(r=>!r.complete)) throw Error(JSON.stringify(report));
  withOriginalSnapshot(root,db=>{
    if (db.prepare('PRAGMA quick_check').get().quick_check !== 'ok' || db.prepare('PRAGMA foreign_key_check').get())
      throw Error('同构库完整性检查未通过');
  },file);
  writeGeneratedText(path.join(dir,'originals-current.json'),JSON.stringify({database,version})+'\n');
  console.log(JSON.stringify(report));
}

const previous = all && originalDatabase(root);
try {
  if (all && Object.values(gameAvailability).includes('hidden') && fs.existsSync(previous)) {
    const db = new DatabaseSync(previous,{readOnly:true});
    try { await backup(db,file); } finally { db.close(); }
  }
  for (const project of projects) await sync(project);
  if (all) {
    publish();
    discardSnapshot(previous);
  }
} finally {
  if (all) discardSnapshot(file);
}
