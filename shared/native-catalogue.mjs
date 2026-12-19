import {existsSync,mkdirSync,readFileSync} from "node:fs";
import path from "node:path";
import {nativeBatch} from "./native.mjs";
import {gameAvailability,inactive,inactiveFolders} from "./game-projects.mjs";
import {gameTerm,catalogueListing,gameTags} from "./word-model.mjs";
import {sentenceText} from "./words.js";
import {writeChanged} from "./write-generated-text.mjs";
import {shards} from "./shard-store.mjs";
import {decodeSentenceIds,encodeSentenceIds,lexicalCache,sentenceKey,sentenceWords,spanishFragments,writeDictionaryShards} from "./build-example-words.mjs";

// 仅在来源边界保留作品格式及 Unicode 规则，按首次出现顺序发送紧凑行。
export function nativeCatalogue(root,{shardCounts,exampleBucket},reviewedSenses,localPairs,resources) {
    const batch=nativeBatch(root,["assemble"]);
    resources.push(batch.dispose);
    const dirs=["game-words","game-catalogue","example-words"].map(name=>path.join(root,"shared",name));
    const [words,catalogue,examples]=dirs;
    for (const dir of dirs) mkdirSync(dir,{recursive:true});
    const versions=dirs.map(dir=>shards.versions(dir));
    const {definitions,examples:count,catalogue:parts}=shardCounts;
    batch.push("header",[...versions,definitions,parts,count,[...Object.keys(gameAvailability),...(inactive("missions")?["missions"]:[])],reviewedSenses]);
    const registryFile=path.join(examples,"sentence-ids.json");
    const registry=existsSync(registryFile)?decodeSentenceIds(readFileSync(registryFile,"utf8")):[];
    for (let n=0;n<registry.length;n+=4096) batch.push("registry",registry.slice(n,n+4096));
    const {previous,saveLocated}=lexicalCache(examples);
    const located=Object.create(null),entries=new Map(),meanings=new Map();
    let attested;
    function tokens(en) {
        const text=sentenceText(en);
        // 简单句交给 Rust；数字、非英文、缩写及成对引号沿用完整的 Unicode 分词器。
        if (/^[a-zA-Z \t\n\r!?,.":;()]+$/.test(en) && !/\.[a-zA-Z]/.test(en)) return text;
        return [sentenceKey(en),[...sentenceWords(en)]];
    }
    function example([,en,,,ref]) {
        if (!ref) return tokens(en);
        const [word,[rid]]=ref;
        const local=localPairs?.[word];
        if (local && local[0]!==rid) throw Error("GTA 例句版本不一致 "+word);
        const record=local?[sentenceKey(local[1]),[...sentenceWords(local[1])].sort()]:previous[rid];
        if (!record) throw Error("缺少 GTA 例句 "+rid);
        located[rid]=record;
        return record;
    }
    function add(id,word,definition,details) {
        const term=gameTerm(id,word,definition,details);
        const {key,readings,meaning,examples,primary,evidence,sourceCount,sourceLocations,registers}=term;
        if (!entries.has(key)) entries.set(key,[entries.size,word]);
        const [rank,display]=entries.get(key);
        batch.push(rank,[word,key,catalogueListing(term,display),readings,meaning,examples,primary,
            evidence,sourceCount,sourceLocations,registers,examples.map(example)]);
    }
    function passage(title,en,zh,url,sourceId) {
        if (!en || !zh) throw Error("双语例句不完整 "+title);
        const row=[title,en,zh,url];
        if (sourceId) row.push(sourceId);
        batch.push("passage",[tokens(en),row]);
    }
    function definition(word,ipa,meaning) {
        const key=word.normalize("NFKC").toLowerCase();
        if (ipa && meaning && !meanings.has(key)) meanings.set(key,[ipa.replaceAll("/",""),meaning]);
    }
    function write() {
        if (!inactiveFolders.size) gameTags.validate(entries);
        batch.push("end",entries.size);
        entries.clear();
        const [rows,[keys,added,active]]=batch.run();
        for (const hash of added) registry.push(hash);
        writeChanged(registryFile,encodeSentenceIds(registry));
        saveLocated(located);
        const all=new Set(keys);
        attested=keys.filter(word=>!spanishFragments.has(word));
        writeChanged(path.join(examples,"project-senses.json"),JSON.stringify(Object.fromEntries(
            [...meanings].filter(([word])=>all.has(word))))+"\n");
        writeDictionaryShards(examples,exampleBucket,count);
        const pages=Math.ceil(registry.length/1024);
        shards.restrict(examples,name=>Number(name.split("-").at(-1).slice(0,-3))<(name.startsWith("sentences-")?pages:count));
        shards.restrict(words,name=>Number(name.slice(0,-3))<definitions);
        shards.restrict(catalogue,name=>Number(name.slice(0,-3))<parts);
        console.log(JSON.stringify({sentences:active,spellings:keys.length}));
        return rows;
    }
    return {add,passage,definition,write,finish:()=>attested};
}
