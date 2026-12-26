"use strict";

const gameExamples = (() => {
    const here = new URL(document.currentScript.src.includes("/hashed/") ? "../" : ".", document.currentScript.src);
    const sourceChunkBytes = 65536;
    function shard(path) { return dailyWords.loadShard(new URL(path,here)); }

    function decodeOffsets(encoded, count) {
        const bytes = atob(encoded);
        if (typeof sourceOffsets==="function") {
            const decoded=sourceOffsets(bytes,count);
            if (decoded) return decoded;
        }
        const offsets = new Uint32Array(count);
        let index = 0, offset = 0, shift = 0;
        for (let i = 0; i < bytes.length; i++) {
            const byte = bytes.charCodeAt(i);
            if (shift===28 && byte>15) throw Error("出处偏移越界");
            offset += (byte & 127) * 2 ** shift;
            if (offset>0xffffffff) throw Error("出处偏移越界");
            if (byte & 128) shift += 7;
            else {
                offsets[index++] = offset;
                shift = 0;
            }
        }
        if (index !== count || shift) throw Error("出处数量与索引不符");
        return offsets;
    }

    async function occurrences(row,hot) {
        const [word, , counts] = row;
        const bucket = dailyWords.rawBucket(word,256);
        const records = typeof hot === "string"
            ? await dailyWords.load(new URL("occurrences/hashed/"+hot,here))
            : await shard("occurrences/" + bucket + ".js");
        return records[word].map((encoded, i) => decodeOffsets(encoded, counts[i]));
    }

    async function source(offset) {
        const page = Math.floor(offset/sourceChunkBytes);
        if (dailyWords.textPack) return (await dailyWords.textPack("gta-"+page))[offset];
        // 旧版离线核对器直接访问本机输入。
        const [index,local] = await Promise.all([shard("source-index/chunks/"+page+".js"),
            shard("local-source/chunks/"+page+".js")]);
        const [id,,kind,,,note] = index[offset];
        if (local[offset]?.[0]!==id) throw Error("原文版本不符");
        return [...local[offset],kind,note];
    }
    async function evidence(offset,channel) {
        const [id,en,zh,kind,supplement] = await source(offset);
        if (kind!==channel) throw Error("出处分类不匹配");
        return {id,en,zh,supplement};
    }
    async function pair(word,[id,offset]) {
        const [key,en,zh] = await source(offset);
        if (key!==id) throw Error("例句版本不符 "+word);
        return [en,zh];
    }
    async function standalone(word) {
        const index = await shard("standalone.js");
        const refs = Object.hasOwn(index, word) ? index[word] : [];
        return Promise.all(refs.map(([offset, channel]) => evidence(offset, channel)));
    }
    return {occurrences, decodeOffsets, evidence, pair, standalone};
})();
