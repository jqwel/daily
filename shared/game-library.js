"use strict";

// One spelling has one set of Chinese senses; the selected title only limits evidence and frequency.
const gameLibrary = (() => {
    const order = Object.keys(gameProfiles);
    const priority = id => order.includes(id) ? order.indexOf(id) : order.length;
    const owner = dailyWords.gameOwner;
    const entries = new Map();
    function add([word,ipa,senses,listings,registered]) {
        const spelling = dailyWords.spelling(word);
        const members = [], scenes = [];
        for (const [id,count,,scene,mask,locator,oldWord] of listings) {
            if (scene) scenes.push({id,scene,slug:id==="missions" ? locator : "",oldWord});
            if (members.some(m=>m.id===id)) continue;
            members.push({id,count,word:id!=="missions" && id!=="gta" && locator || word,mask,recordKey:id==="gta" ? locator : null,
                href:"games/"+(owner(id)==="gta" ? "gta-vi" : id)+"/index.html#entry="+encodeURIComponent(word)});
        }
        members.sort((a,b)=>priority(a.id)-priority(b.id));
        // A previously opened word must resume its source order when the full catalogue arrives.
        entries.delete(spelling);
        entries.set(spelling,{id:"games",word,spelling,ipa,senses,registered,gloss:senses.map(([,meaning])=>meaning).join("　"),members,scenes});
    }
    const full = typeof gameCatalogueRows !== "undefined";
    if (full) gameCatalogueRows.forEach(add);
    async function loadEntry(word) {
        const spelling = dailyWords.spelling(word);
        if (full || entries.has(spelling)) return;
        const records = await dailyWords.load(dailyWords.gameCatalogueFile(spelling));
        if (entries.has(spelling)) return;
        // 旧版页面可能仍持有按拼写索引的串行化目录。
        if (!Array.isArray(records)) {
            if (Object.hasOwn(records,spelling)) add(JSON.parse(records[spelling]));
            return;
        }
        const row=records.find(([name])=>dailyWords.spelling(name)===spelling);
        if (row) add(row);
    }
    function definitionPack(word,load) {
        return load(dailyWords.gameDefinitionFile(word));
    }
    async function definition(word,load) {
        const [pack] = await Promise.all([definitionPack(word,load),loadEntry(word)]);
        return pack[dailyWords.spelling(word)];
    }
    function entry(word) { return entries.get(dailyWords.spelling(word)); }
    function forScope(item,scope) {
        if (!item) return;
        const all = scope === "games";
        const members = all ? item.members : item.members.filter(m=>owner(m.id)===scope);
        if (members.length) return {...item,scope,members,scenes:all ? item.scenes : item.scenes.filter(s=>owner(s.id)===scope),
            count:members.reduce((n,m)=>n+m.count,0)};
    }
    function collection(scope) {
        const items = [];
        for (const item of entries.values()) {
            const row = forScope(item,scope);
            if (row) items.push(row);
        }
        items.sort((a,b)=>b.count-a.count || a.word.localeCompare(b.word,"en"));
        const scale = dailyWords.frequencyScale(items.filter(i=>i.count).map(i=>i.count));
        for (const item of items) item.rating = item.count ? scale(item.count) : null;
        return items;
    }
    const titles = [...new Set(order.map(owner))];
    function openBook(scope,front) {
        let pool;
        const index = new Map();
        function listed([word,ipa,gloss,count,rating,owners]) {
            const spelling = dailyWords.spelling(word);
            if (!index.has(spelling)) index.set(spelling,{word,ipa,gloss,count,rating,scope,spelling,members:owners.map(id=>({id}))});
            return index.get(spelling);
        }
        async function wordPool() { return pool ??= await dailyWords.load(front.pool); }
        async function find(key,{preloadDefinition = false,preloadSources = false} = {}) {
            if (Object.hasOwn(front.aliases,key)) key = dailyWords.spelling(front.aliases[key]);
            if (preloadDefinition) {
                definitionPack(key,dailyWords.load).catch(()=>{});
                if (preloadSources) dailyWords.prepareSources(key,scope);
            }
            if (!index.has(key)) {
                await loadEntry(key);
                const row = forScope(entry(key),scope);
                if (!row) return;
                row.rating = front.ratings.find(([min])=>row.count>=min)?.[1] || null;
                index.set(key,row);
            }
            return index.get(key);
        }
        const book = {items:front.rows.map(listed),total:front.total,scenes:front.scenes,listed,wordPool,find};
        return book;
    }
    const inlineSource = ([label])=>label==="游戏画面原文" || label==="语言表原文";
    return {entry,loadEntry,definition,collection,openBook,owner,titles,priority,inlineSource};
})();
