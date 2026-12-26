"use strict";

const gameSources = (() => {
    const loads = new Map();
    function once(key, read) {
        if (!loads.has(key)) loads.set(key, read().catch(error => { loads.delete(key); throw error; }));
        return loads.get(key);
    }
    async function script(path, readRecords = false) {
        const records = await dailyWords.loadShard(new URL(path,document.baseURI));
        if (readRecords && records == null) throw Error("出处分片格式无效");
        return records;
    }
    async function ids(word,project=gameBook.id,size=gameBook.sourceIdPageSize) {
        const shard=dailyWords.rawBucket(word,256);
        const here=new URL("games/"+project+"/",dailyWords.root);
        const records=await script(new URL("evidence/"+shard+".js",here),true);
        let position = 0;
        const positions = (typeof evidencePositions==="function" && evidencePositions(records[word]))
            || records[word].map(delta => position += delta);
        const pages = [...new Set(positions.map(i=>Math.floor(i/size)))];
        const decoded = new Map(await Promise.all(pages.map(async page=>[page,await once(project+":source-id-page:"+page,async()=>{
            const pack = await script(new URL("source-packs/ids-"+page+".js",here),true);
            if (Array.isArray(pack)) return pack;
            const bytes = Uint8Array.from(atob(pack),ch=>ch.charCodeAt(0));
            return new DataView(bytes.buffer);
        })])));
        return positions.map(i=>{
            const page = decoded.get(Math.floor(i/size));
            const offset = i%size;
            if (Array.isArray(page)) return page[offset];
            const id = page.getUint32(offset*4);
            return "0x"+id.toString(16).toUpperCase().padStart(8,"0");
        });
    }
    // 构建与浏览器共用定位顺序，完整例句排在节选和其余原文前面。
    function orderedIds(ids,samples) {
        const saved = new Map(samples.map(sample=>[sample[0],sample]));
        const present=new Set(ids);
        if ([...saved.keys()].some(key=>!present.has(key))) throw Error("出处版本不匹配");
        const complete=samples.filter(row=>!row[5]).map(row=>row[0]);
        return {saved,complete:complete.length,ids:[...complete,...samples.filter(row=>row[5]).map(row=>row[0]),
            ...ids.filter(id=>!saved.has(id))]};
    }
    function translationLabel([id,,,,origin]) {
        if (id.startsWith("planner:")) return "官方配点器简中";
        if (origin === true) return "游戏简中";
        return origin === "machine" ? "本站机译" : origin === "excerpt" ? "本站节译" : "本站译文";
    }
    function translation(record,note) {
        const zh = record[2];
        const quoted = zh && /[\p{L}\p{N}]/u.test(zh) && (record[4] === true || !note);
        return {zh:quoted ? zh : "",label:translationLabel(record),note:note || null};
    }
    function translationNote(notes, record) {
        return notes[JSON.stringify([String(record[0]), record[1]])] ?? notes[record[0]];
    }
    return {ids, orderedIds, once, script, translation, translationNote, translationLabel};
})();
