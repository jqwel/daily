import {locationPages,shardStore} from './shard-store.mjs';
import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import {createHash} from 'node:crypto';
import {gameProfiles} from './game-projects.mjs';
import {withOriginalStore} from './original-store.mjs';
import {spelling} from './words.js';
import {parseAssignment} from './word-review-sources.mjs';

const snapshots = new Map([
  ['search_index.json', 'de-en.json'], ['actors.json', 'de-actors.json'],
  ['articy_map.json', 'de-map.json'], ['zh.json', 'de-cn.json'],
  ['actors_zh.json', 'de-names.json'], ['subtitles.DIVQuO_-.json', 'cp-subtitles.json'],
  ['All Strings.txt', 'sims-strings.txt']
]);

// 旧版独立对照工具的快照适配器。浏览器只加载站内分片。
const snapshotAdapter = String.raw`function cyberpunkSubtitle(raw = "") {
    if (raw.startsWith("<kiroshi ")) {
        const parts = raw.match(/^<kiroshi l="[^"]*" o=".*?" t="(.*?)" b="(.*?)" a="(.*?)"\s*\/>$/s);
        if (!parts) throw new Error("无法识别此条义眼翻译字幕");
        return parts[2] + parts[1] + parts[3];
    }
    if (raw.startsWith("<mothertongue ")) {
        const parts = raw.match(/^<mothertongue l="[^"]*" m="(.*?)" b="(.*?)" a="(.*?)"\s*\/>$/s);
        if (!parts) throw new Error("无法识别此条多语字幕");
        const text = parts[2].replace(/<Rich\b[^>]*>.*?<\/>/gs, "…") + (parts[1] ? "…" : "") +
            parts[3].replace(/<Rich\b[^>]*>.*?<\/>/gs, "…");
        return /[A-Za-z]/.test(text) ? text : "";
    }
    return raw;
}
const {once}=gameSources;
const reviewed=new Map(Object.entries(gameReviewedLines));
function resource(name,format,integrity) {
    return once(name,async()=>readSnapshot(name,format,integrity));
}
    async function lines(ids) {
        const ordinary = ids.filter(id => !id.startsWith("planner:"));
        if (ordinary.length !== ids.length) {
            await gameSources.script("supplement.js");
            const others = new Map((ordinary.length ? await lines(ordinary) : []).map(r => [r[0],r]));
            return ids.map(id => others.get(id) || gameSupplement[id]);
        }
        if (gameBook.id === "cyberpunk-2077") {
            const source = await resource("subtitles.DIVQuO_-.json", "json","sha256-WWWNkI/WZTAlfa6xxgCSqrj9WWZDmxDayNHlmKm3jwI=");
            return ids.map(id => {
                const [key, variant] = id.split(":");
                return [id, cyberpunkSubtitle(source[key]?.[variant]?.text?.trim()), "", source[key]?._path || "", false];
            });
        }
        if (gameBook.id === "the-sims") {
            const source = await once("strings", async () => {
                const text = await resource("All Strings.txt", "text","sha256-G/5SaaUk9J1wksvu3DnqzdlPQFdS09nnGjERihwwvBA=");
                return new Map(Array.from(text.matchAll(/^(0x[0-9A-F]{8})\t([\s\S]*?)(?=^0x[0-9A-F]{8}\t|(?![\s\S]))/gm),
                    match => [match[1], match[2].trim()]));
            });
            return ids.map(id => [id, source.get(id)?.replace(/\\[nrt]/g," ").replace(/<[^>]*>/g,""), "", "The Sims 4 · 1.128.90", false]);
        }
        const base = "data/";
        await gameSources.script("mirror.js");
        const read = name => resource(base + name, "json", mirrorIntegrity[name]);
        const [texts, actors, articy, translations, names] = await Promise.all([
            once("dialogue", async () => new Map((await read("search_index.json")).map(
                ([conv,line,actor,text]) => [conv + "/" + line, [actor,text]]))),
            read("actors.json"), read("articy_map.json"), read("translations/zh.json"), read("translations/actors_zh.json")
        ]);
        return ids.map(id => {
            if (Object.hasOwn(mirrorCorrections,id)) return mirrorCorrections[id];
            if (id.startsWith("actor/")) {
                const actor = id.slice(6);
                return [id,actors[actor]?.name,names[actor],"说话人及技能",true];
            }
            const [actor, text] = texts.get(id) || [];
            const translation = translations[articy[id.replace("/",":")]];
            const speaker = mirrorCorrections["actor/" + actor]?.[2] || names[actor] || actors[actor]?.name || "";
            return [id,text,translation,"对白 · " + speaker,!!translation];
        });
    }
    async function withReviewedTranslations(ids) {
        const missing = ids.filter(id => !reviewed.has(id));
        if (missing.length === ids.length) return lines(ids);
        const other = new Map((missing.length ? await lines(missing) : []).map(row => [row[0],row]));
        return ids.map(id => reviewed.get(id) || other.get(id));
    }
`;

function reader(root, project, observe) {
  const gta = project === 'gta';
  const dir = path.join(root, 'games', gta ? 'gta-vi/lexicon' : project);
  const store=shardStore(root);
  const read = file => {
    const source=path.join(dir,file);
    if (observe && !store.reusable(source)) observe(source);
    return store.text(source);
  };
  const base = 'http://localhost/';
  const loaded = new Map();
  const context = vm.createContext({URL, atob, AbortSignal, location: new URL(base),
    document: {baseURI: base, currentScript: {src: base}},
    readSnapshot(name, format, integrity) {
      const file = snapshots.get(name.split('/').at(-1));
      if (!file || !integrity) throw Error('缺少本地语料版本 ' + name);
      // 早期本地快照存放在 test-results，新快照统一放入项目输入目录。
      const local = path.join(root,'.local-game-inputs/review-snapshots',file);
      const target=fs.existsSync(local) ? local : path.join(root,'test-results',file);
      observe?.(target);
      const bytes=fs.readFileSync(target);
      if ('sha256-' + createHash('sha256').update(bytes).digest('base64') !== integrity)
        throw Error('语料校验失败 ' + file);
      return format === "text" ? bytes.toString() : JSON.parse(bytes);
    },
    loadShard(url) {
      const file = url.pathname.slice(1);
      if (!loaded.has(file)) {
        const raw = read(file);
        if (raw.startsWith('document.currentScript.records')) loaded.set(file, parseAssignment(raw).value);
        else {
          vm.runInContext(raw, context);
          loaded.set(file, null);
        }
      }
      return loaded.get(file);
    }
  }, {microtaskMode:'afterEvaluate'});
  vm.runInContext('const dailyWords = {localOrigin:()=>true,async loadShard(url) { return loadShard(url); }}', context);
  if (gta) vm.runInContext(read('game-examples.js'), context);
  else for (const file of ['book.js','translation-notes.js','reviewed-lines.js','../fieldbook/evidence.js'])
    vm.runInContext(read(file), context);
  if (!gta) vm.runInContext(snapshotAdapter,context);
  // 同步执行本地分片读取，不接收动态脚本或外部 URL。
  const code = gta ? `
    const sets = await gameExamples.occurrences([key, null, counts]);
    const rows = [];
    for (const [channel, offsets] of sets.entries()) {
      for (const offset of offsets) {
        const {id,en,zh,supplement} = await gameExamples.evidence(offset,channel);
        rows.push({id,en,zh,place:channels[channel],label:'游戏简中',note:supplement ? ['本站中文说明',supplement] : null});
      }
    }
    return rows;` : `
    const ids = await gameSources.ids(key);
    const lines = await withReviewedTranslations(ids);
    return lines.map((line,i)=>{
      const [id,en,,place] = line;
      if (id !== ids[i]) throw Error('原文定位不一致 ' + id);
      const note = gameSources.translationNote(gameTranslationNotes,line);
      const result = gameSources.translation(line,note);
      return {id,en,place,zh:result.zh,label:result.label,note:result.note};
    });`;
  const script = new vm.Script('(async()=>{'+code+'})().then(rows=>output=rows,e=>failure=e)');
  return (key, counts) => {
    Object.assign(context,{key,counts,channels:gameProfiles.get(project).channels,output:null,failure:null});
    script.runInContext(context);
    if (context.failure) throw context.failure;
    if (!context.output) throw Error('原文读取未完成');
    return context.output;
  };
}

// 独立位置表和本地双语卡片必须按同一顺序导出。
function inkReader(root, project, observe) {
  const dir = path.join(root, 'games', project);
  const read = file => {
    const target=path.join(dir,file+'.js');
    observe?.(target);
    return parseAssignment(fs.readFileSync(target,'utf8')).value;
  };
  observe?.(path.join(dir,'translation-notes.json'));
  const index = read('local-source/index');
  const locationPage = locationPages(dir,observe);
  const notes = JSON.parse(fs.readFileSync(path.join(dir,'translation-notes.json'),'utf8'));
  const pages = new Map();
  return (key, counts, [,, [, start, size]]) => {
    const [offset, count, hash] = index[spelling(key)];
    if (offset !== start) throw Error('原文起点不一致');
    const shard = id => {
      if (!/^(?:[0-9a-f]{24}|\d+)$/.test(id)) throw Error('无效分片编号');
      return read('local-source/'+id);
    };
    const pack = shard(hash || offset);
    const rows = Array.isArray(pack) ? pack : pack.shards.flatMap(shard);
    if (rows.length !== count) throw Error('原文分片不完整');
    return rows.map(([,en,zh,place,note],i)=>{
      const page = Math.floor((start+i)/size);
      if (!pages.has(page)) {
        // 原文位置按顺序读取，保留相邻页即可处理跨页词条。
        if (pages.size>=4) pages.delete(pages.keys().next().value);
        pages.set(page,locationPage(page));
      }
      const [id, scene] = pages.get(page)[(start+i)%size];
      if (scene.split(' · ')[0] !== place || (notes[id] ?? null) !== (note ?? null)) throw Error('定位或译注不一致 '+id);
      return {id,en,zh,place:scene,label:'游戏简中',note:note ? ['本站校译',note] : null};
    });
  };
}

function adapter(root, project, observe) {
  const profile = gameProfiles.get(project);
  if (profile?.localSource === 'ink') return inkReader(root,project,observe);
  if (profile?.fieldbookNotes || project === 'gta') return reader(root,project,observe);
  // 语言表内嵌双语原句时，沿用构建产出的稳定 ID 与例句位置。
  return (key, refs, meta, examples) => refs.map(([id,place,,position])=>{
    const [owners, sample] = examples[position] ?? [];
    if (!owners?.includes(project) || !sample) throw Error('原文未定位 '+id);
    const [label,en,zh,,,note,scene] = sample;
    return {id,place,en,zh,label:scene?.[1] ?? label,note};
  });
}

// 适配器只负责展开语料。队列、发布和验收从同构表回读，禁止复用上批的旧记录。
export function originalReader(root, save, verified) {
  const readers = new Map();
  return (word,row,definition,scope) => {
    const game = row.gameCatalogue.find(([name])=>spelling(name) === word);
    if (!game) return;
    const [,examples,,sources,metadata] = definition(word);
    const originals = [];
    const counts = {};
    for (const [project,frequency,,,,alias] of game[3]) {
      if (scope && project !== scope) continue;
      const meta = metadata[project];
      if (!meta) throw Error(word+' / '+project+' 缺少出处元数据');
      if (meta[1] === 0 && frequency === 0) continue;
      try {
        const member={word,project,ipa:game[1],senses:game[2],frequency,count:meta[1]};
        const resolve=()=>{
          if (!readers.has(project)) readers.set(project,adapter(root,project,verified?.observe));
          const rows=readers.get(project)(alias ?? game[0],sources[project],meta,examples);
          if (!rows.length || rows.length!==member.count) throw Error("缺少原文或原文数量不一致");
          return rows;
        };
        const records=verified ? verified.read(member,save,resolve,[alias??game[0],sources[project],meta,examples]) : save(member,resolve());
        counts[project] = {total:member.count, distinct:records.length};
        for (const record of records) originals.push(record);
      } catch (error) {
        throw Error(word+' / '+project+' / '+error.message,{cause:error});
      }
    }
    row.originals = originals;
    row.originalCounts = counts;
  };
}

export function withOriginalReader(root, work, options) {
  return withOriginalStore(root, save => work(originalReader(root,save,options?.verified)),options);
}
