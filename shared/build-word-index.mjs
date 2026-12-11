// Publish project metadata separately from on-demand links and search catalogues.
import {existsSync, mkdirSync, readFileSync, readdirSync} from "node:fs";
import {writeChanged, writeGeneratedText} from "./write-generated-text.mjs";
import {writeBookIndexes} from "./build-book-indexes.mjs";
import {globalLookup, lookupRows, randomGameExclusions} from "./build-global-lookup.mjs";
import {gameDefinitions, gtaDefinition, projectFileKey} from "./build-game-words.mjs";
import {exampleVocabulary} from "./build-example-words.mjs";
import {writeSourcePacks} from "../games/fieldbook/build-source-packs.mjs";
import {publishContentShards} from "./publish-content-shards.mjs";
import path from "node:path";
import vm from "node:vm";
import {fileURLToPath, pathToFileURL} from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const read = p => readFileSync(path.join(root, p), "utf8");
const scope = vm.createContext({window: {}});
const run = src => vm.runInContext(src, scope);
run(read("shared/words.js"));
const key = run("dailyWords.key");
const runSpelling = run("dailyWords.spelling");
const wordsAPI = run("dailyWords");
const {linkBucket,shardCounts} = wordsAPI;
const gameDetails = gameDefinitions(run("dailyWords"),JSON.parse(read("games/fieldbook/shared-senses.json")));
const gameProjects = {gta:"GTA VI", missions:"GTA VI · 场景"};
const words = new Map();
const inlineTerms = new Set();
const collections = new Map();
const projects = {atlas: "世界地图", gta: "GTA VI", missions: "GTA VI 场景"};
function add(text, id, href, aliases = []) {
    if (!text) return;
    const normalized = runSpelling(text);
    if (!words.has(normalized)) words.set(normalized, new Map());
    const found = words.get(normalized);
    if (found.has(id)) return;
    found.set(id, href);
    if (!collections.has(id)) collections.set(id, []);
    collections.get(id).push(id === "gta" ? [text, ...aliases] : [text, href, ...aliases]);
}
const gta = "games/gta-vi/";
const lookupLemmas = new Map();
const gtaReviews = Object.entries(JSON.parse(read(gta+"tools/frequency-review.json")));
lookupLemmas.set("gta",new Map(gtaReviews.filter(([,item])=>item.lemma).map(([form,item])=>[form,item.lemma])));
const localExampleFile = gta + "lexicon/local-game-examples.js";
const localPairs = existsSync(path.join(root,localExampleFile)) ? run(read(localExampleFile)+"\nlocalGameExamples") : null;
const exampleIndex = exampleVocabulary(root,wordsAPI,localPairs);
for (const file of ["lessons.js","missions.js","lexicon/data.js","lexicon/usage.js","lexicon/pronunciations.js",
    "lexicon/extra-examples.js","lexicon/example-translations.js","lexicon/slang.js"]) run(read(gta + file));
const gtaSources = run("[gtaLexicon,gameReadings,extraExamples,exampleTranslations,gameSlang]");
const gameName = run("displayWord");
const gameRows = run("gtaLexicon.rows");
const frequencyRating = run("gameFrequencyScale")(gameRows);
for (const row of gameRows) {
    const display = gameName(row[0]);
    gameDetails.add("gta",display,gtaDefinition(row,...gtaSources),
        [row[8],null,gtaSources[0].notes[row[0]]?.[0] || "",row[2].reduce((mask,n,i)=>n ? mask | (1<<i) : mask,0),row[0]]);
    const details = [frequencyRating(row[8]), row[8]];
    // Most records share their search key; retain the source spelling when accent folding changes it.
    if (key(display) !== row[0]) details.push(row[0]);
    add(display, "gta", gta + "index.html#entry=" + encodeURIComponent(row[0]), details);
}
for (const [id, scenes] of [["missions", run("gameScenes")]]) {
    for (const scene of scenes) for (const w of scene.terms) {
        add(w.en, id, gta + "index.html#entry=" + encodeURIComponent(w.en));
        const examples = [["场景例句",w.example.replace(/[\[\]]/g,""),w.translation]];
        if (w.original && w.originalZh) examples.push(["游戏画面原文",w.original,w.originalZh]);
        const sample = examples.at(-1);
        sample[6] = [scene.zh, w.surface || "", scene.source, w.capture || "", w.phrases];
        gameDetails.add(id,w.en,{ipa:w.ipa.replaceAll("/",""),meaning:w.zh,examples},[0,null,scene.zh,0,scene.id,w.id]);
    }
}
const atlas = "meridian-atlas/";
for (const scene of run("[...miamiScenes,...gameScenes]"))
    exampleIndex.passage("GTA VI · 场景",scene.intro,scene.translation,gta+"index.html#scene/"+scene.id);
for (const scene of run("miamiScenes")) for (const w of scene.terms)
    exampleIndex.passage("GTA VI · 场景例句",w.example.replace(/[\[\]]/g,""),w.translation,gta+"index.html#entry="+encodeURIComponent(w.en));
for (const f of ["installed-data.js", "places.js", "lookup-supplements.js", "supplement-media.js", "word-catalogue.js","word-examples.js"]) run(read(atlas + f));
const mapWords = run("atlasWordCatalogue(window.EDITION, window.PLACES, LOOKUP_SUPPLEMENTS, SUPPLEMENT_MEDIA)");
const atlasPlaces = run("new Map([...window.PLACES,...window.EDITION.places].map(p=>[p.id,p]))");
const atlasExample = run("atlasExample"), atlasNames = run("window.EDITION.names");
for (const w of mapWords.values()) {
    exampleIndex.definition(w.en,w.ipa,w.zh);
    add(w.en, "atlas", atlas + "index.html#term/" + w.id + "/" + encodeURIComponent(w.en), [w.zh]);
    const place = atlasPlaces.get(w.id);
    const [en,zh] = atlasExample(w,place?.name,atlasNames[w.id]?.zh ?? place?.name);
    exampleIndex.passage("世界地图",en,zh,atlas+"index.html#term/"+w.id+"/"+encodeURIComponent(w.en));
}

async function visit(dir) {
    for (const item of readdirSync(path.join(root, dir), {withFileTypes: true})) {
        if (item.name.startsWith(".") || item.name === "node_modules" || item.name === "assets" || item.name === "test-results") continue;
        const rel = path.posix.join(dir, item.name);
        if (item.isDirectory()) { await visit(rel); continue; }
        if (item.name === "lookup-collection.mjs") {
            const provider = await import(pathToFileURL(path.join(root,rel)));
            const evaluate = (file, expression, fallback, globals) => {
                const name = path.posix.join(dir,file);
                if (fallback !== undefined && !existsSync(path.join(root,name))) return fallback;
                return vm.runInNewContext(read(name) + "\n" + expression,globals);
            };
            const {id,title,game,reviewed,words: entries,examples = [],definitions = []} = provider.default(evaluate);
            for (const [en,zh,href] of examples) exampleIndex.passage(title,en,zh,path.posix.join(dir,href));
            for (const [word,ipa,meaning] of definitions) exampleIndex.definition(word,ipa,meaning);
            if (Object.hasOwn(projects,id)) throw Error("Duplicate word project: " + id);
            projects[id] = title;
            const counts = entries.filter(entry => entry.count > 0).map(entry => entry.count);
            const rating = run("dailyWords.frequencyScale")(counts);
            const gameAliases = new Map();
            if (game) {
                gameProjects[id] = game;
                const reviewFile = path.posix.join(dir,"reviewed.json");
                if (existsSync(path.join(root,reviewFile))) {
                    const reviews = JSON.parse(read(reviewFile));
                    lookupLemmas.set(id,new Map(reviews.filter(item=>item.lemma).map(item=>[runSpelling(item.word),item.lemma])));
                    for (const {word,aliases} of reviews) if (aliases?.length) gameAliases.set(runSpelling(word),aliases);
                }
            }
            if (reviewed) {
                writeGeneratedText(path.join(root,dir,"reviewed-lines.js"),"const gameReviewedLines = " + JSON.stringify(reviewed) + ";\n");
                const book = evaluate("book.js","gameBook");
                if (book.sourceIdPageSize) writeSourcePacks(path.join(root,dir),book,
                    evaluate("source-ids.js","gameSourceIds"),reviewed);
            }
            for (const {word,href,aliases = [],count,definition,scene,channels} of entries) {
                if (game) gameDetails.add(id,word,definition,[count,null,scene || "",channels]);
                const names = [...aliases,...(gameAliases.get(runSpelling(word)) || [])];
                const metadata = count ? [...names, {count, rating:rating(count)}] : names;
                add(word,id,path.posix.join(dir,href),metadata);
            }
            continue;
        }
        if (item.name !== "index.html") continue;
        const html = read(rel);
        const project = html.match(/data-word-project="([^"]+)"/)?.[1];
        if (!project) continue;
        for (const pair of html.matchAll(/<p lang="en">([\s\S]*?)<\/p>\s*<p>([\s\S]*?)<\/p>/g))
            exampleIndex.passage(project,...pair.slice(1).map(line=>line.replace(/<[^>]*>/g,"").replaceAll("&amp;","&")),rel);
        projects[rel] = project;
        for (const match of html.matchAll(/data-word="([^"]+)"[^>]*data-meaning="([^"]+)"/g)) {
            add(match[1], rel, rel + "#entry=" + encodeURIComponent(match[1]), [match[2]]);
            inlineTerms.add(runSpelling(match[1]));
        }
    }
}
await visit("");
projects.games = "游戏词典";
const titleCatalogues = gameDetails.write(path.join(root,"shared","game-words"),exampleIndex.game);
// Use the same collection, ranking and star calculation as a full dictionary.
scope.gameWordProjects = gameProjects;
run(read("shared/game-catalogue.js"));
const randomExcluded = randomGameExclusions(run("gameCatalogueRows"),run("dailyWords"));
const library = run(read("shared/game-library.js")+"\ngameLibrary");
writeBookIndexes(root,library,run("dailyWords"));
const exampleWords = exampleIndex.finish();
const index = [...words].filter(([, refs]) => refs.size > 1).sort(([a], [b]) => a < b ? -1 : 1);
// Link real entries across projects when a game headword occurs as a whole part of a longer title.
const related = new Map(), gamesBySpelling = new Map();
for (const id of Object.keys(gameProjects)) for (const [word] of collections.get(id) || []) {
    const normalized = runSpelling(word);
    if (!gamesBySpelling.has(normalized)) gamesBySpelling.set(normalized,word);
}
function connect(from,project,word,href) {
    if (!related.has(from)) related.set(from,new Map());
    related.get(from).set(project+"|"+word,[project,word,href]);
}
const functionWords = new Set("a an the of in on at for to by from with and or as is be de la du le".split(" "));
function* titleParts(full) {
    for (const match of full.matchAll(/[\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*(?: [\p{L}\p{N}]+(?:['-][\p{L}\p{N}]+)*)*/gu)) {
        const tokens = match[0].split(" ");
        for (let i=0;i<tokens.length;i++) for (let end=i+1;end<=tokens.length;end++) {
            const part = tokens.slice(i,end).join(" ");
            if (part!==full && !functionWords.has(part)) yield part;
        }
    }
}
function linkGameTerm(game,project,title,href) {
    connect(runSpelling(game),project,title,href);
    connect(runSpelling(title),"games",game,"games/all/index.html#entry="+encodeURIComponent(game));
}
const otherProjects = new Map();
for (const [project,entries] of collections) {
    if (Object.hasOwn(gameProjects,project)) continue;
    for (const [title,href] of entries) {
        const full = runSpelling(title);
        if (!otherProjects.has(full)) otherProjects.set(full,[]);
        otherProjects.get(full).push([project,title,href]);
        for (const part of titleParts(full)) {
            const word = gamesBySpelling.get(part);
            if (word) linkGameTerm(word,project,title,href);
        }
    }
}
for (const [full,game] of gamesBySpelling)
    for (const part of titleParts(full))
        for (const [project,title,href] of otherProjects.get(part) || []) linkGameTerm(game,project,title,href);
const phraseLinks = [...related].sort(([a],[b])=>a.localeCompare(b,"en"))
    .map(([word,rows])=>[word,[...rows.values()]]);
const directoryOrder = new Map([...read("games/index.html").matchAll(/<a class="topic-row" href="([^"]+)"/g)]
    .map(([,href],index)=>["games/"+href,index]));
const gameLinkRank = ([,href])=>directoryOrder.get(href.split("#",1)[0]) ?? directoryOrder.size;
// Keep compression tables local so a new link can only renumber patterns in its own shard.
function packExactLinks(entries) {
    const prefixes = {}, patterns = [], patternIds = new Map();
    const exact = entries.map(([word,refs])=>{
        const encoded = encodeURIComponent(word), suffix = "#entry="+encoded;
        const orderedGames = [...refs].filter(([id])=>Object.hasOwn(gameProjects,id))
            .sort((a,b)=>gameLinkRank(a)-gameLinkRank(b)).values();
        const pattern = [...refs].map(ref=>{
            const [id,href] = Object.hasOwn(gameProjects,ref[0]) ? orderedGames.next().value : ref;
            if (href.endsWith(suffix)) {
                prefixes[id] ??= href.slice(0,-suffix.length)+"#entry=";
                if (href === prefixes[id]+encoded) return id;
            }
            return [id,href];
        });
        if (!pattern.every(id=>typeof id === "string")) return [word,pattern];
        const signature = JSON.stringify(pattern);
        if (!patternIds.has(signature)) { patternIds.set(signature,patterns.length); patterns.push(pattern); }
        return [word,patternIds.get(signature)];
    });
    return {prefixes,patterns,exact};
}
projects.examples = "例句用词";
collections.set("examples",exampleWords.map(word=>[word]));
// Aliases point to the attested spelling. They never contribute an occurrence.
const exampleLemmas = new Map();
for (const passage of JSON.parse(read("shared/example-passages.json")))
    for (const [form, head] of Object.entries(passage.headwords || {})) exampleLemmas.set(form,head);
// An example spelling shared by different games only inherits an unambiguous headword.
const inherited = new Map();
for (const lemmas of lookupLemmas.values()) for (const [form,lemma] of lemmas) {
    if (!inherited.has(form)) inherited.set(form,lemma);
    else if (inherited.get(form)!==lemma) inherited.set(form,null);
}
for (const [project, rows] of collections) {
    if (!lookupLemmas.has(project) && project !== "examples") continue;
    for (const row of rows) {
        const form = runSpelling(row[0]);
        const lemma = project === "examples" ? exampleLemmas.get(form) || inherited.get(form) : lookupLemmas.get(project).get(form);
        if (lemma && key(lemma) !== key(form)) {
            if (project === "examples") row.push(null);
            if (row.at(-1) && typeof row.at(-1) === "object") row.at(-1).lemma = lemma;
            else row.push({lemma});
        }
    }
}
// Keep the first published position even if a later project's directory sorts earlier.
const orderFile = "shared/lookup-project-order.json";
const order = JSON.parse(read(orderFile));
const additions = Object.keys(projects).filter(id => !Object.hasOwn(gameProjects,id) && !order.includes(id));
if (additions.length) {
    order.push(...additions);
    writeGeneratedText(path.join(root,orderFile),JSON.stringify(order,null,2)+"\n");
}
const scopeFiles = {};
const scopeDir = path.join(root,"shared/lookup-scopes");
mkdirSync(scopeDir,{recursive:true});
for (const [id,rows] of collections) {
    const file = projectFileKey(id)+".js";
    scopeFiles[id] = file;
    const excluded = Object.hasOwn(gameProjects,id) || id === "examples" ? randomExcluded : null;
    writeGeneratedText(path.join(scopeDir,file),"document.currentScript.records = "+lookupRows(rows,run("dailyWords"),excluded)+";\n");
}
writeGeneratedText(path.join(root, "shared/word-index.js"), "const wordProjects = " + JSON.stringify(projects)
    + ";\nconst gameWordProjects = " + JSON.stringify(gameProjects)
    + ";\nconst lookupProjectOrder = " + JSON.stringify(order.filter(id=>Object.hasOwn(projects,id)))
    + ";\nconst lookupScopeFiles = " + JSON.stringify(scopeFiles)
    + ";\nconst gameTitleCatalogues = " + JSON.stringify(titleCatalogues)
    + ";\nconst inlineWordLinks = " + JSON.stringify(Object.fromEntries(index.filter(([word])=>inlineTerms.has(word)).map(([word,refs])=>[word,[...refs]])))
    + ";\n");
const linkDir = path.join(root,"shared/word-links");
mkdirSync(linkDir,{recursive:true});
const linkParts = Array.from({length:shardCounts.links},()=>({exact:[],phrases:[]}));
for (const [kind,entries] of [["exact",index],["phrases",phraseLinks]])
    for (const [word,value] of entries) linkParts[linkBucket(word)][kind].push([word,value]);
const fields = entries => entries.map(([word,value])=>
    (word === "__proto__" ? '["__proto__"]' : JSON.stringify(word))+":"+JSON.stringify(value)).join(",\n");
linkParts.forEach((part,bucket)=>{
    const {prefixes,patterns,exact} = packExactLinks(part.exact);
    writeChanged(path.join(linkDir,bucket+".js"),"document.currentScript.records = {prefixes:" + JSON.stringify(prefixes)
        + ",patterns:" + JSON.stringify(patterns) + ",exact:{\n" + fields(exact)
        + "\n},phrases:{\n" + fields(part.phrases) + "\n}};\n");
});
const all = [...collections].map(([id, rows]) => JSON.stringify(id) + ":[" + rows.map(row => JSON.stringify(row)).join(",\n") + "]");
writeGeneratedText(path.join(root, "shared/lookup-index.js"), "const dailyLookupCollections = {\n" + all.join(",\n") + "\n};\n");
writeGeneratedText(path.join(root,"shared/lookup-global.js"),globalLookup(collections,gameProjects,run("dailyWords"),randomExcluded));
publishContentShards();
console.log(index.length + " shared words in " + Object.keys(projects).length + " collections");
