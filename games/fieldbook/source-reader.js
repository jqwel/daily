"use strict";

// Classic-script data packs also work on file://. Each title needs its own script scope.
(() => {
    const query = new URLSearchParams(location.search);
    const folder = query.get("game");
    if (parent === window || !/^[a-z0-9-]+$/.test(folder || "")) return;
    const base = document.createElement("base");
    base.href = new URL("../" + folder + "/",location.href);
    document.head.append(base);
    function script(path) {
        return new Promise((resolve,reject) => {
            const tag = document.createElement("script");
            tag.src = path;
            tag.onload = resolve;
            tag.onerror = () => reject(Error("词库读取失败"));
            document.head.append(tag);
        });
    }
    let ready, current;
    async function prepare() {
        const revision = query.get("v");
        const loader = /^[a-f0-9]{24}$/.test(revision) ? "hashed/words."+revision+".js" : "words.js";
        await script(new URL("../../shared/"+loader,location.href));
        const source = path=>dailyWords.loadShard(new URL(path,base.href));
        await source("book.js");
        await Promise.all([dailyWords.load("games/fieldbook/evidence.js"),...(gameBook.sourceScripts || []).map(source)]);
    }
    async function select(word, samples) {
        if (current?.word === word) return current;
        const ids = await gameSources.ids(word);
        const saved = new Map(samples.map(sample=>[sample[0],sample]));
        if ([...saved.keys()].some(key=>!ids.includes(key))) throw Error("出处版本不匹配");
        const clipped = row=>row[5];
        const complete = samples.filter(row=>!clipped(row)).map(row=>row[0]);
        current = {word,saved,complete:complete.length,ids:[...complete,...samples.filter(clipped).map(row=>row[0]),
            ...ids.filter(id=>!saved.has(id))]};
        return current;
    }
    window.addEventListener("message",async event => {
        if (event.source !== parent || event.data?.type !== "daily-game-sources" || !event.ports[0]) return;
        const port = event.ports[0];
        let prepared = false;
        try {
            ready ??= prepare();
            await ready;
            prepared = true;
            const {word,offsets,samples} = event.data;
            const {ids,saved,complete} = await select(word,samples);
            if (!offsets) {
                port.postMessage({keys:ids});
                return;
            }
            const remote = offsets.filter(i=>i>=complete).map(i=>ids[i]);
            let loaded = new Map();
            if (remote.length) {
                try { loaded = new Map((await gameSources.lines(remote)).map(row=>[row[0],row])); }
                catch { /* Complete local samples and labelled excerpts remain available. */ }
            }
            const records = offsets.map(i=>{
                const key = ids[i];
                const record = loaded.get(key) || saved.get(key);
                if (!record) return null;
                const [id,en,,place] = record;
                if (!en) throw Error("出处版本不匹配");
                const note = typeof gameTranslationNotes !== "undefined" && gameTranslationNotes[id];
                const result = {en,place:gameSources.edition(id,place),url:gameSources.link(id),...gameSources.translation(record,note)};
                const translated = saved.get(id);
                if (i>=complete && !loaded.has(key)) {
                    result.place += " · 本地节选";
                    result.excerpt = true;
                }
                else if (!result.zh && !result.note && translated?.[2]) {
                    result.zh = translated[2];
                    result.label = gameSources.translationLabel(translated) + "（节选）";
                }
                return result;
            });
            port.postMessage({records,total:ids.length});
        } catch { port.postMessage({error:true,fatal:!prepared}); }
        finally { port.close(); }
    });
})();
