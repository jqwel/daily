import {shards as store} from "./shard-store.mjs";
import {inactive, inactiveFolders} from "./game-projects.mjs";
import {gameTerm,catalogueListing,gameTags} from "./word-model.mjs";
import {mkdirSync} from "node:fs";
import {writeChanged} from "./write-generated-text.mjs";
import {gameExampleKeys} from "./build-example-words.mjs";
import path from "node:path";

export function projectFileKey(id) {
    return id.replace(/[^a-z0-9-]/gu,ch=>"_"+ch.codePointAt(0).toString(16)+"_");
}

// Keep each shared gloss or example once and attach all contributing collections.
function addValue(table, value, id) {
    const key = JSON.stringify(value);
    if (!table.has(key)) table.set(key,{ids:new Set(),value,index:table.size});
    table.get(key).ids.add(id);
    return table.get(key).index;
}

// 每行只保存一次。分片由规范化词形定位，行内不重复词形键，也不对整行二次转义。
export function catalogueParts(catalogue,{catalogueBucket,shardCounts}) {
    const parts = Array.from({length:shardCounts.catalogue},()=>[]);
    for (const row of catalogue) {
        parts[catalogueBucket(row[0])].push(JSON.stringify(row));
    }
    return new Map(parts.map((rows,i)=>[i+".js",
        "document.currentScript.records = [\n"+rows.sort().join(",\n")+"\n];\n"]));
}

export function gameDefinitions(api, reviewedSenses) {
    const {spelling,definitionBucket,shardCounts}=api;
    const words = new Map();
    function add(id,word,definition,details) {
        const term=gameTerm(id,word,definition,details);
        const {key,readings,meaning,examples,primary,evidence,sourceCount,sourceLocations,registers}=term;
        if (!words.has(key)) words.set(key,{word,listings:[],readings:new Set(),senses:new Map(),examples:new Map(),registers:new Map(),evidence:{},sources:{}});
        const entry = words.get(key);
        for (const reading of readings) entry.readings.add(reading);
        entry.listings.push(catalogueListing(term,entry.word));
        addValue(entry.senses,meaning,id);
        const positions = examples.map(sample=>addValue(entry.examples,sample,id));
        entry.sources[id] ??= sourceLocations ? [positions[primary],sourceCount,sourceLocations] :
            [positions[primary],sourceCount];
        if (evidence) entry.evidence[id] = id === "gta" ? evidence :
                evidence.map(([rid,place,origin,index])=>[rid,place,origin,index===null ? null : positions[index]]);
        for (const register of registers) addValue(entry.registers,register,id);
    }
    function write(dir, indexExample) {
        mkdirSync(dir,{recursive:true});
        const shards = Array.from({length:shardCounts.definitions},()=>[]);
        const values = map => [...map.values()].map(({ids,value})=>[[...ids],value]);
        const catalogue = [];
        if (!inactiveFolders.size) gameTags.validate(words);
        for (const key of Object.keys(reviewedSenses)) if (!words.has(key) && reviewedSenses[key].some(([owners])=>owners.some(id=>!inactive(id)))) throw Error("Unknown reviewed spelling: "+key);
        for (const [key,e] of words) {
            const reviewed = Object.hasOwn(reviewedSenses,key) && reviewedSenses[key];
            if (reviewed) {
                const ids = new Set(reviewed.flatMap(([owners])=>owners));
                for (const [senseKey,sense] of e.senses) {
                    for (const id of ids) sense.ids.delete(id);
                    if (!sense.ids.size) e.senses.delete(senseKey);
                }
                for (const [owners,meaning] of reviewed) for (const id of owners) {
                    if (inactive(id)) continue;
                    if (!Object.hasOwn(e.sources,id)) throw Error("Missing game evidence: "+key+" in "+id);
                    addValue(e.senses,meaning,id);
                }
            }
            catalogue.push([e.word,[...e.readings].join(", "),values(e.senses),e.listings,e.registers.size ? 1 : 0]);
            const examples = values(e.examples);
            const exampleKeys = gameExampleKeys(examples,e.evidence);
            const row = [[...e.readings], examples, values(e.registers), e.evidence, e.sources, exampleKeys];
            for (const [id,position] of Object.entries(exampleKeys)) indexExample(key,id,...examples[position]);
            shards[definitionBucket(key)].push(JSON.stringify(key)+":"+JSON.stringify(row));
        }
        words.clear();
        const folder=path.join(dir,"../game-catalogue");
        mkdirSync(folder,{recursive:true});
        const parts=catalogueParts(catalogue,api);
        for (const [name,content] of parts) store.stage(path.join(folder,name),content);
        store.restrict(folder,name=>parts.has(name));
        const meanings = catalogue.map(([word,,senses])=>JSON.stringify([spelling(word),...senses.map(([,meaning])=>meaning)]));
        writeChanged(path.join(dir,"../lookup-meanings.js"),"document.currentScript.records = [\n"+meanings.join(",\n")+"\n];\n");
        shards.forEach((rows,i)=>store.stage(path.join(dir,i+".js"),"document.currentScript.records = {\n"+rows.sort().join(",\n")+"\n};\n"));
        store.restrict(dir,name=>Number(name.slice(0,-3))<shards.length);
        return catalogue;
    }
    return {add,write};
}

export function gtaDefinition(row, corpus, readings, extras, translations, slang) {
    const [word,meaning] = row;
    const examples = [];
    const note = Object.hasOwn(corpus.notes,word) && corpus.notes[word];
    const extra = Object.hasOwn(extras,word) && extras[word];
    if (note) {
        examples.push(["常用搭配",note[1],note[2]],["本站例句",note[3],note[4]]);
    } else if (extra?.length === 2) {
        examples.push(["本站例句",...extra]);
    } else if (extra) {
        examples.push(["游戏原文 · 游戏简中",null,null,null,[word,extra.slice(0,5),extra[5]]]);
        if (extra[6]) examples.push(["本站例句",...extra[6]]);
    } else {
        const [eid,en,author,cc,zh] = corpus.examples[row[7]];
        const revised = translations[eid];
        const credit = revised ? null : zh;
        examples.push(["用法例句",en,revised ?? zh?.[1],[eid,author,cc,credit?.[0],credit?.[2],credit?.[3]]]);
    }
    return {ipa:readings[word],meaning,examples,evidence:row[2],primary:note || extra?.[6] ? 1 : 0,sourceCount:row[2].reduce((a,b)=>a+b,0),registers:Object.hasOwn(slang,word) ? slang[word] : []};
}
