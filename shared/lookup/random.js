function createRandomSuggestions(searchIndex, currentRequest, isOpen) {
    const {index,inScope,globalId}=searchIndex;
    const randomGroups = new Map();
    function randomPreference(name, defaultValue, choices) {
        return dailyPreference("daily.lookup.random."+name,defaultValue,choices);
    }
    const examplesPreference = randomPreference("includeExamples",false);
    const ratingPreference = randomPreference("sortByRating",true);
    function randomKey(scope, examples = examplesPreference.value) {
        return "daily.lookup.random.v1." + (scope || "global") + (examples ? "" : ".without-examples");
    }
    function cachedGroup(key) {
        try {
            const saved = JSON.parse(localStorage.getItem(key));
            if (Array.isArray(saved)) return {suggestions:saved};
            if (Array.isArray(saved?.suggestions)) return saved;
        } catch { /* Keep using the in-memory group when storage is unavailable. */ }
        return randomGroups.get(key);
    }
    function currentRandomGroup(scope) {
        return cachedGroup(randomKey(scope)) || (!examplesPreference.value && cachedGroup(randomKey(scope,true)));
    }
    // Previously stored example candidates can acquire a game dictionary entry with the same spelling.
    function savedItem(rows, ref, scope, aliases = rows) {
        if (typeof ref?.word !== "string") return;
        const spelling = dailyWords.spelling(ref.word);
        const id = scope ? ref.id : globalId(ref.id);
        const key = dailyWords.keyFromSpelling(spelling);
        return rows.find(item => item.spelling === spelling && (item.id === id ||
            (!scope && id === "examples" && item.id === "games"))) ||
            aliases.find(item => item.id === id && item.aliases.includes(key));
    }
    const countPreference = randomPreference("count",12,[6,8,12,16,24]);
    async function randomSuggestions(scope, options, current) {
        const group = currentRandomGroup(scope);
        const previous = group?.suggestions || options.suggestions || [];
        const active=()=>current===currentRequest() && isOpen();
        if (!scope && (previous.length || !options.randomSelection)) {
            // 缺少新分片或旧浏览记录已换位时，仍可按完整词库和别名恢复。
            const rows=await drawGlobal(searchIndex,examplesPreference.value,countPreference.value,
                previous,options.refresh,active).catch(()=>null);
            if (!active()) return [];
            if (rows) return rows;
        }
        const pool = await index(scope);
        if (!active()) return [];
        // 一次定位整组候选，无需逐个遍历全站词池。未命中时仍按别名恢复。
        const wanted = new Set([...previous,options.randomSelection]
            .filter(ref=>typeof ref?.word === "string").map(ref=>dailyWords.spelling(ref.word)));
        const rows = [], matching = [];
        for (const item of pool) {
            if (item.randomExcluded || !inScope(item,scope) || (!examplesPreference.value && item.id === "examples")) continue;
            rows.push(item);
            if (wanted.has(item.spelling)) matching.push(item);
        }
        const restore = ref=>savedItem(matching,ref,scope,rows);
        const saved = [...new Set(previous.map(restore).filter(Boolean))];
        // Older saved searches kept just the open word. Keep it first in the new group.
        const first = options.refresh ? null : restore(options.randomSelection);
        if (options.refresh) return drawSuggestions(rows,saved,[]);
        if (!saved.length && first) saved.push(first);
        return saved.length >= countPreference.value ? saved : drawSuggestions(rows,[],saved);
    }
    function drawSuggestions(rows, previous, choices) {
        const used = new Set(previous.map(item=>item.key));
        // Draw without replacement. If the project is small, reuse words from the previous set last.
        const repeat = [];
        for (let end=rows.length; end && choices.length<countPreference.value;) {
            const at = Math.floor(Math.random()*end), item = rows[at];
            rows[at] = rows[--end];
            if (choices.some(row=>row.key===item.key)) continue;
            if (used.has(item.key)) { if (!repeat.some(row=>row.key===item.key)) repeat.push(item); }
            else choices.push(item);
        }
        return choices.concat(repeat).slice(0,countPreference.value);
    }
    function saveGroup(scope,group) {
        const key = randomKey(scope);
        randomGroups.set(key,group);
        try { localStorage.setItem(key,JSON.stringify(group)); } catch { /* Keep the selection for this page. */ }
    }
    return {examplesPreference,ratingPreference,countPreference,currentRandomGroup,savedItem,randomSuggestions,saveGroup};
}
