// 对照全量扫描，核验拼写、别名、缩约、近似匹配及位图的末块。
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";
import {definitionText} from "./shard-store.mjs";

const read=file=>readFileSync(new URL(file,import.meta.url),"utf8");
const context=vm.createContext({atob,document:{currentScript:{}}});
const api=vm.runInNewContext(read("words.js")+"\ndailyWords",vm.createContext({}));
vm.runInContext(definitionText(read("lookup-global.js")),context);
const rows=context.document.currentScript.records.flatMap(([id,list])=>list.map(row=>({
    key:api.key(row[0]),
    aliases:row.slice(id==="games" ? 4 : 2).filter(v=>typeof v==="string").map(api.key)
})));
const {select,plain,near}=vm.runInContext(["wasm","accelerator","search"].map(p=>read("lookup/"+p+".js")).join("\n")+
    "\n;({select:lookupCandidates(),plain:lookupCandidates(false),near:nearSpelling})",context);
assert.ok(vm.runInContext("matchTable(1).select",context));
for (const value of ["a","ab","aba","water","coppre","coper","watter","copper","银行","pick up","3000th","Café","can't","@","xyz","on","cast","zzzz","ñ",rows.at(-1).key]) {
    const query=api.key(value);
    const matched=({key,aliases})=>key.includes(query)||aliases.some(a=>a.includes(query))||query.length>=3&&near(query,key);
    const candidates=select(rows,query);
    assert.deepEqual(Array.from(candidates),Array.from(plain(rows,query)),query);
    assert.deepEqual(Array.from(candidates.filter(matched)),Array.from(rows.filter(matched)),query);
    if (query==="copper") console.log(query,rows.length,candidates.length);
}
// 同词跨项目仍按项目顺序展示。缓存不得污染单作范围、历史选择或迟到请求。
vm.runInContext(read("word-index.js"),context);
context.dailyWords=api;
const create=vm.runInContext("createLookupSearch",context);
const globalRows=context.document.currentScript.records;
const search=create(async file=>{
    if (file==="shared/lookup-global.js") return globalRows;
    const document={currentScript:{}};
    vm.runInNewContext(read("../"+file),{document});
    return document.currentScript.records;
},()=>1);
const query=(value,scope="",preferred="",request=1)=>search.matches(value,scope,preferred,request);
const copper=await query("copper");
assert.deepEqual(Array.from(copper.slice(0,3),hit=>hit.item.id),["atlas","games","elements"]);
const again=await query("  COPPER ");
assert.deepEqual(again,copper);
again.pop();
assert.deepEqual(await query("copper"),copper);
assert.equal((await query("copper","","",0)).length,0);
for (const scope of ["games","the-sims","elements"]) {
    const hits=await query("copper",scope);
    assert.ok(hits.length && hits.every(({item})=>item.id===scope));
}
console.log("全站候选与全表遍历匹配结果及顺序一致，重复查询与专题范围隔离");
