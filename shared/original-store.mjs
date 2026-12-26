import {createHash} from 'node:crypto';
import {existsSync, mkdirSync, readFileSync} from 'node:fs';
import path from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {spelling} from './words.js';
import {inactive} from './game-projects.mjs';
import {effectiveTranslation,reviewTranslationNote} from './word-review-sources.mjs';

const schema = readFileSync(new URL('./original-schema.sql', import.meta.url),'utf8');
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');

// 只保留与语境及译文相关的内容，不把词频、数组下标或分片名当作证据版本。
export function normalizeOriginal(project, source) {
  const {id, en, zh = '', label = '', place = '', note = null} = source;
  if (!project || typeof id !== 'string' || !id.trim() || !en?.trim() ||
      ![en, zh, label, place].every(value => typeof value === 'string') ||
      (note !== null && (!Array.isArray(note) || note.length !== 2 || !note.every(v => typeof v === 'string'))))
    throw Error('原文结构无效 ' + project + '/' + id);
  const record = {project, id, en, zh, label, place, note};
  return {...record, version: digest(record)};
}

export function bilingual({en, zh, note}) {
  const annotation = reviewTranslationNote(note);
  const translated = annotation?.[0] === '本站中文说明' ? annotation[1] : effectiveTranslation({zh,note});
  return Boolean(en?.trim() && /\p{Script=Han}/u.test(translated));
}

// 词形、共用音标与义项只存一次。频次按作品保存，原文按作品、稳定 ID 与内容版本区分。
// 整数键仅用于库内连接。报告、Git 结论和跨批次定位始终使用原始 ID 与完整摘要。
export function originalWriter(db, replaceProject) {
  db.exec(schema);
  if (replaceProject) db.exec('CREATE TEMP TABLE incoming (member INTEGER PRIMARY KEY)');
  const touch = replaceProject && db.prepare('INSERT INTO incoming VALUES(?)');
  const term = db.prepare(`INSERT INTO terms(word,ipa,senses) VALUES(?,?,?)
    ON CONFLICT(word) DO UPDATE SET ipa=excluded.ipa,senses=excluded.senses
    WHERE ipa<>excluded.ipa OR senses<>excluded.senses`);
  const entry = db.prepare(`INSERT INTO members(term,project,frequency,source_count)
    SELECT term,?,?,? FROM terms WHERE word=?
    ON CONFLICT(term,project) DO UPDATE SET frequency=excluded.frequency,source_count=excluded.source_count
    WHERE frequency IS NOT excluded.frequency OR source_count<>excluded.source_count`);
  const find = db.prepare('SELECT member FROM members JOIN terms USING(term) WHERE word=? AND project=?');
  const lookup = db.prepare('SELECT record FROM records WHERE version=?');
  const save = db.prepare('INSERT INTO records(project,id,version,en,zh,label,place,note) VALUES(?,?,?,?,?,?,?,?)');
  const unlink = db.prepare('DELETE FROM occurrences WHERE member=?');
  const prune = db.prepare('DELETE FROM records WHERE record=? AND NOT EXISTS (SELECT 1 FROM occurrences WHERE record=?)');
  const link = db.prepare('INSERT INTO occurrences VALUES(?,?,?)');
  const read = db.prepare(`SELECT record,project,id,en,zh,label,place,note,lower(hex(version)) AS version
    FROM occurrences JOIN records USING(record) WHERE member=? ORDER BY position`);
  const seen = new Map();
  const decode=records=>records.map(({record,...row})=>({...row,note:JSON.parse(row.note)}));
  const write=({word, project, ipa, senses, frequency, count}, rows) => {
    if (inactive(project)) throw Error('作品已停用 '+project);
    if (replaceProject && replaceProject !== project) throw Error('作品范围不一致 '+project);
    if (!Number.isSafeInteger(count) || count < 1 || rows.length !== count)
      throw Error('原文数量不一致 '+rows.length+'/'+count);
    const unique = new Set();
    for (const source of rows) {
      const {id,version,en,zh,label,place,note} = normalizeOriginal(project,source);
      const key = JSON.stringify([project,id]);
      let item = seen.get(key);
      if (!item) {
        const bytes = Buffer.from(version,'hex');
        const record = lookup.get(bytes)?.record ??
          save.run(project,id,bytes,en,zh,label,place,JSON.stringify(note)).lastInsertRowid;
        item = {record,version};
        seen.set(key,item);
      } else if (item.version !== version) throw Error('同一批次的原文冲突 '+id);
      unique.add(item.record);
    }
    term.run(word,ipa,JSON.stringify(senses));
    entry.run(project,frequency ?? null,count,word);
    const {member} = find.get(word,project);
    if (touch) touch.run(member);
    let records = read.all(member);
    const ids = [...unique];
    if (records.length !== ids.length || records.some((row,i)=>row.record !== ids[i])) {
      unlink.run(member);
      ids.forEach((id,i)=>link.run(member,i,id));
      if (!replaceProject) for (const {record,id} of records) if (!unique.has(record)) {
        if (prune.run(record,record).changes) seen.delete(JSON.stringify([project,id]));
      }
      records = read.all(member);
    }
    if (records.length !== ids.length) throw Error('原文关联不完整');
    return decode(records);
  };
  const existing=db.prepare("SELECT member,ipa,senses,frequency,source_count FROM members JOIN terms USING(term) WHERE word=? AND project=?");
  write.previous=({project,word,ipa,senses,frequency,count})=>{
    const row=existing.get(word,project);
    if (!row || row.ipa!==ipa || row.senses!==JSON.stringify(senses) || row.frequency!==(frequency??null) ||
        row.source_count!==count || inactive(project)) return null;
    return decode(read.all(row.member));
  };
  return write;
}

export function originalDirectory(root) {
  return path.join(root,'.local-game-inputs/review-index');
}

export function originalDatabase(root) {
  const dir = originalDirectory(root);
  const manifest = path.join(dir,'originals-current.json');
  if (!existsSync(manifest)) return path.join(dir,'originals-v2.sqlite3');
  const {database} = JSON.parse(readFileSync(manifest,'utf8'));
  if (!/^originals-[0-9a-f-]{36}\.sqlite3$/.test(database) || !existsSync(path.join(dir,database)))
    throw Error('同构库清单无效或数据文件丢失');
  return path.join(dir,database);
}

export function withOriginalSnapshot(root, work, file = originalDatabase(root)) {
  const db = new DatabaseSync(file,{readOnly:true});
  try {
    db.exec('PRAGMA cache_size=-131072; BEGIN');
    return work(db);
  } finally {
    db.close();
  }
}

export function splitLocator(locator) {
  const separator = locator.indexOf('#');
  if (separator <= 0 || separator === locator.length-1) throw Error('请用 作品ID#记录ID 指定原文');
  return [locator.slice(0,separator),locator.slice(separator+1)];
}

// 只定位已转换快照中受影响的词。重审时仍回读原始语料，不把缓存当作校对结论。
export function wordsForSources(root, locators) {
  return withOriginalSnapshot(root, db => {
    const find = db.prepare('SELECT word FROM links WHERE project=? AND id=? ORDER BY word');
    const affected = new Set();
    const covered = db.prepare("SELECT 1 FROM sqlite_schema WHERE name='coverage'").get() &&
      db.prepare('SELECT 1 FROM coverage WHERE project=?');
    for (const locator of new Set(locators)) {
      const [project,id] = splitLocator(locator);
      if (inactive(project)) throw Error('作品已停用 '+project);
      if (!covered || !covered.get(project)) throw Error('反查要求完整的作品索引，请先同步 '+project);
      const matches = find.all(project,id);
      if (!matches.length) throw Error('已转换快照未命中 '+locator+'，请先核对作品覆盖范围');
      for (const {word} of matches) affected.add(word);
    }
    return [...affected];
  });
}

// 清退只移除指定作品的关联及其专属记录，保留其他作品共用词形和全部审核凭证。
export function removeProject(db, project, catalogue = [], purge = true) {
  db.exec('PRAGMA foreign_keys=ON; BEGIN IMMEDIATE');
  try {
    // 屏蔽后共享词的义项和音标也必须与在架作品重新聚合的结果一致。
    const refresh = db.prepare('UPDATE terms SET ipa=?,senses=? WHERE word=? AND (ipa<>? OR senses<>?)');
    for (const [name,ipa,senses] of catalogue) {
      const payload = JSON.stringify(senses);
      refresh.run(ipa,payload,spelling(name),ipa,payload);
    }
    if (!purge) {
      db.exec('COMMIT');
      return {project,hidden:true};
    }
    const members = db.prepare('DELETE FROM members WHERE project=?').run(project).changes;
    const records = db.prepare('DELETE FROM records WHERE project=?').run(project).changes;
    const terms = db.prepare('DELETE FROM terms WHERE NOT EXISTS (SELECT 1 FROM members WHERE members.term=terms.term)').run().changes;
    if (db.prepare("SELECT 1 FROM sqlite_schema WHERE name='coverage'").get())
      db.prepare('DELETE FROM coverage WHERE project=?').run(project);
    if (db.prepare('PRAGMA foreign_key_check').get()) throw Error('清退后发现无效引用');
    db.exec('COMMIT');
    return {project,members,records,terms};
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
  }
}

export function withOriginalStore(root, work, {batch, replaceProject, file, version} = {}) {
  const dir = originalDirectory(root);
  mkdirSync(dir,{recursive:true});
  // 待导入的批次与已发布数据隔离；同一份输入可独立续做。
  const database = batch ? path.join(dir,'staged-v2-' + digest(batch) + '.sqlite3') : file ?? originalDatabase(root);
  const db = new DatabaseSync(database);
  try {
    db.exec('PRAGMA busy_timeout=60000; PRAGMA foreign_keys=ON; PRAGMA journal_mode=WAL; PRAGMA cache_size=-131072; PRAGMA temp_store=MEMORY; BEGIN IMMEDIATE');
    db.exec('CREATE TABLE IF NOT EXISTS coverage(project TEXT PRIMARY KEY, revision TEXT NOT NULL)');
    const result = work(originalWriter(db,replaceProject));
    if (replaceProject) {
      // 只在全作转换成功后清理失效关联，不影响其他作品或增量校对。
      if (!db.prepare('SELECT 1 FROM incoming LIMIT 1').get()) throw Error('缺少待转换词条');
      if (version) db.prepare('INSERT OR REPLACE INTO coverage VALUES(?,?)').run(replaceProject,version);
      else db.prepare('DELETE FROM coverage WHERE project=?').run(replaceProject);
      db.prepare('DELETE FROM members WHERE project=? AND member NOT IN (SELECT member FROM incoming)').run(replaceProject);
      db.prepare(`DELETE FROM records WHERE project=? AND NOT EXISTS
        (SELECT 1 FROM occurrences WHERE occurrences.record=records.record)`).run(replaceProject);
      db.exec('DELETE FROM terms WHERE NOT EXISTS (SELECT 1 FROM members WHERE members.term=terms.term)');
    }
    db.exec('COMMIT');
    return result;
  } finally {
    if (db.isTransaction) db.exec('ROLLBACK');
    db.close();
  }
}
