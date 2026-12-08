import {createHash} from "node:crypto";
import {existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync} from "node:fs";
import {writeChanged,writeGeneratedText} from "./write-generated-text.mjs";
import {sentenceText} from "./words.js";
import path from "node:path";

const atom = /\d+(?:,\d{3})*(?:\.\d+)?(?:st|nd|rd|th)(?![\p{L}\p{N}'-])|'?[\p{Script=Latin}\d][\p{Script=Latin}\p{M}\d]*(?:(?:-'|'[-]|['-])[\p{Script=Latin}\d][\p{Script=Latin}\p{M}\d]*)*'?/giu;
// Preserve the spelling of dotted initials, joined initials and language names such as C++.
const punctuated = /(?<![\p{L}\p{N}])(?:(?:[A-Za-z]\.)+[A-Za-z]\.?|[A-Z][a-z]\.[A-Z]\.|[A-Z]{1,4}(?:&[A-Z]{1,4})+|[Cc](?:\+\+|#))(?![\p{L}\p{N}])/gu;
const clipped = /^'(?:em|im|er|cause|cuz|cos|til|tis|twas|tween|round|bout|n|neath|sup|kay|scuse|gainst|cept|specially|fore|fraid|lil)$/i;

export function sentenceWords(sentence) {
    const clean = sentence.replace(/[™℠®]/gu," ")
        // An excerpt may begin or end inside a localization placeholder.
        .replace(/^…([MFPS]\d+\.[^{}…]+)\}/u,"{$1}")
        .replace(/^…[^{}…]*\}|\{[^{}…]*…$/gu," ")
        .normalize("NFKC").replace(/[’‘]/g,"'").replace(/[‐‑]/g,"-")
        .replace(/\{[MFPS]\d+\.([^{}|]+)\}/gu," $1 ")
        .replace(/https?:\/\/\S+|<[^>]*>|\{[^}]*\}|~[A-Z0-9_]+~|\\[nrt]/gu," ")
        .replace(/(^|[^\p{L}\p{N}'])'([^\s'\n](?:[^'\n]*?[^\s'\n])?)'(?![\p{L}\p{N}])/gu,
            (quote,before,body)=>clipped.test("'"+body.split(/\s/u)[0]) ? quote : before+body);
    const tokens = new Set();
    const withoutTags = clean.replace(/(?<![\p{L}\p{N}_@#])[@#][\p{Script=Latin}\d_]+(?:[.-][\p{Script=Latin}\d_]+)*/gu,tag=>{
        if (/\p{Script=Latin}/u.test(tag)) tokens.add(tag.toLowerCase());
        return " ";
    });
    const ordinary = withoutTags.replace(punctuated, term => {
        tokens.add(term.toLowerCase());
        return " ";
    });
    for (const [raw] of ordinary.matchAll(atom)) {
        const word = raw.toLowerCase();
        if (!/\p{Script=Latin}/u.test(word)) continue;
        tokens.add(word);
        // A clipped ending or a possessive can also be looked up without the terminal apostrophe.
        if (word.endsWith("'")) tokens.add(word.slice(0,-1));
        if (word.includes("-")) for (const part of word.split("-")) if (/\p{Script=Latin}/u.test(part)) tokens.add(part);
    }
    return tokens;
}

function write(file,content) {
    if (!existsSync(file) || readFileSync(file,"utf8") !== content) writeGeneratedText(file,content);
}
// Keep foreign fragments in their quoted sentences and postings, but do not offer
// a standalone English entry when the attested uses are a Spanish address, phrase or title.
export const spanishFragments = new Set([
    "abuelita","adios","cabrónhas","dios","hombre","mamacita","mija","muchacha",
    "mira","pinche","puta","señor","tapear","vamos","venga"
]);
const pack = value => "document.currentScript.records = "+JSON.stringify(value)+";\n";

function writeDictionaryShards(dir,exampleBucket,count) {
    const files = readdirSync(dir).filter(name=>/^dictionary-\d+\.js$/.test(name));
    if (!files.length) return;
    const rows = new Map();
    for (const file of files) {
        const data = readFileSync(path.join(dir,file),"utf8");
        const records = JSON.parse(data.slice(data.indexOf(" = ")+3).trim().slice(0,-1));
        for (const [word,value] of Object.entries(records)) {
            if (rows.has(word)) throw Error("Duplicate example dictionary word: "+word);
            rows.set(word,value);
        }
    }
    const parts = Array.from({length:count},()=>Object.create(null));
    for (const word of [...rows.keys()].sort()) parts[exampleBucket(word)][word] = rows.get(word);
    parts.forEach((part,bucket)=>writeChanged(path.join(dir,"dictionary-"+bucket+".js"),pack(part)));
    for (const file of files.filter(name=>Number(name.slice(11,-3))>=count)) unlinkSync(path.join(dir,file));
}

export function sentenceKey(english) {
    return createHash("sha256").update(sentenceText(english)).digest("hex");
}

export function gameExampleIdentity(owners, sample) {
    const [label,en,zh,credit,ref,note,scene] = sample;
    return JSON.stringify([owners,label,en,zh,credit,ref?.[1][0],ref?.[2],note,scene]);
}

export function gameExampleKeys(rows,evidence) {
    const sources = new Map();
    for (const [project,records] of Object.entries(evidence)) {
        if (project === "gta") continue;
        for (const [sourceId,,,position] of records) {
            if (!sources.has(position)) sources.set(position,[]);
            sources.get(position).push(project+":"+sourceId);
        }
    }
    const anchors = rows.map(([owners,sample],position)=>{
        const [label,en,,credit,ref,,scene] = sample;
        const sourceIds = sources.get(position)?.sort();
        return JSON.stringify([owners,sourceIds ? null : label,en,credit?.[0],ref?.[1][0],scene,sourceIds]);
    });
    const counts = new Map();
    for (const anchor of anchors) counts.set(anchor,(counts.get(anchor) || 0)+1);
    const keys = Object.create(null);
    for (const [position,[owners,sample]] of rows.entries()) {
        const anchor = anchors[position];
        const identity = counts.get(anchor) > 1 ? gameExampleIdentity(owners,sample) : anchor;
        const id = createHash("sha256").update(identity).digest("hex").slice(0,16);
        if (Object.hasOwn(keys,id)) throw Error("Duplicate game example ID: "+id);
        keys[id] = position;
    }
    return keys;
}

export function exampleVocabulary(root, {exampleBucket,shardCounts}, localPairs) {
    const dir = path.join(root,"shared","example-words");
    mkdirSync(dir,{recursive:true});
    const lexicalFile = path.join(dir,"gta-tokens.json");
    const tokenVersion = 5;
    const cached = existsSync(lexicalFile) ? JSON.parse(readFileSync(lexicalFile,"utf8")) : null;
    const previous = cached?.version === tokenVersion ? cached.records : {};
    const located = {}, examples = new Map(), postings = new Map(), meanings = new Map();
    function definition(word,ipa,meaning) {
        const key=word.normalize("NFKC").toLowerCase();
        if (ipa && meaning && !meanings.has(key)) meanings.set(key,[ipa.replaceAll("/",""),meaning]);
    }
    function index(sentence, words, identity, reference) {
        if (!examples.has(sentence)) examples.set(sentence,{words:new Set(),sources:new Map()});
        const group = examples.get(sentence);
        if (!group.sources.has(identity)) group.sources.set(identity,reference);
        for (const word of words) group.words.add(word);
    }
    function game(key,referenceId,owners,sample) {
        const [,en,,,ref] = sample;
        let sentence, tokens;
        if (ref) {
            const [word,[rid]] = ref;
            const local = localPairs?.[word];
            if (local && local[0] !== rid) throw Error("Stale GTA example: "+word);
            const record = local ? [sentenceKey(local[1]),[...sentenceWords(local[1])].sort()] : previous[rid];
            if (!record) throw Error("Missing GTA example "+rid+"; regenerate with the pinned bilingual inputs.");
            located[rid] = record;
            [sentence,tokens] = record;
        } else {
            sentence = sentenceKey(en);
            tokens = sentenceWords(en);
        }
        index(sentence,tokens,gameExampleIdentity(owners,sample),[key,referenceId]);
    }
    function passage(title,en,zh,url) {
        if (!en || !zh) throw Error("Incomplete bilingual example: "+title);
        const reference = [title,en,zh,url];
        index(sentenceKey(en),sentenceWords(en),JSON.stringify(reference),reference);
    }
    function finish() {
        const registryFile = path.join(dir,"sentence-ids.json");
        const registry = existsSync(registryFile) ? JSON.parse(readFileSync(registryFile,"utf8")) : [];
        const ids = new Map(registry.map((hash,id)=>[hash,id]));
        if (ids.size !== registry.length || registry.some(hash=>!/^[0-9a-f]{64}$/.test(hash)))
            throw Error("Invalid stable sentence ID registry");
        const references = Array(registry.length).fill(null);
        for (const [hash,{words,sources}] of examples) {
            if (!ids.has(hash)) {
                ids.set(hash,registry.length);
                registry.push(hash);
            }
            const id = ids.get(hash);
            const group = [...sources.values()];
            references[id] = group.length===1 ? group[0] : group;
            for (const key of words) {
                if (!postings.has(key)) postings.set(key,[]);
                postings.get(key).push(id);
            }
        }
        // Reserve IDs before emitting references. Deleted sentences leave their slots available only to themselves.
        write(registryFile,JSON.stringify(registry,null,2)+"\n");
        write(lexicalFile,JSON.stringify({version:tokenVersion,records:located})+"\n");
        write(path.join(dir,"project-senses.json"),JSON.stringify(Object.fromEntries([...meanings].filter(([key])=>postings.has(key))))+"\n");
        const shards = Array.from({length:shardCounts.examples},()=>Object.create(null));
        for (const key of [...postings.keys()].sort()) {
            // A new reference can encounter an old sentence earlier without changing that sentence's order.
            const list = postings.get(key).sort((a,b)=>a-b);
            shards[exampleBucket(key)][key] = list.map((id,i)=>i ? id-list[i-1] : id);
        }
        shards.forEach((rows,i)=>write(path.join(dir,"words-"+i+".js"),pack(rows)));
        writeDictionaryShards(dir,exampleBucket,shardCounts.examples);
        for (let i=0;i<references.length;i+=1024)
            write(path.join(dir,"sentences-"+(i/1024)+".js"),pack(references.slice(i,i+1024)));
        const count = Math.ceil(references.length/1024);
        for (const file of readdirSync(dir)) {
            const match = /^sentences-(\d+)\.js$/.exec(file);
            if (match && Number(match[1])>=count) unlinkSync(path.join(dir,file));
        }
        console.log(examples.size+" distinct English examples, "+postings.size+" attested spellings");
        return [...postings.keys()].filter(word=>!spanishFragments.has(word)).sort();
    }
    return {game,passage,definition,finish};
}
