// Check published rank blocks and filters against the original full-catalogue predicates.
import {gameTags} from "./word-model.mjs";
import assert from "node:assert/strict";
import {searchDigest} from "./build-book-indexes.mjs";

// Unique, valid postings plus the source occurrence count prove both directions of coverage.
function verifyText(items,words,front,order,parse,baseline) {
    const {stride}=front;
    const fields=new Map(),updates=[];
    let wantedSingles=0,wantedPairs=0,singles=0,pairs=0;
    for (const [rank,row] of items.entries()) {
        const id=order[rank], word=words.key(row.word), gloss=row.gloss.toLowerCase();
        if (baseline[id]!==searchDigest(word,gloss)) {
            updates.push([id,word,gloss]);
            continue;
        }
        fields.set(id,[word,gloss]);
        wantedSingles+=new Set((word+gloss).split("")).size;
        wantedPairs+=Math.max(0,word.length-1)+Math.max(0,gloss.length-1);
    }
    assert.equal(Boolean(front.searchUpdates),updates.length>0);
    if (front.searchUpdates) assert.deepEqual(parse(front.searchUpdates),updates.sort(([a],[b])=>a-b));
    for (let i=0;i<256;i++) {
        for (const [gram,encoded] of Object.entries(parse("shared/game-titles/text/"+i+".js"))) {
            assert.equal(words.gameBucket(gram),i);
            assert.ok(gram.length===1 || gram.length===2);
            let pos=0,delta=0,scale=1,first=true;
            for (const byte of Buffer.from(encoded,"base64")) {
                delta+=(byte%128)*scale;
                if (byte>=128) {scale*=128;continue;}
                assert.ok(first || delta>0);
                first=false; pos+=delta; delta=0; scale=1;
                const id=gram.length===1 ? pos : Math.floor(pos/stride);
                // The immutable base may contain older values for changed or removed words.
                if (!fields.has(id)) continue;
                if (gram.length===1) {
                    assert.ok(fields.get(pos)?.some(text=>text.includes(gram)),gram);
                    singles++;
                } else {
                    const [word,gloss]=fields.get(Math.floor(pos/stride)),offset=pos%stride;
                    assert.equal(offset<word.length ? word.slice(offset,offset+2) : gloss.slice(offset-word.length-1,offset-word.length+1),gram);
                    pairs++;
                }
            }
            assert.equal(scale,1);
        }
    }
    assert.equal(singles,wantedSingles);
    assert.equal(pairs,wantedPairs);
}

function verifyOrder(encoded,total) {
    const ids=[];
    let id=0,delta=0,scale=1;
    for (const byte of Buffer.from(encoded,"base64")) {
        delta+=(byte%128)*scale;
        if (byte>=128) {scale*=128;continue;}
        id+=delta%2 ? -(delta+1)/2 : delta/2;
        assert.ok(Number.isSafeInteger(id) && id>=0);
        ids.push(id); delta=0; scale=1;
    }
    assert.equal(scale,1);
    assert.equal(ids.length,total);
    assert.equal(new Set(ids).size,total);
    return ids;
}

export async function verifyBookIndex({scope,items,front,words,open,read,globalIDs}) {
    const parse = file=>JSON.parse(read("../"+file.split("?")[0]).slice("document.currentScript.records = ".length).trim().slice(0,-1));
    const cache=new Map();
    const load=async file=>{
        if (!cache.has(file)) cache.set(file,parse(file));
        return cache.get(file);
    };
    const reader=open(scope,front,load);
    const order=verifyOrder(parse(front.dir+front.order),items.length);
    if (scope==="games") {
        verifyText(items,words,front,order,parse,JSON.parse(read("game-titles/text-baseline.json")));
        const metadata=parse("shared/game-titles/meaning-index.js");
        const exact={};
        for (const [i,row] of items.entries()) {
            for (const [,sense] of row.senses) if (/^\p{Script=Han}+$/u.test(sense)) (exact[sense]??=[]).push(i);
        }
        assert.deepEqual(metadata.exact,exact);
        for (const query of ["水","银行","铜","游戏","水的","办公室","翻译","龘龘龘"]) {
            const actual=await reader.meanings(query,()=>true);
            const expected=new Map();
            for (const item of items) for (const [,sense] of item.senses) {
                if (sense===query) { expected.set(item.spelling,0); break; }
                if (sense.includes(query)) expected.set(item.spelling,3);
            }
            assert.deepEqual(structuredClone([...actual]),[...expected],query);
        }
        assert.equal((await reader.meanings("水",()=>false)).size,0);
    }
    const compact=row=>[row.word,row.ipa,row.gloss,row.count,row.rating,row.members.map(m=>m.id)];
    assert.equal(JSON.stringify(front.rows),JSON.stringify(items.slice(0,front.pageSize).map(compact)),scope+" first page");
    for (const [rank,id] of order.entries()) {
        const rows=await load(front.dir+Math.floor(id/front.pageSize)+".js");
        const stored=rows[id%front.pageSize];
        const expected=compact(items[rank]);
        assert.equal(JSON.stringify(stored.map((value,i)=>i===4 ? expected[i] : value)),JSON.stringify(expected),scope+" stable slot "+id);
    }
    if (scope!=="games") assert.deepEqual(verifyOrder(parse(front.dir+front.globalOrder),items.length),Array.from(items,row=>globalIDs.get(row.spelling)));
    const state={query:"",type:"",scene:"",channel:"",page:0,pageSize:35};
    // This reference intentionally scans every row, matching the pre-index behaviour.
    function reference(s) {
        const q=words.key(s.query);
        return items.filter(row=>(!s.scene || (s.scene==="场景选录" ? row.scenes.length : row.scenes.some(x=>x.scene===s.scene)))
            && (!s.channel || row.members.some(m=>scope==="games" ? words.gameOwner(m.id)===s.channel : m.mask & Number(s.channel)))
            && (!s.type || (s.type==="phrase" ? row.word.includes(" ") : gameTags.hasRegister(row.spelling)))
            && (!q || words.key(row.word).includes(q) || row.gloss.toLowerCase().includes(q)));
    }
    const channels=Object.keys(parse(front.dir+"channel.js"));
    const cases=[...front.scenes.map(scene=>({scene})),{scene:"场景选录"},...channels.map(channel=>({channel})),
        {type:"register"},{type:"phrase"},...["a","水","水的","water","ate","aaaa","pick up","’em","Café","-","🌙","【","to the","not-in-any-dictionary-xyz"].map(query=>({query})),
        {query:"a",type:"phrase",channel:channels[0]}, {query:"水",scene:"场景选录"}, {scene:"missing"},{channel:"missing"}];
    for (const partial of cases) {
        const s={...state,...partial}, expected=reference(s);
        for (const page of new Set([0,Math.floor(expected.length/70),Math.floor(expected.length/35)+1])) {
            const result=await reader.page({...s,page});
            assert.equal(result.length,expected.length,scope+" "+JSON.stringify(s));
            const start=Math.min(page,Math.max(0,Math.ceil(expected.length/35)-1))*35;
            assert.equal(JSON.stringify(result.rows),JSON.stringify(expected.slice(start,start+35).map(compact)),scope+" page "+page);
        }
    }
    return new Map(items.map((row,rank)=>[row.spelling,order[rank]]));
}
