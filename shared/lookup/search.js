// 按拉丁字母建立位图。保留原顺序，近似匹配允许少一个不同字母，最后仍逐词核实。
function lookupCandidates(allowWasm=true) {
    const indexes = new WeakMap();
    function mark(bits, text, row) {
        for (let i=0;i<text.length;i++) {
            const letter=text.charCodeAt(i)-97;
            if (letter>=0 && letter<26) bits[letter][row>>>5] |= 1<<(row&31);
        }
    }
    return (rows, query) => {
        if (rows.length<1024 || /\p{Script=Han}/u.test(query)) return rows;
        const letters=[...new Set(query.match(/[a-z]/g))].map(ch=>ch.charCodeAt(0)-97);
        const fuzzy=query.length>=3;
        if (letters.length<=Number(fuzzy)) return rows;
        const blocks=Math.ceil(rows.length/32);
        if (!indexes.has(rows)) {
            const table=matchTable(blocks,allowWasm);
            const {bits}=table;
            rows.forEach(({key,aliases},i)=>{
                mark(bits,key,i);
                for (const alias of aliases) mark(bits,alias,i);
            });
            indexes.set(rows,table);
        }
        const table=indexes.get(rows);
        if (table.select) return table.select(rows,letters,fuzzy);
        const columns=letters.map(i=>table.bits[i]), result=[];
        for (let i=0;i<blocks;i++) {
            let all=-1, missing=0;
            for (const col of columns) {
                missing=(missing & col[i]) | (all & ~col[i]);
                all &= col[i];
            }
            for (let value=fuzzy ? all|missing : all;value;value&=value-1)
                result.push(rows[i*32+31-Math.clz32(value & -value)]);
        }
        return result;
    };
}

// One insertion, deletion, substitution or adjacent transposition.
function nearSpelling(a, b) {
    if (a.length > b.length) return nearSpelling(b, a);
    if (b.length - a.length > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
    return a.slice(i + 1) === b.slice(i + 1)
        || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function createLookupSearch(scriptAt, currentRequest) {
    let meaningReader;
    async function meaningMatches(query, current) {
        if (!meaningReader) {
            const [front]=await Promise.all([scriptAt("shared/game-titles/front/games.js"),
                scriptAt("games/fieldbook/browse-index.js")]);
            if (current!==currentRequest()) return new Map();
            meaningReader=gameBrowse.open("games",front,scriptAt);
        }
        const candidates=await meaningReader.meanings(query,()=>current===currentRequest());
        if (/^\p{Script=Han}+$/u.test(query) || current!==currentRequest()) return candidates;
        // 只向 Rust 位置索引命中的目录分片取原文，逐义项确认大小写和边界。
        const ranks = new Map();
        const paths=new Set(Array.from(candidates.keys(),dailyWords.gameCatalogueFile));
        const blocks=await Promise.all(Array.from(paths,path=>scriptAt(path)));
        if (current !== currentRequest()) return ranks;
        for (const rows of blocks) for (const [word,,senses] of rows) {
            const key=dailyWords.spelling(word);
            for (const [,sense] of senses) {
                if (sense === query) { ranks.set(key,0); break; }
                if (sense.includes(query)) ranks.set(key,3);
            }
        }
        return ranks;
    }
    const indexes = new Map();
    const candidatesFor = lookupCandidates();
    const isGame = id => Object.hasOwn(gameWordProjects,id);
    const globalId = id => isGame(id) ? "games" : id;
    const projectOrder = new Map(lookupProjectOrder.map((id,position)=>[id,position]));
    function lookupItem(id,row,order) {
        const word = row[0], spelling = dailyWords.spelling(word), key = dailyWords.keyFromSpelling(spelling);
        if (id === "games") {
            const [,count,rank,rating,...aliases] = row;
            return {id,word,spelling,key,count,order:rank,rating,aliases:aliases.map(dailyWords.key)};
        }
        const [,detail,...aliases] = row;
        const stats = typeof aliases.at(-1) === "object" ? aliases.pop() : null;
        const names = id === "gta" ? [] : aliases.map(dailyWords.key);
        if (stats?.lemma) names.push(dailyWords.key(stats.lemma));
        return {id,word,spelling,key,order,aliases:names,href:id === "gta" ? null : detail,
            count:id === "gta" ? aliases[0] : stats?.count,rating:id === "gta" ? detail : stats?.rating};
    }
    async function loadIndex(scope) {
        let groups;
        if (!scope) groups = await scriptAt("shared/lookup-global.js");
        else {
            const ids = scope === "gta" ? ["gta","missions"] : [scope];
            groups = await Promise.all(ids.filter(id=>Object.hasOwn(lookupScopeFiles,id)).map(async id=>
                [id,await scriptAt("shared/lookup-scopes/"+lookupScopeFiles[id])]));
        }
        const items = groups.flatMap(([id,rows,excluded=rows.randomExcluded])=>{
            const entries = rows.map((row,order)=>lookupItem(id,row,order));
            for (const position of excluded || []) entries[position].randomExcluded = true;
            return entries;
        });
        if (scope !== "gta") return items;
        const glossary = new Set(items.filter(item=>item.id==="gta").map(item=>item.spelling));
        return items.filter(item=>item.id!=="missions" || !glossary.has(item.spelling));
    }
    function index(scope = "") {
        const key = scope === "games" ? "" : scope;
        if (!indexes.has(key)) indexes.set(key,loadIndex(key).catch(error=>{
            indexes.delete(key);
            throw error;
        }));
        return indexes.get(key);
    }
    function inScope(item,scope) {
        if (!scope || scope===item.id) return true;
        return scope==="gta" && item.id==="missions";
    }
    // 历史往返和重复提交共用候选。范围、偏好、拼写共同决定顺序，宽泛查询不长期保留。
    const recent = new Map();
    async function matches(value, scope, preferred, current) {
        const spelling = dailyWords.spelling(value).replace(/^[“"‘，。!?（(]+|[”"’。，！？，!?）)]+$/gu, "").trim();
        const query = dailyWords.key(spelling);
        if (!query || current !== currentRequest()) return [];
        const cacheKey = JSON.stringify([scope || "",preferred || "",spelling]);
        if (recent.has(cacheKey)) return recent.get(cacheKey).slice();
        const [records, meanings] = await Promise.all([index(scope),
            /\p{Script=Han}/u.test(query) && (!scope || isGame(scope) || scope === "games") ? meaningMatches(query,current) : null]);
        if (current !== currentRequest()) return [];
        const hits = [];
        for (const item of candidatesFor(records,query)) {
            if (!inScope(item,scope)) continue;
            const {key, aliases} = item;
            const meaningRank = meanings && (isGame(item.id) || item.id === "games") ? meanings.get(item.spelling) : null;
            const rank = item.spelling === spelling || aliases.includes(query) || meaningRank === 0 ? 0 : key.startsWith(query) ? 1 :
                query.length >= 3 && nearSpelling(query,key) ? 2 : key.includes(query) || aliases.some(a=>a.includes(query))
                || meaningRank === 3 ? 3 : 4;
            if (rank < 4) hits.push({item,rank});
        }
        hits.sort((a,b) => a.rank-b.rank || (!scope && a.rank === 0 ? projectOrder.get(a.item.id)-projectOrder.get(b.item.id) : 0)
            || Number(b.item.id === preferred)-Number(a.item.id === preferred)
            || a.item.word.length-b.item.word.length || a.item.word.localeCompare(b.item.word));
        // Keep the other projects' positions while ordering equally relevant game hits by frequency.
        const gameRanks = new Map();
        for (const hit of hits) if (hit.item.rating) {
            const group = hit.item.id + "/" + hit.rank;
            if (!gameRanks.has(group)) gameRanks.set(group, []);
            gameRanks.get(group).push(hit);
        }
        for (const group of gameRanks.values()) group.sort((a,b) => b.item.order-a.item.order);
        const result = hits.map(hit => hit.item.rating ? gameRanks.get(hit.item.id + "/" + hit.rank).pop() : hit);
        if (result.length <= 256) {
            if (recent.size >= 32) recent.delete(recent.keys().next().value);
            recent.set(cacheKey,result.slice());
        }
        return result;
    }
    return {index,inScope,globalId,matches,lookupItem,scriptAt};
}
