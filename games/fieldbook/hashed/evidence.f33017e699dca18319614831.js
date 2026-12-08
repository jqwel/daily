"use strict";

const gameEvidence = {};
function fieldbookEvidenceBucket(word) {
    let bucket = 0;
    for (const ch of word) bucket = (31*bucket+ch.codePointAt(0)) & 255;
    return bucket;
}
function fieldbookReviewedBucket(book,id) {
    if (book.reviewedLineBucket) return book.reviewedLineBucket(id);
    let hash = 0;
    for (const ch of id) hash = (Math.imul(hash,31)+ch.charCodeAt(0))>>>0;
    return hash%book.reviewedLineShards;
}
function cyberpunkSubtitle(raw = "") {
    if (raw.startsWith("<kiroshi ")) {
        const parts = raw.match(/^<kiroshi l="[^"]*" o=".*?" t="(.*?)" b="(.*?)" a="(.*?)"\s*\/>$/s);
        if (!parts) throw new Error("无法识别此条义眼翻译字幕");
        return parts[2] + parts[1] + parts[3];
    }
    if (raw.startsWith("<mothertongue ")) {
        const parts = raw.match(/^<mothertongue l="[^"]*" m="(.*?)" b="(.*?)" a="(.*?)"\s*\/>$/s);
        if (!parts) throw new Error("无法识别此条多语字幕");
        const text = parts[2].replace(/<Rich\b[^>]*>.*?<\/>/gs, "…") + (parts[1] ? "…" : "") +
            parts[3].replace(/<Rich\b[^>]*>.*?<\/>/gs, "…");
        return /[A-Za-z]/.test(text) ? text : "";
    }
    return raw;
}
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
    async function ids(word) {
        const shard = fieldbookEvidenceBucket(word);
        const size = gameBook.sourceIdPageSize;
        await Promise.all([size ? null : script("source-ids.js"), script("evidence/" + shard + ".js")]);
        let position = 0;
        const positions = gameEvidence[shard][word].map(delta => position += delta);
        if (!size) return positions.map(i=>gameSourceIds[i]);
        const pages = [...new Set(positions.map(i=>Math.floor(i/size)))];
        const decoded = new Map(await Promise.all(pages.map(async page=>[page,await once("source-id-page:"+page,async()=>{
            const pack = await script("source-packs/ids-"+page+".js",true);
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
    async function resource(url, format, integrity) {
        return once(url, async () => {
            const res = await fetch(url, {referrerPolicy:"no-referrer", integrity, signal:AbortSignal.timeout(25000)});
            if (!res.ok) throw new Error("原文暂时无法读取");
            return res[format]();
        });
    }
    function edition(id, location) {
        if (id.startsWith("planner:")) return "CD PROJEKT RED · 2.0 专长体系";
        if (gameBook.id === "cyberpunk-2077") return (location.startsWith("ep1/") ? "往日之影" : "本体") +
            (location.includes("/open_world/") ? " · 开放世界对白" : location.includes("/media/") ? " · 媒体广播" : " · 任务对白");
        if (gameBook.id === "disco-elysium") return location === "说话人及技能" ? "说话人及技能" :
            "角色对白 · " + (location.split(" · ")[1] || "最终剪辑版");
        if (gameBook.id === "the-sims" && typeof simsExpansions !== "undefined") {
            const packs = new Set((simsExpansions.keys[id] || []).map(i=>simsExpansions.files[i].split("/")[0]));
            if (simsExpansions.contexts[id]) packs.add(simsExpansions.contexts[id]);
            return ["The Sims 4 · 1.128.90", ...[...packs].sort().map(p=>simsExpansions.packs[p])].join(" · ");
        }
        return location;
    }
    function link(id) {
        if (id.startsWith("planner:")) return "https://www.cyberpunk.net/zh-cn/build-planner";
        if (gameBook.id === "disco-elysium") {
            if (id.startsWith("actor/")) return gameBook.raw + "#" + id;
            const [conv, line] = id.split("/");
            return "https://fayde.co.uk/dialojue/" + (Number(conv) * 10000 + Number(line));
        }
        const file = typeof simsExpansions !== "undefined" && simsExpansions.keys[id]?.[0];
        if (typeof file === "number") return gameBook.url.replace("/tree/","/blob/") + "/S4S%20Style/" + simsExpansions.files[file];
        return gameBook.url;
    }
    async function lines(ids) {
        const ordinary = ids.filter(id => !id.startsWith("planner:"));
        if (ordinary.length !== ids.length) {
            await script("supplement.js");
            const others = new Map((ordinary.length ? await lines(ordinary) : []).map(r => [r[0],r]));
            return ids.map(id => others.get(id) || gameSupplement[id]);
        }
        if (gameBook.id === "cyberpunk-2077") {
            const source = await resource(gameBook.raw, "json","sha256-WWWNkI/WZTAlfa6xxgCSqrj9WWZDmxDayNHlmKm3jwI=");
            return ids.map(id => {
                const [key, variant] = id.split(":");
                return [id, cyberpunkSubtitle(source[key]?.[variant]?.text?.trim()), "", source[key]?._path || "", false];
            });
        }
        if (gameBook.id === "the-sims") {
            const source = await once("strings", async () => {
                const text = await resource(gameBook.raw, "text","sha256-G/5SaaUk9J1wksvu3DnqzdlPQFdS09nnGjERihwwvBA=");
                return new Map(Array.from(text.matchAll(/^(0x[0-9A-F]{8})\t([\s\S]*?)(?=^0x[0-9A-F]{8}\t|(?![\s\S]))/gm),
                    match => [match[1], match[2].trim()]));
            });
            return ids.map(id => [id, source.get(id)?.replace(/\\[nrt]/g," ").replace(/<[^>]*>/g,""), "", "The Sims 4 · 1.128.90", false]);
        }
        const base = gameBook.raw + "data/";
        await script("mirror.js");
        const read = name => resource(base + name, "json", mirrorIntegrity[name]);
        const [texts, actors, articy, translations, names] = await Promise.all([
            once("dialogue", async () => new Map((await read("search_index.json")).map(
                ([conv,line,actor,text]) => [conv + "/" + line, [actor,text]]))),
            read("actors.json"), read("articy_map.json"), read("translations/zh.json"), read("translations/actors_zh.json")
        ]);
        return ids.map(id => {
            if (Object.hasOwn(mirrorCorrections,id)) return mirrorCorrections[id];
            if (id.startsWith("actor/")) {
                const actor = id.slice(6);
                return [id,actors[actor]?.name,names[actor],"说话人及技能",true];
            }
            const [actor, text] = texts.get(id) || [];
            const translation = translations[articy[id.replace("/",":")]];
            const speaker = mirrorCorrections["actor/" + actor]?.[2] || names[actor] || actors[actor]?.name || "";
            return [id,text,translation,"对白 · " + speaker,!!translation];
        });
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
    let reviewedLines;
    async function reviewedRecords(ids) {
        if (gameBook.sourceIdPageSize && typeof gameEntries === "undefined") {
            if (!gameBook.reviewedLineShards) return new Map();
            const shard = id=>fieldbookReviewedBucket(gameBook,id);
            const pages = [...new Set(ids.map(shard))];
            const records = new Map(await Promise.all(pages.map(async page=>[
                page,await script("source-packs/reviewed-"+page+".js",true)
            ])));
            return new Map(ids.flatMap(id=>{
                const rows = records.get(shard(id));
                return Object.hasOwn(rows,id) ? [[id,rows[id]]] : [];
            }));
        }
        if (!reviewedLines) {
            if (typeof gameEntries === "undefined") {
                await script("reviewed-lines.js");
                reviewedLines = new Map(Object.entries(gameReviewedLines));
            } else {
                reviewedLines = new Map();
                for (const row of gameEntries) {
                    for (const sample of row[6]) {
                        if (sample[2] && (sample[4] === false || sample[4] === "excerpt")) reviewedLines.set(sample[0],sample);
                    }
                }
            }
        }
        return reviewedLines;
    }
    async function withReviewedTranslations(ids) {
        const reviewed = await reviewedRecords(ids);
        const missing = ids.filter(id => !reviewed.has(id));
        if (missing.length === ids.length) return lines(ids);
        const other = new Map((missing.length ? await lines(missing) : []).map(row => [row[0],row]));
        return ids.map(id => reviewed.get(id) || other.get(id));
    }
    return {ids, edition, lines:withReviewedTranslations, link, translation, translationLabel};
})();
