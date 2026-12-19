// 用续做时的原始适配器检查三作在当前发布版本中的投影，不固定完成数量。
import assert from "node:assert/strict";
import {shards as store} from "./shard-store.mjs";
import vm from "node:vm";
import {parseAssignment} from "./word-review-sources.mjs";
import {inactive} from "./game-projects.mjs";
import {spelling,definitionBucket} from "./words.js";

const read = url => store.text(new URL(url,import.meta.url));
const pack = file => parseAssignment(read(file)).value;
const document = {currentScript:{}};
vm.runInNewContext(read("lookup-global.js"),{document});
const globalGames = new Set(document.currentScript.records.filter(([id])=>id==="games")
    .flatMap(([,rows])=>rows.map(([word])=>spelling(word))));
const pool = scope => new Set(pack("game-titles/pools/"+scope+".js").map(spelling));
const all = pool("games");
const shards = new Map();
for (const game of ["date-everything","watch-dogs-legion"]) {
    if (inactive(game)) continue;
    const dir = "../games/"+game+"/";
    const provider = await import(dir+"lookup-collection.mjs");
    const {id,words} = provider.default((file,expr)=>vm.runInNewContext(read(dir+file)+"\n"+expr));
    assert.equal(id,game);
    const local = pool(id);
    const catalogue = new Map(packScope(id).map(row=>[spelling(row[0]),row.at(-1).count]));
    assert.equal(words.length,local.size);
    assert.equal(words.length,catalogue.size);
    for (const {word,count,definition} of words) {
        const key = spelling(word);
        assert.ok(local.delete(key) && all.has(key) && globalGames.has(key),id+" / "+key);
        assert.equal(catalogue.get(key),count,key);
        const bucket = definitionBucket(key);
        if (!shards.has(bucket)) shards.set(bucket,pack("game-words/"+bucket+".js"));
        const [readings,examples,,evidence,metadata] = shards.get(bucket)[key];
        const [position,size,location] = metadata[id];
        assert.equal(size,definition.sourceCount,key);
        assert.deepEqual(location,definition.sourceLocations,key);
        for (const ipa of definition.ipa.split(", ").filter(Boolean)) assert.ok(readings.includes(ipa),key);
        assert.deepEqual(examples[position][1],structuredClone(definition.examples[definition.primary ?? 0]),key);
        if (definition.evidence) assert.deepEqual(evidence[id].map(row=>row[0]),definition.evidence.map(row=>row[0]),key);
    }
    console.log(id,words.length,"条，词池、例句、音标、词频、出处定位一致");
}

function packScope(id) {
    const document = {currentScript:{}};
    vm.runInNewContext(read("lookup-scopes/"+id+".js"),{document});
    return document.currentScript.records;
}
