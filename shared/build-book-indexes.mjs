// Build rank-addressable display rows, exact substring postings and category lists for the static dictionary.
import {mkdirSync} from "node:fs";
import path from "node:path";
import {projectFileKey} from "./build-game-words.mjs";
import {writeChanged} from "./write-generated-text.mjs";

function publish(dir,name,data) {
    mkdirSync(dir,{recursive:true});
    writeChanged(path.join(dir,name+".js"),"document.currentScript.records = "+JSON.stringify(data)+";\n");
}

// Unsigned LEB128 differences keep both dense rank lists and sparse text positions small.
function deltas(values) {
    let previous = 0;
    const bytes = [];
    for (const value of values) {
        let n = value-previous;
        previous = value;
        while (n>=128) { bytes.push(128+n%128); n=Math.floor(n/128); }
        bytes.push(n);
    }
    return Buffer.from(bytes).toString("base64");
}

function append(map,key,value) {
    if (!map.has(key)) map.set(key,[]);
    const list = map.get(key);
    if (list.at(-1)!==value) list.push(value);
}

function writeSearch(dir,items,words) {
    const texts = items.map(row=>[words.key(row.word),row.gloss.toLowerCase()]);
    // Leave a gap between fields and records. A match can never span a field boundary.
    const stride = texts.reduce((max,[word,gloss])=>Math.max(max,word.length+gloss.length+2),1);
    const postings = new Map();
    for (const [rank,fields] of texts.entries()) {
        let offset = rank*stride;
        for (const field of fields) {
            for (let i=0;i<field.length;i++) {
                append(postings,field[i],rank);
                if (i+1<field.length) append(postings,field.slice(i,i+2),offset+i);
            }
            offset+=field.length+1;
        }
    }
    const buckets = Array.from({length:256},()=>Object.create(null));
    for (const [gram,list] of postings) buckets[words.gameBucket(gram)][gram] = deltas(list);
    buckets.forEach((records,i)=>publish(path.join(dir,"text"),i,records));
    return stride;
}

export function writeBookIndexes(root,library,words) {
    const dir = path.join(root,"shared/game-titles");
    const all = library.collection("games");
    const globalRanks = new Map(all.map((row,i)=>[row.spelling,i]));
    const stride = writeSearch(dir,all,words);
    for (const scope of ["games",...library.titles]) {
        const items = scope==="games" ? all : library.collection(scope);
        const slug = projectFileKey(scope), folder = path.join(dir,"browse",slug);
        const facets = {scene:new Map(),channel:new Map(),type:new Map()};
        const scenes = new Set(), sceneRoutes = new Map(), oldWords = new Map(), aliases = new Map(), minima = new Map();
        const canonical = new Set(items.map(row=>row.spelling));
        for (const [rank,item] of items.entries()) {
            if (item.count) minima.set(item.rating,item.count);
            for (const s of item.scenes) {
                scenes.add(s.scene);
                append(facets.scene,"场景选录",rank);
                append(facets.scene,s.scene,rank);
                if (s.slug && !sceneRoutes.has(s.slug)) sceneRoutes.set(s.slug,s.scene);
                if (s.oldWord && !oldWords.has(s.oldWord)) oldWords.set(s.oldWord,item.word);
            }
            for (const m of item.members) {
                if (scope==="games") append(facets.channel,library.owner(m.id),rank);
                else for (let bit=1;bit<=m.mask;bit*=2) if (bit & m.mask) append(facets.channel,String(bit),rank);
                if (scope==="gta" && m.recordKey && !canonical.has(m.recordKey) && !aliases.has(m.recordKey))
                    aliases.set(m.recordKey,item.word);
            }
            if (item.word.includes(" ")) append(facets.type,"phrase",rank);
            if (item.registered || /俚语|口语|粗俗|委婉语|反讽/.test(item.gloss)) append(facets.type,"register",rank);
        }
        for (const [axis,values] of Object.entries(facets))
            publish(folder,axis,Object.fromEntries([...values].map(([key,list])=>[key,deltas(list)])));
        if (scope!=="games") publish(folder,"ranks",items.map(row=>globalRanks.get(row.spelling)));
        const pageSize = 100;
        const compact = ({word,ipa,gloss,count,rating,members})=>[word,ipa,gloss,count,rating,members.map(m=>m.id)];
        for (let start=pageSize;start<items.length;start+=pageSize)
            publish(folder,start/pageSize,items.slice(start,start+pageSize).map(compact));
        publish(path.join(dir,"pools"),slug,items.map(item=>item.word));
        publish(path.join(dir,"front"),slug,{total:items.length,scenes:[...scenes],ratings:[...minima].map(([rating,n])=>[n,rating]),
            pool:"shared/game-titles/pools/"+slug+".js",dir:"shared/game-titles/browse/"+slug+"/",pageSize,stride,
            sceneRoutes:Object.fromEntries(sceneRoutes),oldWords:Object.fromEntries(oldWords),aliases:Object.fromEntries(aliases),
            rows:items.slice(0,pageSize).map(compact)});
    }
}
