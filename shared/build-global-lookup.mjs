import {gameTags} from "./word-model.mjs";

export function randomGameExclusions(catalogue, words) {
    const excluded = new Set();
    for (const [word] of catalogue) {
        const key=words.spelling(word);
        if (gameTags.excludes(key)) excluded.add(key);
    }
    return excluded;
}

// Row positions keep eligibility alongside each search index without duplicating headwords.
export function lookupRows(rows, words, excluded, multiline = false) {
    const data = multiline ? "["+rows.map(row=>JSON.stringify(row)).join(",\n")+"]" : JSON.stringify(rows);
    if (!excluded) return data;
    const positions = [];
    rows.forEach(([word],i)=>{ if (excluded.has(words.spelling(word))) positions.push(i); });
    return positions.length ? "Object.assign("+data+",{randomExcluded:"+JSON.stringify(positions)+"})" : data;
}

// Keep the original catalogue order for ties while moving cross-game aggregation off the browser.
export function globalLookup(collections, gameProjects, words, excluded) {
    const games = new Map();
    const groups = [];
    for (const [id, rows] of collections) {
        if (!Object.hasOwn(gameProjects,id)) {
            groups.push([id,rows]);
            continue;
        }
        const firstSeen = [];
        for (const row of rows) {
            const spelling = words.spelling(row[0]);
            let merged = games.get(spelling);
            if (!merged) {
                // Display word, total frequency, rank, star rating, then optional search aliases.
                merged = [row[0],0,null,null];
                games.set(spelling,merged);
                firstSeen.push(merged);
            }
            const stats = row.at(-1);
            merged[1] += (id === "gta" ? row[2] : stats?.count) || 0;
            if (id !== "gta") for (const alias of row.slice(2).filter(value=>typeof value === "string"))
                if (!merged.includes(alias,4)) merged.push(alias);
            if (stats?.lemma && !merged.includes(stats.lemma,4)) merged.push(stats.lemma);
        }
        groups.push(["games",firstSeen]);
    }
    const ranked = [...games.values()].filter(row=>row[1]).sort((a,b)=>b[1]-a[1]);
    const stars = words.frequencyScale(ranked.map(row=>row[1]));
    ranked.forEach((row,i)=>{ row[2]=i; row[3]=stars(row[1]); });
    const sections = groups.map(([id,rows])=>{
        if (id === "examples") rows = rows.filter(row=>!games.has(words.spelling(row[0])));
        return "["+JSON.stringify(id)+","+lookupRows(rows,words,id === "games" ? excluded : null,true)+"]";
    });
    return "document.currentScript.records = [\n"+sections.join(",\n")+"\n];\n";
}
