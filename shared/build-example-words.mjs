import {createHash} from "node:crypto";
import {existsSync, mkdirSync, readdirSync, readFileSync, unlinkSync} from "node:fs";
import {writeGeneratedText} from "./write-generated-text.mjs";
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

export function sentenceKey(english) {
    const text = english.normalize("NFC").trim().replace(/\s+/gu," ");
    return createHash("sha256").update(text).digest("hex");
}

export function exampleVocabulary(root, bucket, localPairs) {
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
    function game(key,position,owners,sample) {
        const [label,en,,credit,ref] = sample;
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
        const identity = JSON.stringify([owners,label,en,sample[2],credit,ref?.[1][0],ref?.[2],sample[5],sample[6]]);
        index(sentence,tokens,identity,[key,position]);
    }
    function passage(title,en,zh,url) {
        if (!en || !zh) throw Error("Incomplete bilingual example: "+title);
        const reference = [title,en,zh,url];
        index(sentenceKey(en),sentenceWords(en),JSON.stringify(reference),reference);
    }
    function finish() {
        const references = [];
        for (const {words,sources} of examples.values()) {
            const id = references.length;
            const group = [...sources.values()];
            references.push(group.length===1 ? group[0] : group);
            for (const key of words) {
                if (!postings.has(key)) postings.set(key,[]);
                postings.get(key).push(id);
            }
        }
        write(lexicalFile,JSON.stringify({version:tokenVersion,records:located})+"\n");
        write(path.join(dir,"project-senses.json"),JSON.stringify(Object.fromEntries([...meanings].filter(([key])=>postings.has(key))))+"\n");
        const shards = Array.from({length:256},()=>Object.create(null));
        for (const [key,list] of postings) {
            shards[bucket(key)][key] = list.map((id,i)=>i ? id-list[i-1] : id);
        }
        for (let i=0;i<256;i++) write(path.join(dir,"words-"+i+".js"),pack(shards[i]));
        for (let i=0;i<references.length;i+=1024)
            write(path.join(dir,"sentences-"+(i/1024)+".js"),pack(references.slice(i,i+1024)));
        const count = Math.ceil(references.length/1024);
        for (const file of readdirSync(dir)) {
            const match = /^sentences-(\d+)\.js$/.exec(file);
            if (match && Number(match[1])>=count) unlinkSync(path.join(dir,file));
        }
        console.log(references.length+" distinct English examples, "+postings.size+" attested spellings");
        return [...postings.keys()].filter(word=>!spanishFragments.has(word)).sort();
    }
    return {game,passage,definition,finish};
}
