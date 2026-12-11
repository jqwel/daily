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

// Single-word lookups fetch one partition. Collection views use the full catalogue.
function writeCatalogueParts(dir, catalogue, bucket, spelling, count) {
    mkdirSync(dir,{recursive:true});
    const parts = Array.from({length:count},()=>[]);
    for (const row of catalogue) {
        const key = JSON.stringify(spelling(row[0]));
        // Parse only the selected row when a partition is opened.
        parts[bucket(row[0])].push("["+key+"]:"+JSON.stringify(JSON.stringify(row)));
    }
    const meanings = catalogue.map(([word,,senses])=>JSON.stringify([spelling(word),...senses.map(([,meaning])=>meaning)]));
    writeChanged(path.join(dir,"../lookup-meanings.js"),"document.currentScript.records = [\n"+meanings.join(",\n")+"\n];\n");
    parts.forEach((rows,i)=>writeChanged(path.join(dir,i+".js"),
        "document.currentScript.records = {\n"+rows.sort().join(",\n")+"\n};\n"));
}

// A spelling shared by several titles is downloaded and cached once across their pages.
function writeTitleCatalogues(dir,catalogue,gameOwner) {
    mkdirSync(dir,{recursive:true});
    const groups = new Map(), titles = {};
    for (const [position,row] of catalogue.entries()) {
        const owners = [...new Set(row[3].map(([id])=>gameOwner(id)))].sort();
        const group = JSON.stringify(owners);
        if (!groups.has(group)) {
            const file = owners.map(projectFileKey).join("+")+".js";
            groups.set(group,{file,rows:[]});
            for (const id of owners) (titles[id] ??= []).push(file);
        }
        groups.get(group).rows.push("["+position+","+JSON.stringify(row)+"]");
    }
    for (const {file,rows} of groups.values())
        writeChanged(path.join(dir,file),"document.currentScript.records = [\n"+rows.join(",\n")+"\n];\n");
    return titles;
}

export function gameDefinitions({spelling,definitionBucket,catalogueBucket,gameOwner,shardCounts}, reviewedSenses) {
    const words = new Map();
    function add(id, word, {ipa,meaning,examples,registers = [],evidence,primary = 0,sourceCount = 0,sourceLocations}, listing) {
        const key = spelling(word);
        if (!words.has(key)) words.set(key,{word,listings:[],readings:new Set(),senses:new Map(),examples:new Map(),registers:new Map(),evidence:{},sources:{}});
        const entry = words.get(key);
        for (const reading of ipa.split(", ")) if (reading) entry.readings.add(reading);
        if (entry.word !== word && id !== "missions" && id !== "gta") listing[4] = word;
        entry.listings.push([id,...listing]);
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
        for (const key of Object.keys(reviewedSenses)) if (!words.has(key)) throw Error("Unknown reviewed spelling: "+key);
        for (const [key,e] of words) {
            const reviewed = Object.hasOwn(reviewedSenses,key) && reviewedSenses[key];
            if (reviewed) {
                const ids = new Set(reviewed.flatMap(([owners])=>owners));
                for (const [senseKey,sense] of e.senses) {
                    for (const id of ids) sense.ids.delete(id);
                    if (!sense.ids.size) e.senses.delete(senseKey);
                }
                for (const [owners,meaning] of reviewed) for (const id of owners) {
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
        writeChanged(path.join(dir,"../game-catalogue.js"),"const gameCatalogueRows = [\n"+catalogue.map(row=>JSON.stringify(row)).join(",\n")+"\n];\n");
        writeCatalogueParts(path.join(dir,"../game-catalogue"),catalogue,catalogueBucket,spelling,shardCounts.catalogue);
        shards.forEach((rows,i)=>writeChanged(path.join(dir,i+".js"),"document.currentScript.records = {\n"+rows.sort().join(",\n")+"\n};\n"));
        return writeTitleCatalogues(path.join(dir,"../game-titles"),catalogue,gameOwner);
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
        examples.push(["用法例句",en,zh?.[1] ?? translations[eid],[eid,author,cc,zh?.[0],zh?.[2],zh?.[3]]]);
    }
    return {ipa:readings[word],meaning,examples,evidence:row[2],primary:note || extra?.[6] ? 1 : 0,sourceCount:row[2].reduce((a,b)=>a+b,0),registers:Object.hasOwn(slang,word) ? slang[word] : []};
}
