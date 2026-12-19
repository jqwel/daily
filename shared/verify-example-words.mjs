// Verify both directions: each source token has a posting and each posting resolves to that source.
import {reportTarget,tsvRow} from "./report-target.mjs";
import assert from "node:assert/strict";
import {parseAssignment} from "./word-review-sources.mjs";
import {libraryData} from "./library-data.mjs";
import {shards} from "./shard-store.mjs";
import {appendFileSync,existsSync,mkdirSync} from "node:fs";
import {decodeSentenceIds,sentenceKey, sentenceWords, spanishFragments,tokenizeBatch} from "./build-example-words.mjs";
import {native} from "./native.mjs";
import {shardCounts,definitionBucket,exampleBucket} from "./words.js";

const saveReport=reportTarget(process.argv.slice(2));
const root=new URL("../",import.meta.url), dir="shared/example-words/";
const read=file=>shards.text(new URL(file,root));
const js=file=>parseAssignment(read(file)).value;
const keys=values=>[...values].sort();
assert.equal(sentenceKey(" A cafe\u0301.\n"),sentenceKey("A  café."));
assert.notEqual(sentenceKey("Polish!"),sentenceKey("polish!"));
assert.notEqual(sentenceKey("Wait."),sentenceKey("Wait?"));
assert.deepEqual(keys(sentenceWords("99,999,999.9th? The 41st!")),keys(["99,999,999.9th","the","41st"]));
assert.deepEqual(keys(sentenceWords("‘Hello’! I'm goin’ 'round a café in Night‑City with H2O.")),
    keys(["hello","i'm","goin'","goin","'round","a","café","in","night-city","night","city","with","h2o"]));
assert.deepEqual(keys(sentenceWords("The {0.SimName} said 'look' twice; the URL is https://test.invalid/skip.")),
    keys(["the","said","look","twice","url","is"]));
assert.deepEqual(keys(sentenceWords("…SimFirstName} plays The Sims™ 4 with {M0…")),keys(["plays","the","sims","with"]));
assert.deepEqual(keys(sentenceWords("…M0.man}{F0.woman}")),keys(["man","woman"]));
assert.deepEqual(keys(sentenceWords("{0.SimName} says {M0.he’ll}{F0.she’ll} go")),keys(["says","he'll","she'll","go"]));
assert.deepEqual(keys(sentenceWords("Meet [NEWRECRUIT.FIRST_NAME] [NEWRECRUIT.LAST_NAME] at [LOCATION]. The location is [REDACTED].")),
    keys(["meet","at","the","location","is","redacted"]));
assert.deepEqual(keys(sentenceWords("Find the signal source at [LOCATION].")),keys(["find","the","signal","source","at"]));
assert.deepEqual(keys(sentenceWords("U.S. Ph.D. AT&T C++ C#")),keys(["u.s.","ph.d.","at&t","c++","c#"]));
assert.deepEqual(keys(sentenceWords("'ello! 'single quotes'")),keys(["'ello","single","quotes"]));
assert.deepEqual(keys(sentenceWords("Tag @__Vice-City__ and #ViceCity.")),keys(["tag","@__vice-city__","and","#vicecity"]));
assert.deepEqual(keys(sentenceWords("ViceCity and #ViceCity")),keys(["vicecity","and","#vicecity"]));
const namedSentence="The ingredients in this thermoelectric recipe include carbon nanotubes, polymers and a carbon material called graphene, which is a nanoparticle.";
const wanted="the ingredients in this thermoelectric recipe include carbon nanotubes polymers and a material called graphene which is nanoparticle".split(" ");
assert.deepEqual(keys(sentenceWords(namedSentence)),keys(wanted));

const games=new Map(), gameSources=new Set();
const identity=([owners,[label,en,zh,credit,ref,note,scene]])=>JSON.stringify([owners,label,en,zh,credit,ref?.[1][0],ref?.[2],note,scene]);
const forward=new Map();
for(let bucket=0;bucket<shardCounts.definitions;bucket++) {
    for(const [w,row] of Object.entries(js("shared/game-words/"+bucket+".js"))) {
        assert.equal(definitionBucket(w),bucket,w);
        games.set(w,row);
        for(const record of row[1]) gameSources.add(identity(record));
    }
}
for(let bucket=0;bucket<shardCounts.examples;bucket++) {
    for(const [w,deltas] of Object.entries(js(dir+"words-"+bucket+".js"))) {
        assert.equal(exampleBucket(w),bucket,w);
        let sum=0;
        assert.ok(!forward.has(w)); assert.ok(deltas.length);
        const ids=deltas.map((n,i)=>{assert.ok(Number.isSafeInteger(n) && n>=Number(i>0));return sum+=n;});
        assert.equal(new Set(ids).size,ids.length,w);
        forward.set(w,new Set(ids));
    }
}
const {lookup:lookupRows,games:gameRows}=libraryData();
const index=parseAssignment(lookupRows).value;
const exampleLemmas=new Map(index.examples.map(row=>[row[0],row.at(-1)?.lemma]));
for (const passage of JSON.parse(read("shared/example-passages.json"))) {
    for (const [spelling,lemma] of Object.entries(passage.headwords || {})) {
        assert.ok(exampleLemmas.has(spelling),"Missing attested spelling "+spelling);
        assert.equal((exampleLemmas.get(spelling) || spelling).toLowerCase(),lemma.toLowerCase(),"Missing lookup alias for "+spelling);
    }
}
assert.equal(index.gta.find(([word])=>word==="MPG's")?.at(-1)?.lemma,"MPG");
for (const [project,word,lemma] of [["the-sims","3000th","three thousandth"],["cyberpunk-2077","'Saka","Arasaka"],["disco-elysium","114th","one hundred fourteenth"]]) {
    const metadata=index[project].find(([spelling])=>spelling===word)?.at(-1);
    assert.equal(metadata?.lemma,lemma);
    assert.ok(metadata.count>0 && metadata.rating>0,"Lost frequency data for "+word);
    assert.equal(exampleLemmas.get(word.toLowerCase()),lemma);
}
const catalogue=index.examples.map(([w])=>w);
const lookup=new Set(catalogue);
const gameReadings=new Map(parseAssignment(gameRows).value.map(([word,ipa])=>[word.normalize("NFKC").toLowerCase().replace(/[’‘]/g,"'").replace(/[‐‑]/g,"-"),ipa]));
const supplement=new Map();
for(let bucket=0;bucket<shardCounts.examples;bucket++) for(const [word,row] of Object.entries(js(dir+"dictionary-"+bucket+".js"))) {
    assert.equal(exampleBucket(word),bucket,word);
    assert.ok(lookup.has(word),"Stale dictionary entry: "+word);
    supplement.set(word,row);
}
const pending=new Set(), audit=new Map();
for(const word of catalogue) {
    const row=supplement.get(word),ipa=row?.[0] || gameReadings.get(word);
    assert.ok(ipa && !ipa.includes("ɹ"),"Missing or unexpected pronunciation: "+word);
    if(!gameReadings.has(word) && !row?.[1]) pending.add(word);
}
assert.deepEqual(keys([...forward.keys()].filter(word=>!spanishFragments.has(word))),keys(catalogue));
const localFile="games/gta-vi/lexicon/local-game-examples.js", local=existsSync(new URL(localFile,root)) ? js(localFile) : null;
const {records:offline}=JSON.parse(read(dir+"gta-tokens.json"));
const files=shards.names(new URL(dir,root)).filter(name=>/^sentences-\d+\.js$/.test(name)).sort((a,b)=>parseInt(a.slice(10))-parseInt(b.slice(10)));
const seenSentences=new Set(), thrustOwners=new Set();
let sourceCount=0,pairs=0,quoted=0;
const registry=decodeSentenceIds(read(dir+"sentence-ids.json"));
const texts=new Set();
function checkSource(reference, groupWords, id) {
    let en,zh,terms,source=reference[0],origin=reference[3] || "",isGame=false;
    let hash;
    if(reference.length===2) {
        const [word,key]=reference, row=games.get(word), record=row?.[1][row[5][key]];
        assert.ok(record,JSON.stringify(reference));
        gameSources.delete(identity(record));
        const [owners,sample]=record;
        source=owners.join(",")+" · "+sample[0];
        isGame=sample[0].startsWith("游戏");
        origin=sample[3]?.[0] ? "https://tatoeba.org/en/sentences/show/"+sample[3][0] : word;
        [,en,zh]=sample;
        zh ||= sample[5]?.[1];
        if(sample[4]) {
            const [head,[rid]]=sample[4];
            const cached=offline[rid];
            [hash]=cached;
            terms=new Set(cached[1]);
            if(local) {
                [,en,zh]=local[head];
                origin=rid;
                assert.equal(local[head][0],rid);
                assert.equal(hash,sentenceKey(en),rid);
                assert.deepEqual(keys(terms),keys(sentenceWords(local[head][1])),rid);
            }
        }
        if(sample[3]?.[0]===7349940) {
            assert.equal(en,"Tom started doing squat thrusts in the waiting room.");
            assert.equal(zh,"汤姆开始在候诊室做蹲撑伸腿练习。");
            assert.equal(sample[3][1],"Eccles17");
            assert.ok(forward.get("thrusts").has(id));
            for (const id of owners) thrustOwners.add(id);
        }
    } else [,en,zh]=reference;
    if(!terms) {
        assert.ok(en && zh);terms=sentenceWords(en);
        if(en===namedSentence && reference.length===2) {
            const [word,key]=reference, row=games.get(word);
            const [owners,sample]=row[1][row[5][key]];
            if(owners.includes("the-sims") && sample[3]?.[0]===11142592) {
                assert.match(zh,/石墨烯/);
                for (const w of wanted) assert.ok(forward.get(w)?.has(id),w);
                quoted++;
            }
        }
    }
    if (native && en) texts.add(en);
    for(const token of terms) {
        assert.ok(forward.get(token)?.has(id),token+" missing from sentence "+id);
        if (saveReport && pending.has(token)) {
            const sampleScore = Number(!en)*4 + Number(!isGame)*2 + Number((en || "").length>250);
            if (!audit.has(token) || sampleScore < audit.get(token).score)
                audit.set(token,{score:sampleScore,source,origin,en:en || "",zh:zh || ""});
        }
        groupWords.add(token);
    }
    return hash || sentenceKey(en);
}
for(const file of files) for(const [offset,entry] of js(dir+file).entries()) {
    if (!entry) continue;
    const id=Number(file.slice(10,-3))*1024+offset;
    const refs=Array.isArray(entry[0]) ? entry : [entry];
    const groupWords=new Set();
    const hashes=new Set(refs.map(ref=>checkSource(ref,groupWords,id)));
    assert.equal(hashes.size,1,"Different English sentences grouped at "+sourceCount);
    const [hash]=hashes;
    assert.equal(registry[id],hash,"Stable sentence ID "+id);
    assert.ok(!seenSentences.has(hash),"Duplicate English sentence at "+sourceCount);
    seenSentences.add(hash);
    pairs+=groupWords.size;
    sourceCount++;
}
assert.deepEqual(keys(thrustOwners),keys(["gta","the-sims","disco-elysium"]));
assert.equal(gameSources.size,0,"Every published game example must be accounted for");
assert.equal(pairs,[...forward.values()].reduce((n,refs)=>n+refs.size,0),"Unexpected extra postings");
if (native) {
    const inputs=[...texts];
    const start=performance.now();
    const reference=inputs.map(en=>[...sentenceWords(en)]);
    const split=performance.now();
    const batch=tokenizeBatch(inputs);
    const results=batch.map((tokens,i)=>tokens??[...sentenceWords(inputs[i])]);
    const end=performance.now();
    for (const [i,expected] of reference.entries()) assert.deepEqual(results[i],expected,"例句分词 "+i);
    const sample={sentences:inputs.length,fast:batch.filter(Boolean).length,
        jsMillis:Math.round(split-start),mixedMillis:Math.round(end-split)};
    console.log(JSON.stringify(sample));
    const metrics=new URL(".local-game-inputs/metrics/",root);
    mkdirSync(metrics,{recursive:true});
    appendFileSync(new URL("tokens.jsonl",metrics),JSON.stringify(sample)+"\n");
}
assert.ok(quoted);
for(const w of wanted) assert.ok(forward.has(w),w);
for (const fake of ["simstm","simfirstname","simpronounpossessivedependent"])
    assert.ok(!forward.has(fake),"Interface placeholder published as vocabulary: "+fake);
if (saveReport) {
    assert.equal(audit.size,pending.size);
    const rows=[["词形","命中例句数","示例来源","查询词或出处","英文","中文"]];
    for (const [word,sample] of [...audit].sort(([a],[b])=>forward.get(b).size-forward.get(a).size || a.localeCompare(b,"en")))
        rows.push([word,String(forward.get(word).size),sample.source,sample.origin,sample.en,sample.zh]);
    saveReport(rows.map(tsvRow).join("\n")+"\n");
}
console.log(catalogue.length+" searchable example spellings with a pronunciation; "+pending.size+" pending standalone meanings.");
console.log(sourceCount+" distinct examples, "+forward.size+" spellings, "+pairs+" word–sentence links; 18/18 requested spellings verified.");
