// Check published rank blocks and filters against the original full-catalogue predicates.
import assert from "node:assert/strict";

// Unique, valid postings plus the source occurrence count prove both directions of coverage.
function verifyText(items,words,stride,parse) {
    const fields=items.map(row=>[words.key(row.word),row.gloss.toLowerCase()]);
    let wantedSingles=0,wantedPairs=0,singles=0,pairs=0;
    for (const [word,gloss] of fields) {
        wantedSingles+=new Set((word+gloss).split("")).size;
        wantedPairs+=Math.max(0,word.length-1)+Math.max(0,gloss.length-1);
        assert.ok(word.length+gloss.length+1<stride);
    }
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
                if (gram.length===1) {
                    assert.ok(fields[pos].some(text=>text.includes(gram)),gram);
                    singles++;
                } else {
                    const [word,gloss]=fields[Math.floor(pos/stride)],offset=pos%stride;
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

export async function verifyBookIndex({scope,items,front,words,open,read,globalRanks}) {
    const parse = file=>JSON.parse(read("../"+file).slice("document.currentScript.records = ".length).trim().slice(0,-1));
    const cache=new Map();
    const load=async file=>{
        if (!cache.has(file)) cache.set(file,parse(file));
        return cache.get(file);
    };
    const reader=open(scope,front,load);
    if (scope==="games") verifyText(items,words,front.stride,parse);
    const compact=row=>[row.word,row.ipa,row.gloss,row.count,row.rating,row.members.map(m=>m.id)];
    for (let start=0;start<items.length;start+=front.pageSize) {
        const rows=start ? parse(front.dir+start/front.pageSize+".js") : front.rows;
        assert.equal(JSON.stringify(rows),JSON.stringify(items.slice(start,start+front.pageSize).map(compact)),scope+" block "+start);
    }
    if (scope!=="games") assert.equal(JSON.stringify(parse(front.dir+"ranks.js")),JSON.stringify(items.map(row=>globalRanks.get(row.spelling))));
    const state={query:"",type:"",scene:"",channel:"",page:0,pageSize:35};
    // This reference intentionally scans every row, matching the pre-index behaviour.
    function reference(s) {
        const q=words.key(s.query);
        return items.filter(row=>(!s.scene || (s.scene==="场景选录" ? row.scenes.length : row.scenes.some(x=>x.scene===s.scene)))
            && (!s.channel || row.members.some(m=>scope==="games" ? words.gameOwner(m.id)===s.channel : m.mask & Number(s.channel)))
            && (!s.type || (s.type==="phrase" ? row.word.includes(" ") : row.registered || /俚语|口语|粗俗|委婉语|反讽/.test(row.gloss)))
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
            assert.equal(JSON.stringify(result.rows.map(row=>row[0])),JSON.stringify(expected.slice(start,start+35).map(row=>row.word)),scope+" page "+page);
        }
    }
}
