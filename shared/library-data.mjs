// 离线读取由同一份静态分片还原。保留历史行序和序列化结果，让已有证据版本继续有效。
import {createHash} from "node:crypto";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {parseAssignment} from "./word-review-sources.mjs";
import {shardStore} from "./shard-store.mjs";
import {spelling,shardCounts,catalogueBucket} from "./words.js";

const base=fileURLToPath(new URL("../",import.meta.url));

export function scopeRows(text) {
    const match=text.trim().match(/^document\.currentScript\.records = (?:Object\.assign\((\[.*\]),\{randomExcluded:\[[\d,]*\]\}\)|(\[.*\]));$/su);
    if (!match) throw Error("项目词库格式不符");
    return JSON.parse(match[1] ?? match[2]);
}

export function orderedCatalogue(collections,projects,parts) {
    const games=new Map();
    for (const [bucket,rows] of parts.entries()) for (const row of rows) {
        const word=spelling(row[0]);
        if (catalogueBucket(word)!==bucket || games.has(word)) throw Error("游戏分片位置错误或词形重复 "+word);
        games.set(word,row);
    }
    return restoreOwners(collections,projects,games);
}

function restoreOwners(collections,projects,games) {
    const result=new Map();
    const owners=new Map();
    for (const [id,rows] of Object.entries(collections)) {
        if (!Object.hasOwn(projects,id)) continue;
        const seen=new Set();
        owners.set(id,seen);
        for (const [name] of rows) {
            const word=spelling(name);
            const row=games.get(word);
            if (!row?.[3].some(([owner])=>owner===id)) throw Error("游戏词形缺失或归属不符 "+id+"/"+word);
            seen.add(word);
            result.set(word,row);
        }
    }
    if (result.size!==games.size) throw Error("存在没有项目归属的游戏词形");
    for (const [word,row] of games) for (const [owner] of row[3])
        if (!owners.get(owner)?.has(word)) throw Error("项目词库缺少游戏词形 "+owner+"/"+word);
    return [...result.values()];
}

// 构建时已经持有原始行，只逐片读取并比对，归属和重排与离线汇总共用同一检查。
export function compareLibrary(root,collections,catalogue) {
    const shared=path.join(root,"shared");
    const reader=shardStore(root);
    const metadata=reader.text(path.join(shared,"word-index.js"));
    const scopes=JSON.parse(metadata.match(/^const lookupScopeFiles = (.*);$/m)[1]);
    const projects=JSON.parse(metadata.match(/^const gameWordProjects = (.*);$/m)[1]);
    if (JSON.stringify([...collections.keys()])!==JSON.stringify(Object.keys(scopes)))
        throw Error("项目顺序不一致");
    for (const [id,file] of Object.entries(scopes)) {
        if (!/^[\w-]+\.js$/.test(file)) throw Error("无效的项目索引路径 "+id);
        const rows=scopeRows(reader.text(path.join(shared,"lookup-scopes",file)));
        if (JSON.stringify(rows)!==JSON.stringify(collections.get(id))) throw Error("项目词条或顺序不一致 "+id);
    }
    const games=new Map(catalogue.map(row=>[spelling(row[0]),row]));
    const seen=new Set();
    for (let i=0;i<shardCounts.catalogue;i++) {
        for (const row of scopeRows(reader.text(path.join(shared,"game-catalogue",i+".js")))) {
            const key=spelling(row[0]);
            if (seen.has(key)||catalogueBucket(key)!==i||JSON.stringify(row)!==JSON.stringify(games.get(key)))
                throw Error("词形重复、错位或内容变化 "+key);
            seen.add(key);
        }
    }
    const restored=restoreOwners(Object.fromEntries(collections),projects,games);
    if (seen.size!==catalogue.length || restored.some((row,i)=>row!==catalogue[i])) throw Error("游戏词条或顺序不一致");
}

// 与旧版证据的字节序列兼容，但不把两张全量表再写一遍。
const rows=items=>"["+items.map(row=>JSON.stringify(row)).join(",\n")+"]";
export function lookupText(collections) {
    return "const dailyLookupCollections = {\n"+[...collections].map(([id,items])=>
        JSON.stringify(id)+":"+rows(items)).join(",\n")+"\n};\n";
}
export function catalogueText(catalogue) {
    return "const gameCatalogueRows = [\n"+catalogue.map(row=>JSON.stringify(row)).join(",\n")+"\n];\n";
}

let cached;
export function libraryData(root=base) {
    const shared=path.join(root,"shared");
    const reader=shardStore(root);
    const metadata=reader.text(path.join(shared,"word-index.js"));
    const scopes=JSON.parse(metadata.match(/^const lookupScopeFiles = (.*);$/m)[1]);
    const projects=JSON.parse(metadata.match(/^const gameWordProjects = (.*);$/m)[1]);
    const hash=createHash("sha256").update(metadata);
    const read=file=>{
        const text=reader.text(path.join(shared,file));
        hash.update("\0"+file+"\0").update(text);
        return text;
    };
    const inputs=Object.entries(scopes).map(([id,file])=>{
        if (!/^[\w-]+\.js$/.test(file)) throw Error("无效的项目索引路径 "+id);
        return [id,read("lookup-scopes/"+file)];
    });
    const shards=Array.from({length:shardCounts.catalogue},(_,i)=>read("game-catalogue/"+i+".js"));
    const version=hash.digest("hex");
    if (cached?.version===version) return cached;
    const collections=Object.fromEntries(inputs.map(([id,text])=>[id,scopeRows(text)]));
    const catalogue=orderedCatalogue(collections,projects,shards.map(scopeRows));
    cached={version,lookup:lookupText(Object.entries(collections)),games:catalogueText(catalogue)};
    return cached;
}

// Python 导入工具只接收数据，始终使用与校对和发布相同的顺序及查词范围。
if (import.meta.main) {
    const [name,...extra]=process.argv.slice(2);
    if (extra.length || !["games","examples"].includes(name)) throw Error("请指定 games 或 examples");
    const {games,lookup}=libraryData();
    const {value}=parseAssignment(name==="games" ? games : lookup);
    process.stdout.write(JSON.stringify(name==="games" ? value : value.examples));
}
