"use strict";

const gameExamples = (() => {
    const revision = "932ac7cd076d67017eab4272c4fa7429243da638";
    const base = "https://raw.githubusercontent.com/psviethoa/gta6-text-lang/" + revision + "/";
    const here = new URL(".", document.currentScript.src);
    const local = location.protocol === "file:" || ["localhost", "127.0.0.1", "[::1]"].includes(location.hostname);
    const sourceChunkBytes = 65536;
    const packs = new Map();
    const pending = new Map();
    const waiting = [];
    let requests = 0;
    let persistent;

    function shard(path) { return dailyWords.loadShard(new URL(path,here)); }

    function pack(path) {
        if (!packs.has(path)) {
            packs.set(path, new Promise((resolve, reject) => {
                const script = document.createElement("script");
                script.src = new URL(path, here);
                script.onload = () => {
                    const records = path === "local-game-examples.js" ? localGameExamples : script.records;
                    script.remove();
                    resolve(records);
                };
                script.onerror = () => { script.remove(); reject(Error("无法读取数据分片")); };
                document.head.append(script);
            }).catch(error => { packs.delete(path); throw error; }));
        }
        return packs.get(path);
    }

    async function fetchRecord(url, id, offset, size) {
        const response = await fetch(url, {
            headers: {Range: "bytes=" + offset + "-" + (offset + size - 1)},
            signal: AbortSignal.timeout(15000)
        });
        if (response.status !== 206) {
            await response.body?.cancel();
            throw Error("分段读取不可用");
        }
        const fields = (await response.text()).replace(/[\r\n]+$/, "").split("\t");
        if (fields[0] !== id || fields.length < 8) throw Error("原始记录不匹配");
        let text = fields.slice(6, -1).join("\t");
        if (text.startsWith('"') && text.endsWith('"')) text = text.slice(1, -1).replaceAll('""', '"');
        return text.replace(/~[^~]+~|<[^>]+>|\\[nrt]/g, " ").replace(/\s+/g, " ").trim();
    }

    async function cachedRecord(url, id, offset, size) {
        let cache;
        try {
            persistent ??= window.caches?.open("gta-vi-source-" + revision);
            cache = await persistent;
            const saved = await cache?.match(url);
            if (saved?.headers.get("x-record-id") === id) return await saved.text();
        } catch { /* Browser storage may be unavailable. */ }
        if (requests >= 8) await new Promise(resolve => waiting.push(resolve));
        else requests++;
        let text;
        try { text = await fetchRecord(url, id, offset, size); }
        finally {
            if (waiting.length) waiting.shift()();
            else requests--;
        }
        try { await cache?.put(url, new Response(text, {headers: {"x-record-id": id}})); }
        catch { /* The in-memory copy is sufficient for this visit. */ }
        return text;
    }

    function read(lang, id, offset, size) {
        const url = base + lang + ".tsv?row=" + offset;
        if (!pending.has(url)) {
            pending.set(url, cachedRecord(url, id, offset, size).catch(error => { pending.delete(url); throw error; }));
        }
        return pending.get(url);
    }

    function decodeOffsets(encoded, count) {
        const bytes = atob(encoded);
        const offsets = new Uint32Array(count);
        let index = 0, offset = 0, shift = 0;
        for (let i = 0; i < bytes.length; i++) {
            const byte = bytes.charCodeAt(i);
            offset += (byte & 127) * 2 ** shift;
            if (byte & 128) shift += 7;
            else {
                offsets[index++] = offset;
                shift = 0;
            }
        }
        if (index !== count || shift) throw Error("出处数量与索引不符");
        return offsets;
    }

    async function chineseRecord(id, offset, size) {
        const simplified = await shard("simplified-lines.js");
        return simplified[id] ?? read("zh-CN", id, offset, size);
    }

    async function occurrences(row) {
        const [word, , counts] = row;
        let bucket = 0;
        for (const letter of word) bucket = (bucket * 31 + letter.charCodeAt(0)) % 256;
        const records = await shard("occurrences/" + bucket + ".js");
        return records[word].map((encoded, i) => decodeOffsets(encoded, counts[i]));
    }

    function sourceChunk(offset) {
        return Math.floor(offset/sourceChunkBytes)+".js";
    }

    function localSource(offset) {
        const path = "local-source/chunks/"+sourceChunk(offset);
        return shard(path).catch(()=>pack(path)).catch(()=>legacySource(offset));
    }

    function legacySource(offset) {
        return pack("local-source/"+Math.floor(offset/1048576)+".js")
            .catch(()=>null);
    }

    async function evidence(offset, channel) {
        const [index, privateCopy] = await Promise.all([shard("source-index/chunks/"+sourceChunk(offset)),
            local ? localSource(offset) : null]);
        const [id, size, kind, zo, zs, supplement] = index[offset];
        if (kind !== channel) throw Error("出处分类不匹配");
        const saved = privateCopy?.[offset];
        const [en, zh] = saved?.[0] === id ? saved.slice(1) : await Promise.all([
            read("en-US", id, offset, size), chineseRecord(id, zo, zs)
        ]);
        return {id, en, zh, supplement};
    }

    async function pair(word, ref) {
        const [id, en, enSize, zh, zhSize] = ref;
        if (local) {
            const records = await localSource(en);
            if (records?.[en]?.[0] === id) return records[en].slice(1);
            const saved = await pack("local-game-examples.js").catch(()=>null);
            if (saved && Object.hasOwn(saved,word) && saved[word][0] === id) return saved[word].slice(1);
            const legacy = await legacySource(en);
            if (legacy?.[en]?.[0] === id) return legacy[en].slice(1);
        }
        return Promise.all([read("en-US", id, en, enSize), chineseRecord(id, zh, zhSize)]);
    }
    async function standalone(word) {
        const index = await shard("standalone.js");
        const refs = Object.hasOwn(index, word) ? index[word] : [];
        return Promise.all(refs.map(([offset, channel]) => evidence(offset, channel)));
    }
    return {occurrences, evidence, pair, standalone};
})();
