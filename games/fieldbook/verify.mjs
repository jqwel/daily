// Validate published, offline payloads and their evidence without downloading the games.
import assert from "node:assert/strict";
import {existsSync, readFileSync, readdirSync} from "node:fs";
import vm from "node:vm";

const root = new URL("../",import.meta.url);
const read = url => readFileSync(url,"utf8");
const words = vm.runInNewContext(read(new URL("../shared/words.js",root))+"\ndailyWords");
const ui = vm.runInNewContext(read(new URL("fieldbook/lexicon-ui.js",root))+"\ngameLexiconUI");
const contains = (s,word) => ui.pattern(words.spelling(word)).test(s.normalize("NFKC"));
assert.ok(contains("D-d-don't--n-not sure.", "d-d-don't"));
assert.ok(contains("D-d-don't--n-not sure.", "n-not"));
assert.ok(!contains("D-d-don't--n-not sure.", "d-d-don"));
assert.ok(contains("*Slumming* it", "slumming it"));
assert.ok(contains("a *good* egg", "a good egg"));
assert.ok(!contains("slumming**** it", "slumming it"));
assert.ok(contains("'Doorgunner Megamix' will be good party material.", "doorgunner"));
assert.ok(contains("'Doorgunner Megamix' will be good party material.", "megamix"));
assert.ok(!contains("I heard 'em talking.", "em"));
assert.ok(contains("interested in 'pissing competitions,' as you know", "pissing"));
assert.ok(contains("you mean 'marred by extreme dysfunction,' then yes", "marred"));
assert.ok(contains("99,999,999.9th?", "99,999,999.9th"));
assert.ok(!contains("99,999,999.9th?", "9th"));
for (const id of ["cyberpunk-2077","the-sims","disco-elysium"]) {
    const dir = new URL(id+"/",root);
    const context = vm.createContext({gameEvidence:{}});
    const load = (file,expression) => vm.runInContext(read(new URL(file,dir))+"\n"+expression,context);
    const entries = load("data.js","gameEntries"), ids = load("source-ids.js","gameSourceIds");
    const notes = existsSync(new URL("translation-notes.js",dir)) ? load("translation-notes.js","gameTranslationNotes") : {};
    const reviewed = JSON.parse(read(new URL("reviewed.json",dir)));
    const packs = id === "the-sims" ? load("pack-sources.js","simsExpansions") : null;
    const sourcesWithPack = packs && new Set([...Object.keys(packs.keys),...Object.keys(packs.contexts)]);
    if (packs) {
        assert.ok(ids.every(key=>/^0x[A-F0-9]{8}$/.test(key)),"Unexpected Sims edition");
        assert.deepEqual(new Set(packs.files.map(f=>f.split("/")[0])),new Set(Object.keys(packs.packs)));
        for (const paths of Object.values(packs.keys)) assert.ok(paths.every(i=>packs.files[i]));
    }
    const siteTranslations = new Map();
    const translatedSources = new Map();
    for (const item of reviewed) for (const [key,zh] of Object.entries(item.refs)) {
        if (!zh) continue;
        if (siteTranslations.has(key)) assert.equal(siteTranslations.get(key),zh,id+" conflicting translation "+key);
        siteTranslations.set(key,zh);
    }
    const byWord = new Map(entries.map(row=>[words.spelling(row[0]),row]));
    if (packs) {
        for (const [path,fields] of packs.cast) {
            for (const [key,display] of Object.values(fields)) {
                const row = byWord.get(words.spelling(display));
                assert.ok(row?.[6].some(([rid,en])=>rid===key && en===display),
                    id+" missing localized character field "+display+" in "+path);
            }
        }
    }
    assert.equal(byWord.size, entries.length,"Duplicate spelling in " + id);
    assert.equal(new Set(ids).size, ids.length,"Duplicate source locator in " + id);
    const names = readdirSync(new URL("evidence/",dir)).filter(name=>/^\d+\.js$/.test(name));
    assert.equal(names.length,Math.ceil(entries.length/128),"Stale evidence shard");
    for (const name of names) load("evidence/"+name,"");
    const loc = new Map(ids.map((s,i)=>[s,i])), used = new Set();
    let previous = Infinity, links = 0, occurrences = 0;
    const hz = /\p{Script=Han}/u, ratings = words.frequencyScale(entries.map(row=>row[4]));
    entries.forEach(([word,ipa,gloss,example,count,scene,samples,mask],index)=>{
        const msg = id+" · "+word;
        assert.ok(ipa && !/ɹ|undefined/.test(ipa) && hz.test(gloss),msg+" reading/gloss");
        assert.ok(contains(example[0],word) && hz.test(example[1]),msg+" bilingual example");
        if (example[2] === "source") {
            const corrections = samples.filter(([rid,en])=>en===example[0] && notes[rid]?.[0]==="本站校译");
            if (corrections.length) {
                assert.ok(corrections.some(([rid])=>example[1]===notes[rid][1]),msg+" revised example translation");
            }
        }
        if (Array.isArray(example[2])) assert.ok(example[2][0] > 0,msg+" example source");
        assert.ok(Number.isSafeInteger(count) && count > 0 && count <= previous,msg+" frequency");
        previous=count;
        const deltas=context.gameEvidence[Math.floor(index/128)][word];
        let position=0;
        const indices=deltas.map((d,i)=>{
            assert.ok(Number.isInteger(d) && (i === 0 ? d>=0 : d>0),msg+" invalid delta");
            position+=d;
            assert.ok(position<ids.length,msg+" invalid locator");
            used.add(position);
            return position;
        });
        assert.ok(indices.length && indices.length<=count,msg+" unique record count");
        if (packs) assert.equal(mask,indices.reduce((bits,i)=>bits | (sourcesWithPack.has(ids[i]) ? 2 : 1),0),msg+" DLC filter");
        const indexed = new Set(indices);
        for (const [key,en,zh,,official] of samples) {
            assert.ok(indexed.has(loc.get(key)) && contains(en,word),msg+" source spelling");
            assert.ok(hz.test(zh) || hz.test(notes[key]?.[1]),msg+" source translation");
            if (official !== true && siteTranslations.has(key)) {
                assert.equal(zh,siteTranslations.get(key),msg+" reviewed translation");
                assert.equal(official,false,msg+" translation credit");
                if (translatedSources.has(key)) assert.equal(en,translatedSources.get(key),msg+" English source for shared translation");
                translatedSources.set(key,en);
            }
        }
        assert.ok(ratings(count)>=1 && ratings(count)<=50,msg+" rating");
        links+=indices.length; occurrences+=count;
    });
    assert.equal(ratings(entries[0][4]),50);
    assert.equal(ratings(entries.at(-1)[4]),1);
    for (const item of reviewed) {
        const row=byWord.get(words.spelling(item.word));assert.ok(row,item.word);
        for(const key of Object.keys(item.refs))assert.ok(row[6].some(s=>s[0]===key),item.word);
    }
    console.log(id, entries.length+" entries,", used.size+" source records,", links+" links,", occurrences+" occurrences");
}
