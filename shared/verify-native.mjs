// 在实际词表上逐桶比对，输入包含标点、组合符与 UTF-16 代理对。
import assert from "node:assert/strict";
import {appendFileSync,readFileSync,mkdirSync} from "node:fs";
import vm from "node:vm";
import {execFileSync} from "node:child_process";
import {fileURLToPath} from "node:url";
import {withOriginalSnapshot} from "./original-store.mjs";
import {gameProfiles} from "./game-projects.mjs";
import {postingBuckets} from "./build-book-indexes.mjs";
import {invoke,native} from "./native.mjs";
import {shards} from "./shard-store.mjs";
import {scopeRows} from "./library-data.mjs";

assert.ok(native,"请先运行 cargo build --release");
const words=vm.runInNewContext(readFileSync(new URL("words.js",import.meta.url),"utf8")+"\ndailyWords");
const rows=[];
for(let i=0;i<words.shardCounts.catalogue;i++) {
    const block=scopeRows(shards.text(new URL("game-catalogue/"+i+".js",import.meta.url)));
    for (const [word,,senses] of block)
        rows.push([rows.length,words.key(word),senses.map(([,v])=>v).join("　").toLowerCase()]);
}
rows.push([rows.length,"c++","甲🚢乙"]);
const stride=Math.max(...rows.map(([,a,b])=>a.length+b.length+2));
const start=performance.now();
const normal=postingBuckets(rows,stride,words,false);
const mid=performance.now();
const accelerated=postingBuckets(rows,stride,words,true);
const end=performance.now();
for (let i=0;i<normal.length;i++) assert.ok(JSON.stringify(normal[i])===JSON.stringify(accelerated[i]),"位置表差异 "+i);
const report={terms:rows.length,jsMillis:Math.round(mid-start),nativeMillis:Math.round(end-mid),
    audit:JSON.parse(invoke(["audit"]))};
if (process.argv.includes("--originals")) {
    const root=fileURLToPath(new URL("../",import.meta.url));
    const keys=withOriginalSnapshot(root,db=>{
        const first=db.prepare("SELECT id FROM records WHERE project=? ORDER BY id LIMIT 1");
        return [...gameProfiles.keys()].map(project=>project+"#"+first.get(project).id);
    });
    const args=[...keys.flatMap(key=>["--source",key]),"--words-only"];
    const runNode=()=>JSON.parse(execFileSync(process.execPath,["shared/query-word.mjs",...args],{cwd:root,windowsHide:true}));
    const runRust=()=>JSON.parse(invoke(["query",...args]));
    const sample=read=>{
        const start=performance.now();
        const value=read();
        return {value,time:performance.now()-start};
    };
    const js=[],rust=[];
    for (let i=0;i<5;i++) {
        const results=i%2 ? [sample(runNode),sample(runRust)] : [sample(runRust),sample(runNode)].reverse();
        assert.deepEqual(results[0].value,results[1].value);
        js.push(results[0].time);
        rust.push(results[1].time);
    }
    const median=values=>Math.round(values.sort((a,b)=>a-b)[2]);
    report.reverse={projects:keys.length,words:runRust().length,jsMillis:median(js),rustMillis:median(rust)};
}
console.log(report);
const dir=new URL("../.local-game-inputs/metrics/",import.meta.url);
mkdirSync(dir,{recursive:true});
appendFileSync(new URL("native.jsonl",dir),JSON.stringify(report)+"\n");
