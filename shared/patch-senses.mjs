import {createHash} from "node:crypto";
import {readFileSync} from "node:fs";
import path from "node:path";
import {shards} from "./shard-store.mjs";
import {scopeRows} from "./library-data.mjs";
import {projectFileKey} from "./build-game-words.mjs";
import {publish,readPack,searchDigest,searchPatch,writeMeaningIndex} from "./build-book-indexes.mjs";
import {writeChanged} from "./write-generated-text.mjs";
import {publishSenseChanges} from "./publish-content-shards.mjs";
import {termKeys} from "./review-index.mjs";

const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");

// 仅处理已有覆盖项原位改文案。新增、撤销、合并义项或改变归属必须重新跑适配器。
export function sameShape(before,after,signature) {
    return !!after && digest(before)===signature && before.length===after.length &&
        new Set(after.map(row=>row[1])).size===after.length &&
        before.every(([ids],i)=>JSON.stringify(ids)===JSON.stringify(after[i][0]) &&
            typeof after[i][1]==="string" && after[i][1].trim() && after[i].length===2);
}

export async function patchSenses(root,plan,words) {
    if (!plan.current || !plan.changedSenses.length) return false;
    const shared=path.join(root,"shared"), dir=path.join(shared,"game-titles");
    const json=file=>JSON.parse(readFileSync(path.join(dir,file),"utf8"));
    const pack=file=>readPack(path.join(dir,file+".js"));
    const changes=new Map(),parts=new Map(),affected=new Set();
    for (const key of plan.changedSenses) {
        const file=path.join(shared,"game-catalogue",words.catalogueBucket(key)+".js");
        if (!parts.has(file)) parts.set(file,scopeRows(shards.text(file)));
        const row=parts.get(file).find(([word])=>words.spelling(word)===key);
        const next=plan.current[key];
        if (!row || !next?.length || !sameShape(row[2].slice(-next.length),next,plan.old.senses[key])) return false;
        const merged=[...row[2].slice(0,-next.length),...next];
        if (new Set(merged.map(([,meaning])=>meaning)).size!==merged.length) return false;
        row[2]=merged;
        changes.set(key,row);
        for (const part of termKeys(key)) affected.add(part);
    }
    const baseline=json("text-baseline.json");
    const front=pack("front/games");
    const updates=new Map((front.searchUpdates?pack("search-updates"):[]).map(row=>[row[0],row]));
    const blocks=new Map(),fronts=new Map();
    for (const scope of ["games",...new Set(Object.keys(plan.old.summary.profiles).map(words.gameOwner))]) {
        const slug=projectFileKey(scope);
        const info=pack("front/"+slug);
        fronts.set(slug,info);
        const slots=json("browse/"+slug+"/slots.json");
        const positions=new Map(slots.map((word,i)=>[word,i]));
        for (const [key,[word,,senses,members]] of changes) {
            if (scope!=="games"&&!members.some(([owner])=>words.gameOwner(owner)===scope)) continue;
            const id=positions.get(key);
            if (id===undefined) return false;
            const name="browse/"+slug+"/"+Math.floor(id/info.pageSize);
            if (!blocks.has(name)) blocks.set(name,pack(name));
            const row=blocks.get(name)[id%info.pageSize];
            if (!row || words.spelling(row[0])!==key) return false;
            const gloss=senses.map(([,value])=>value).join("　");
            row[2]=gloss;
            const visible=info.rows.find(([name])=>words.spelling(name)===key);
            if (visible) visible[2]=gloss;
            if (scope==="games") {
                const text=words.key(word),lower=gloss.toLowerCase();
                if (baseline[id]===searchDigest(text,lower)) updates.delete(id);
                else updates.set(id,[id,text,lower]);
            }
        }
    }
    const patch=searchPatch(dir,[...updates.values()].sort(([a],[b])=>a-b),front.total,front);
    if (!patch) return false;
    const file=path.join(shared,"lookup-meanings.js");
    const meanings=readPack(file);
    const byName=new Map(meanings.map(row=>[row[0],row]));
    for (const [key,[,,senses]] of changes) byName.get(key).splice(1,Infinity,...senses.map(([,text])=>text));
    const items=pack("pools/games").map(word=>({word,senses:byName.get(words.spelling(word)).slice(1).map(text=>[null,text])}));
    writeMeaningIndex(dir,items,words);
    writeChanged(file,"document.currentScript.records = [\n"+meanings.map(row=>JSON.stringify(row)).join(",\n")+"\n];\n");
    for (const [name,rows] of blocks) publish(dir,name,rows);
    for (const [slug,info] of fronts) publish(dir,"front/"+slug,{...info,...patch});
    for (const [file,rows] of parts) shards.stage(file,"document.currentScript.records = [\n"+
        rows.map(row=>JSON.stringify(row)).sort().join(",\n")+"\n];\n");
    await publishSenseChanges(affected);
    return true;
}
