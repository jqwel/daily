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
            tag.onload = () => { resolve(tag.records); tag.remove(); };
            tag.onerror = () => reject(Error("词库读取失败"));
            document.head.append(tag);
        });
    }
    let ready, current;
    async function prepare() {
        const revision = query.get("v");
        const loader = /^[a-f0-9]{24}$/.test(revision) ? "hashed/words."+revision+".js" : "words.js";
        if (!window.dailyWords) await script(new URL("../../shared/"+loader,location.href));
        const source = path=>dailyWords.loadShard(new URL(path,base.href));
        await Promise.all([dailyWords.load("games/fieldbook/evidence.js"),
            source("book.js")]);
    }
    // 同源页面复用宿主页的版本清单。数据脚本仍在本作独立的全局环境中执行。
    window.bindSourceReader = (shardURL,readerURL) => {
        const requests = new Map();
        function load(url) {
            const key = url.href;
            if (!requests.has(key)) requests.set(key,script(url).catch(error=>{
                requests.delete(key);
                throw error;
            }));
            return requests.get(key);
        }
        window.dailyWords = {load:path=>load(readerURL(path)), loadShard:async path=>load(await shardURL(path))};
    };
    async function select(word, samples) {
        if (current?.word === word) return current;
        const ids = await gameSources.ids(word);
        current = {word,...gameSources.orderedIds(ids,samples)};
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
            const {word,samples} = event.data;
            const {ids} = await select(word,samples);
            port.postMessage({keys:ids});
        } catch { port.postMessage({error:true,fatal:!prepared}); }
        finally { port.close(); }
    });
})();
