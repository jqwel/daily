// 用 goal-claim 的 publish 锁运行。屏蔽保留本地库，删除仅清理运行库和派生索引。
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {execFileSync} from 'node:child_process';
import {DatabaseSync} from 'node:sqlite';
import {registeredGames,activeGames,gameAvailability} from './game-projects.mjs';
import {originalDatabase,removeProject,withOriginalSnapshot} from './original-store.mjs';
import {writeGeneratedText} from './write-generated-text.mjs';
import {libraryData} from './library-data.mjs';
import {parseAssignment} from './word-review-sources.mjs';

const root = fileURLToPath(new URL('../',import.meta.url));

export function transition(profiles,states,id,action,confirmation) {
  if (!profiles.has(id)) throw Error('未知作品 '+id);
  const next = {...states};
  if (action === 'hide') {
    if (states[id] === 'removed') throw Error('已删除的作品请先恢复');
    next[id] = 'hidden';
  } else if (action === 'restore') delete next[id];
  else if (action === 'remove') {
    if (confirmation !== id) throw Error('清退前先用 plan 查看影响，再用 --confirm 作品ID 明确目标');
    next[id] = 'removed';
  } else throw Error('操作必须是 plan、hide、restore 或 remove');
  activeGames(profiles,next);
  return next;
}

export function navigation(html,href,hide) {
  const marker = '<!-- daily-off ';
  return html.replace(/(?:<!-- daily-off )?<a\b[^>]*\bhref="([^"]+)"[^>]*>[\s\S]*?<\/a>(?: -->)?/gu,(row,target)=>{
    if (target!==href) return row;
    const link = row.startsWith(marker) ? row.slice(marker.length,-4) : row;
    return hide ? marker+link+' -->' : link;
  });
}

function plan(id) {
  const {page,source,authored} = registeredGames.get(id);
  const result = {id,state:gameAvailability[id] ?? 'active',page,retained:[...new Set([source,authored].filter(Boolean))]};
  if (!fs.existsSync(originalDatabase(root))) return {...result,store:null};
  return withOriginalSnapshot(root,db=>({...result,
    ...db.prepare(`SELECT count(*) AS entries, coalesce(sum(source_count),0) AS links,
      count(*) FILTER(WHERE EXISTS(SELECT 1 FROM members m2 WHERE m2.term=m.term AND m2.project!=m.project)) AS shared
      FROM members m WHERE project=?`).get(id),
    ...db.prepare('SELECT count(*) AS records FROM records WHERE project=?').get(id)}));
}

function checkPublication(id,hide) {
  const rows = parseAssignment(libraryData(root).games).value;
  const present = rows.some(row=>row[3].some(([owner])=>owner===id));
  if (present===hide) throw Error('发布词典与清退状态不一致 '+id);
  if (hide && fs.existsSync(path.join(root,'shared/game-titles/pools',id+'.js'))) throw Error('仍有单作词池 '+id);
  return rows;
}

function rebuild(id,states) {
  const {page} = registeredGames.get(id);
  const hide = Boolean(states[id]);
  const edit = (name,fn)=>{
    const file = path.join(root,name);
    const before = fs.readFileSync(file,'utf8');
    const after = fn(before);
    if (before!==after) writeGeneratedText(file,after);
  };
  edit('index.html',text=>navigation(text,'./'+page,hide));
  edit('games/index.html',text=>navigation(text,page.slice(6),hide));
  const redirect = '<meta name="daily-off" http-equiv="refresh" content="0;url=../index.html">';
  edit(page,text=>{
    const source = text.replace(redirect,'');
    if (!source.includes('<head>')) throw Error('无法定位作品页 '+page);
    return hide ? source.replace('<head>','<head>'+redirect) : source;
  });
  const run = (...args)=>execFileSync(process.execPath,args,{cwd:root,stdio:'inherit'});
  run('shared/build-word-index.mjs','--full');
  const catalogue = checkPublication(id,hide);
  if (!hide) run('shared/sync-originals.mjs',id);
  return catalogue;
}

function run([action,id,flag,confirmation,...extra]) {
  if (!registeredGames.has(id) || extra.length || (flag && (action!=='remove' || flag!=='--confirm')))
    throw Error('用法：game-lifecycle.mjs plan|hide|restore|remove 作品ID [--confirm 作品ID]');
  console.log(JSON.stringify(plan(id)));
  if (action==='plan') return;
  const next = transition(registeredGames,gameAvailability,id,action,confirmation);
  const file = path.join(root,'shared/game-availability.json');
  const save = states=>writeGeneratedText(file,JSON.stringify(states,null,2)+'\n');
  const alreadyHidden = action==='remove' && Boolean(gameAvailability[id]);
  let catalogue = alreadyHidden && checkPublication(id,true);
  save(next);
  try {
    if (!alreadyHidden) catalogue = rebuild(id,next);
    if (action!=='restore' && fs.existsSync(originalDatabase(root))) {
      const db = new DatabaseSync(originalDatabase(root));
      try { console.log(JSON.stringify(removeProject(db,id,catalogue,action==='remove'))); }
      finally { db.close(); }
    }
  } catch (error) {
    save(gameAvailability);
    try { if (!alreadyHidden) rebuild(id,gameAvailability); }
    catch (rollback) { throw new AggregateError([error,rollback],'清退失败，原配置已恢复，需重新构建'); }
    throw error;
  }
}

if (import.meta.main) run(process.argv.slice(2));
