// Build rank-addressable display rows, exact substring postings and category lists for the static dictionary.
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,readFileSync} from "node:fs";
import path from "node:path";
import {projectFileKey} from "./build-game-words.mjs";
import {writeChanged} from "./write-generated-text.mjs";

function publish(dir,name,data) {
    mkdirSync(dir,{recursive:true});
    writeChanged(path.join(dir,name+".js"),"document.currentScript.records = "+JSON.stringify(data)+";\n");
}

function publishOrder(dir,name,values) {
    const encoded=deltas(values,true);
    publish(dir,name,encoded);
    return name+".js?v="+createHash("sha256").update(encoded).digest("hex").slice(0,24);
}

// Unsigned LEB128 differences keep both dense rank lists and sparse text positions small.
function deltas(values,signed=false) {
    let previous = 0;
    const bytes = [];
    for (const value of values) {
        let n = value-previous;
        if (signed) n=n<0 ? -2*n-1 : 2*n;
        previous = value;
        while (n>=128) { bytes.push(128+n%128); n=Math.floor(n/128); }
        bytes.push(n);
    }
    return Buffer.from(bytes).toString("base64");
}

function readPack(file) {
    if (!existsSync(file)) return;
    const text=readFileSync(file,"utf8");
    return JSON.parse(text.slice(text.indexOf(" = ")+3).trim().slice(0,-1));
}

function stableSlots(folder,pool,items,words) {
    const file=path.join(folder,"slots.json");
    const previous=existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : readPack(pool) || [];
    const order=previous.map(words.spelling), ids=new Map(order.map((word,id)=>[word,id]));
    if (ids.size!==order.length) throw Error("Duplicate browse slots: "+file);
    for (const {spelling} of items) {
        if (ids.has(spelling)) continue;
        ids.set(spelling,order.length);
        order.push(spelling);
    }
    mkdirSync(folder,{recursive:true});
    writeChanged(file,JSON.stringify(order,null,2)+"\n");
    return ids;
}

function append(map,key,value) {
    if (!map.has(key)) map.set(key,[]);
    const list = map.get(key);
    if (list.at(-1)!==value) list.push(value);
}

export function searchDigest(word,gloss) {
    return createHash("sha256").update(JSON.stringify([word,gloss])).digest("hex").slice(0,32);
}

function writeSearch(dir,items,words,ids,stride) {
    const texts=items.map(row=>[ids.get(row.spelling),words.key(row.word),row.gloss.toLowerCase()]).sort(([a],[b])=>a-b);
    // Keep the original positional index. Search changed rows directly until the base is rebuilt.
    stride ||= texts.reduce((max,[,word,gloss])=>Math.max(max,word.length+gloss.length+2),1);
    const file=path.join(dir,"text-baseline.json");
    const baseline=existsSync(file) ? JSON.parse(readFileSync(file,"utf8")) : null;
    if (baseline) {
        const updates=texts.filter(([id,word,gloss])=>baseline[id]!==searchDigest(word,gloss));
        if (!updates.length) return {stride,searchUpdates:null};
        publish(dir,"search-updates",updates);
        const version=createHash("sha256").update(JSON.stringify(updates)).digest("hex").slice(0,24);
        return {stride,searchUpdates:"shared/game-titles/search-updates.js?v="+version};
    }
    const signatures=[];
    const postings = new Map();
    for (const [id,word,gloss] of texts) {
        if (word.length+gloss.length+2>stride) continue;
        signatures[id]=searchDigest(word,gloss);
        let offset = id*stride;
        const fields=[word,gloss];
        for (const field of fields) {
            for (let i=0;i<field.length;i++) {
                append(postings,field[i],id);
                if (i+1<field.length) append(postings,field.slice(i,i+2),offset+i);
            }
            offset+=field.length+1;
        }
    }
    const buckets = Array.from({length:256},()=>Object.create(null));
    for (const [gram,list] of postings) buckets[words.gameBucket(gram)][gram] = deltas(list);
    buckets.forEach((records,i)=>publish(path.join(dir,"text"),i,records));
    writeChanged(file,JSON.stringify(signatures,null,2)+"\n");
    return writeSearch(dir,items,words,ids,stride);
}

export function writeBookIndexes(root,library,words) {
    const dir = path.join(root,"shared/game-titles");
    const all = library.collection("games");
    const globalIDs=stableSlots(path.join(dir,"browse","games"),path.join(dir,"pools","games.js"),all,words);
    const layout=writeSearch(dir,all,words,globalIDs,readPack(path.join(dir,"front","games.js"))?.stride);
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
        const ids=scope==="games" ? globalIDs : stableSlots(folder,path.join(dir,"pools",slug+".js"),items,words);
        const order=items.map(row=>ids.get(row.spelling));
        const orderFile=publishOrder(folder,"order",order);
        const globalOrder=scope==="games" ? orderFile : publishOrder(folder,"global-ids",items.map(row=>globalIDs.get(row.spelling)));
        const pageSize = 100;
        const compact = ({word,ipa,gloss,count,rating,members})=>[word,ipa,gloss,count,rating,members.map(m=>m.id)];
        const slots=Array(ids.size).fill(null);
        items.forEach((row,rank)=>{slots[order[rank]]=compact(row);});
        for (let start=0;start<slots.length;start+=pageSize) {
            const block=start/pageSize, rows=slots.slice(start,start+pageSize);
            const previous=readPack(path.join(folder,block+".js"));
            // Keep historical ratings in cached rows. The current scope thresholds set display ratings.
            for (const [i,row] of rows.entries())
                if (row && previous?.[i]?.[0]===row[0]) row[4]=previous[i][4];
            publish(folder,block,rows);
        }
        publish(path.join(dir,"pools"),slug,items.map(item=>item.word));
        publish(path.join(dir,"front"),slug,{total:items.length,scenes:[...scenes],ratings:[...minima].map(([rating,n])=>[n,rating]),
            pool:"shared/game-titles/pools/"+slug+".js",dir:"shared/game-titles/browse/"+slug+"/",pageSize,...layout,
            order:orderFile,globalOrder,
            sceneRoutes:Object.fromEntries(sceneRoutes),oldWords:Object.fromEntries(oldWords),aliases:Object.fromEntries(aliases),
            rows:items.slice(0,pageSize).map(compact)});
    }
}
