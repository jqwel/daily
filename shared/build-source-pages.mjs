import {native,invoke} from "./native.mjs";
import {mkdirSync} from "node:fs";
import {fileURLToPath} from "node:url";
import path from "node:path";
import vm from "node:vm";
import {gameProfiles} from "./game-projects.mjs";
import {shards} from "./shard-store.mjs";
import {parseAssignment} from "./word-review-sources.mjs";
import {libraryData} from "./library-data.mjs";
import {spelling,shardCounts} from "./words.js";

// 保留每作的原序号，按有译文、无译文分别压缩连续区间。合并键仅用于真正存在的同句。
export function pagePlan(feeds,ink) {
    const result=Object.create(null),seen=new Map();
    for (const [id,rows] of feeds) {
        const part=result[id]=[rows.length,[],[]];
        rows.forEach(([translated,group],i)=>{
            const spans=part[translated?1:2];
            if (spans.at(-1)===i) spans[spans.length-1]++;
            else spans.push(i,i+1);
            if (group===undefined) return;
            if (ink) (part[3]??={})[i]=group;
            else if (seen.has(group)) {
                const [first,offset,identity]=seen.get(group);
                (first[3]??={})[offset]=identity;
                (part[3]??={})[i]=identity;
            } else seen.set(group,[part,i,seen.size]);
        });
    }
    return result;
}

function sourceInputs(root,catalogue) {
    mkdirSync(path.join(root,"shared/source-pages"),{recursive:true});
    const paths=["shared/game-source-groups","shared/game-words","shared/game-text","shared/source-pages"];
    for (const [id,profile] of gameProfiles) {
        if (id==="gta") paths.push("games/gta-vi/lexicon/occurrences");
        else if (profile.fieldbookNotes) paths.push("games/"+id+"/evidence");
    }
    const folders=Object.fromEntries(paths.map(dir=>[dir,shards.versions(path.join(root,dir))]));
    const listings=catalogue.map(([word,,,list])=>[spelling(word),list
        .filter(([id])=>id==="gta"||gameProfiles.get(id)?.fieldbookNotes)
        .map(([id,,,,,alias])=>[id,alias||word]),list.some(([id])=>gameProfiles.get(id)?.localSource==="ink")]);
    return JSON.stringify([folders,listings,shardCounts.definitions,shardCounts.sourcePages]);
}

// 目录合并完成后输入已稳定。独立发布仍在持锁时同步计算。
let pending;
export function prepareSourcePages(root,catalogue) {
    if (!globalThis.daily) return;
    invoke(["plan-pages"],sourceInputs(root,catalogue),root);
    pending=catalogue;
}

export async function writeSourcePages(root,catalogue,verify=false) {
    catalogue??=parseAssignment(libraryData(root).games).value;
    if (native && !verify) {
        const output=path.join(root,"shared/source-pages");
        if (pending && pending!==catalogue) throw Error("出处输入已切换");
        const input=pending ? "" : sourceInputs(root,catalogue);
        pending=undefined;
        console.log(invoke(["source-pages"],input,root).trim());
        shards.restrict(output,name=>Number(name.slice(0,-3))<shardCounts.sourcePages);
        return;
    }
    const text=file=>shards.text(path.join(root,file));
    const value=file=>parseAssignment(text(file)).value;
    const run=(file,name,globals={})=>vm.runInNewContext(text(file)+"\n"+name,globals);
    const words=run("shared/words.js","dailyWords");
    const gameLibrary=run("shared/game-library.js","gameLibrary",{gameProfiles:{},dailyWords:words});
    const api=run("shared/game-sources.js","mergedGameSources",{gameLibrary,dailyWords:words});
    const {orderedIds,bucket}=run("games/fieldbook/evidence.js","({orderedIds:gameSources.orderedIds,bucket:fieldbookEvidenceBucket})");
    const accel=verify && vm.runInNewContext(text("shared/lookup/wasm.js")+"\n"+text("shared/lookup/accelerator.js")+
        "\n({sourceGroups,sourceOffsets})",{atob});
    const gta="games/gta-vi/lexicon/";
    const decode=gameProfiles.has("gta") ? run(gta+"game-examples.js","gameExamples.decodeOffsets",
        {atob,location:new URL("file:///"),document:{currentScript:{src:"file:///"}},URL}) : null;
    const cache=new Map();
    function get(file) {
        if (!cache.has(file)) cache.set(file,value(file));
        return cache.get(file);
    }
    function positions(member,feed,refs) {
        const {id,word,recordKey}=member;
        if (id==="gta") {
            const file=gta+"occurrences/"+bucket(recordKey)+".js";
            return get(file)[recordKey].flatMap((encoded,i)=>{
                const offsets=decode(encoded,refs[i]);
                if (verify) {
                    const actual=accel.sourceOffsets(atob(encoded),refs[i]);
                    if (!actual || offsets.some((n,j)=>n!==actual[j])) throw Error("Wasm 出处偏移变化 "+word);
                }
                return Array.from(offsets);
            });
        }
        const ids=get("games/"+id+"/source-ids.js");
        let n=0;
        const keys=get("games/"+id+"/evidence/"+bucket(word)+".js")[word].map(d=>ids[n+=d]);
        return orderedIds(keys,feed.samples).ids;
    }
    const listings=new Map(catalogue.map(([word,,,list])=>[spelling(word),{word,list}]));
    const parts=Array.from({length:shardCounts.sourcePages},()=>Object.create(null));
    const prefix="shared/game-source-groups/";
    // 每条原文通常被多个词形引用。提前按来源合并稀疏的同句表，避免逐词重算分桶。
    const groups=new Map();
    for (const file of shards.names(path.join(root,prefix))) {
        const match=/^([a-z0-9-]+)-(\d+)\.js$/.exec(file);
        if (!match) continue;
        const [,id,bucket]=match;
        if (!groups.has(id)) groups.set(id,Object.create(null));
        const table=groups.get(id);
        for (const [key,group] of Object.entries(value(prefix+file))) {
            if (api.shard(id,key)!==Number(bucket) || Object.hasOwn(table,key)) throw Error("同句表分片错位 "+file);
            table[key]=group;
        }
    }
    let count=0,links=0;
    for (let i=0;i<shardCounts.definitions;i++) {
        const entries=value("shared/game-words/"+i+".js");
        for (const [term,[,examples,,evidence,meta]] of Object.entries(entries)) {
            const data=[],feeds=[];
            let ink=false;
            const {list,word}=listings.get(term);
            for (const [id,,,,,alias] of list) {
                const profile=gameProfiles.get(id);
                if (profile?.localSource==="ink") ink=true;
                if (!meta[id][1] || (id!=="gta" && !profile?.fieldbookNotes)) continue;
                const member={id,word:alias||word,recordKey:alias};
                const feed=api.feedFor(member,evidence,examples,meta);
                if (feed.localGroups) continue;
                const keys=positions(member,feed,evidence[id]);
                if (keys.length!==feed.total) throw Error("出处数量不符 "+term+"/"+id);
                const statuses=get(prefix+id+"-translations.js");
                const duplicates=groups.get(id);
                const rows=keys.map((key,j)=>{
                    const group=duplicates?.[key];
                    const status=Object.hasOwn(statuses.overrides,key)?statuses.overrides[key]:statuses.default;
                    return [feed.translated?feed.translated(key,status,j):!!status,group];
                });
                data.push([id,rows]);
                if (verify) feeds.push({...feed,keys:()=>keys});
                links+=keys.length;
            }
            if (!data.length) continue;
            const plan=pagePlan(data,ink);
            parts[words.sourcePageBucket(term,meta)][term]=plan;
            count++;
            if (verify) {
                const expected=await api.groupedRecords(feeds,get);
                const actual=api.plannedGroups(feeds,plan);
                if (expected.length!==actual.length || expected.some((group,k)=>group.length!==actual[k].length ||
                    group.some(({feed,offset},j)=>feed!==actual[k][j].feed||offset!==actual[k][j].offset)))
                    throw Error("出处顺序变化 "+term);
                const pages=accel.sourceGroups(feeds,plan);
                if (pages?.length!==expected.length) throw Error("Wasm 出处数量变化 "+term);
                for (let start=0;start<pages.length;start+=20) {
                    const page=pages.slice(start,start+20);
                    if (page.length!==Math.min(20,pages.length-start) || page.some((group,i)=>{
                        const reference=expected[start+i];
                        return group.length!==reference.length || group.some(({feed,offset},j)=>
                            feed!==reference[j].feed || offset!==reference[j].offset);
                    })) throw Error("Wasm 出处顺序变化 "+term);
                }
            }
        }
    }
    const dir=path.join(root,"shared/source-pages");
    mkdirSync(dir,{recursive:true});
    parts.forEach((rows,i)=>{
        const file=path.join(dir,i+".js");
        const content="document.currentScript.records = "+JSON.stringify(rows)+";\n";
        if (!verify) shards.stage(file,content);
        else if (shards.text(file)!==content) throw Error("分页清单变化 "+file);
    });
    if (!verify) shards.restrict(dir,name=>Number(name.slice(0,-3))<parts.length);
    console.log(JSON.stringify({sourcePageWords:count,links,verify}));
}

if (import.meta.main) await writeSourcePages(fileURLToPath(new URL("../",import.meta.url)),undefined,true);
