// Publish project metadata separately from on-demand links and search catalogues.
import {execFileSync} from "node:child_process";
import flags from "./build-node-args.json" with {type:"json"};
import {shards} from "./shard-store.mjs";
import {appendFileSync, existsSync, mkdirSync, readdirSync} from "node:fs";
import {writeChanged} from "./write-generated-text.mjs";
import {writeLookup} from "./build-lookup.mjs";
import {writeRandomIndex} from "./build-random-index.mjs";
import {directoryOrder,browserProfiles,inactive,inactiveFolders,gameAvailability} from "./game-projects.mjs";
import {buildCache,deferredExamples} from "./build-cache.mjs";
import {buildPlan} from "./build-plan.mjs";
import {parseAssignment} from "./word-review-sources.mjs";
import {nativeCatalogue} from "./native-catalogue.mjs";
import {native} from "./native.mjs";
import {patchSenses} from "./patch-senses.mjs";
import {prepareSourcePages} from "./build-source-pages.mjs";
import {writeBookIndexes} from "./build-book-indexes.mjs";
import {verifyLibrary} from "./verify-storage.mjs";
import {globalLookup, lookupRows, randomGameExclusions} from "./build-global-lookup.mjs";
import {gameDefinitions, gtaDefinition, projectFileKey} from "./build-game-words.mjs";
import {exampleVocabulary} from "./build-example-words.mjs";
import {writeSourcePacks} from "../games/fieldbook/build-source-packs.mjs";
import {publishWordIndex} from "./publish-content-shards.mjs";
import path from "node:path";
import vm from "node:vm";
import {fileURLToPath, pathToFileURL} from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));
const args=process.argv.slice(2);
const reviewAt=args.indexOf("--review-report");
const reviewFile=reviewAt<0 ? null : args.splice(reviewAt,2)[1];
if (reviewAt>=0 && (!reviewFile || reviewFile.startsWith("--") || !existsSync(reviewFile) || args.includes("--defer-publish")))
    throw Error("--review-report 需要有效的校对报告，且必须在本次构建中发布");
const options=new Set(args);
if ([...options].some(flag=>!["--defer-publish","--full"].includes(flag))) throw Error("Unknown index build option");
const stages={};
const memory={};
let last=performance.now();
function mark(label) {
    const now=performance.now();
    stages[label]=Math.round(now-last);
    const {rss,heapUsed}=process.memoryUsage();
    memory[label]={rss,heapUsed};
    last=now;
}
// Rust 命令直接带参数进入。直接调用 Node 的自动化只在必要时重启一次，沿用已有发布锁。
const ready=!native || flags.every(flag=>process.execArgv.includes(flag));
const plan=ready ? buildPlan(root,options) : null;
mark("inventory");
const read = p => shards.text(path.join(root,p));
async function generate(resources) {
    const scope = vm.createContext({window: {}});
    const run = src => vm.runInContext(src, scope);
    const wordsAPI=run(read("shared/words.js")+"\ndailyWords");
    const {key,spelling:runSpelling} = wordsAPI;
    const cache=buildCache(root,options.has("--full"));
    const {linkBucket,shardCounts} = wordsAPI;
    const reviewedSenses=JSON.parse(read("games/fieldbook/shared-senses.json"));
    const gameProjects = inactive("gta") ? {} : {gta:"GTA VI", missions:"GTA VI · 场景"};
    const words = new Map();
    const inlineTerms = new Set();
    const collections = new Map();
    const projects = inactive("gta") ? {atlas:"世界地图"} : {atlas: "世界地图", gta: "GTA VI", missions: "GTA VI 场景"};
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
    if (!inactive("gta")) {
        const gtaReviews = Object.entries(JSON.parse(read(gta+"tools/frequency-review.json")));
        lookupLemmas.set("gta",new Map(gtaReviews.filter(([,item])=>item.lemma).map(([form,item])=>[form,item.lemma])));
    }
    const localExampleFile = gta + "lexicon/local-game-examples.js";
    let localPairs = !inactive("gta") && existsSync(path.join(root,localExampleFile)) ? parseAssignment(read(localExampleFile)).value : null;
    const commonInputs=[gameAvailability,cache.inputs(["shared/build-cache.mjs","shared/shard-store.mjs","shared/build-word-index.mjs","shared/build-game-words.mjs",
        "shared/word-model.mjs","shared/write-generated-text.mjs"]),
        read("shared/words.js").replace(/^    const (readerVersions|shardIndexes) = .*$/gm,"")];
    let assembler=native ? nativeCatalogue(root,wordsAPI,reviewedSenses,localPairs,resources) : null;
    let gameDetails=assembler??gameDefinitions(wordsAPI,reviewedSenses);
    let exampleIndex = assembler??deferredExamples(cache,()=>exampleVocabulary(root,wordsAPI,localPairs),
        [commonInputs,cache.inputs(["shared/build-example-words.mjs",localExampleFile])]);
    if (!inactive("gta")) {
        for (const file of ["lessons.js","missions.js","lexicon/usage.js"]) run(read(gta + file));
        const gtaSources=["data","pronunciations","extra-examples","example-translations","slang"]
            .map(file=>parseAssignment(read(gta+"lexicon/"+file+".js")).value);
        scope.gtaLexicon=gtaSources[0];
        const gameName = run("displayWord");
        const gameRows = gtaSources[0].rows;
        const frequencyRating = run("gameFrequencyScale")(gameRows);
        for (const row of gameRows) {
            const display = gameName(row[0]);
            gameDetails.add("gta",display,gtaDefinition(row,...gtaSources),
                {count:row[8],scene:gtaSources[0].notes[row[0]]?.[0] || "",channels:row[2].reduce((mask,n,i)=>n ? mask | (1<<i) : mask,0),locator:row[0]});
            const details = [frequencyRating(row[8]), row[8]];
            // Most records share their search key; retain the source spelling when accent folding changes it.
            if (key(display) !== row[0]) details.push(row[0]);
            add(display, "gta", gta + "index.html#entry=" + encodeURIComponent(row[0]), details);
        }
        delete scope.gtaLexicon;
        for (const [id, scenes] of [["missions", run("gameScenes")]]) {
            for (const scene of scenes) for (const w of scene.terms) {
                add(w.en, id, gta + "index.html#entry=" + encodeURIComponent(w.en));
                const examples = [["场景例句",w.example.replace(/[\[\]]/g,""),w.translation]];
                if (w.original && w.originalZh) examples.push(["游戏画面原文",w.original,w.originalZh]);
                const sample = examples.at(-1);
                sample[6] = [scene.zh, w.surface || "", scene.source, w.capture || "", w.phrases];
                gameDetails.add(id,w.en,{ipa:w.ipa.replaceAll("/",""),meaning:w.zh,examples},{count:0,scene:scene.zh,locator:scene.id,oldWord:w.id});
            }
        }

        for (const scene of run("[...miamiScenes,...gameScenes]"))
            exampleIndex.passage("GTA VI · 场景",scene.intro,scene.translation,gta+"index.html#scene/"+scene.id,"gta:scene:"+scene.id);
        for (const scene of run("miamiScenes")) for (const w of scene.terms)
            exampleIndex.passage("GTA VI · 场景例句",w.example.replace(/[\[\]]/g,""),w.translation,
                gta+"index.html#entry="+encodeURIComponent(w.en),"gta:term:"+scene.id+":"+(w.id ?? w.en));
    }
    const atlas = "meridian-atlas/";
    for (const f of ["installed-data.js", "places.js", "lookup-supplements.js", "supplement-media.js", "word-catalogue.js","word-examples.js"]) run(read(atlas + f));
    const mapWords = run("atlasWordCatalogue(window.EDITION, window.PLACES, LOOKUP_SUPPLEMENTS, SUPPLEMENT_MEDIA)");
    const atlasPlaces = run("new Map([...window.PLACES,...window.EDITION.places].map(p=>[p.id,p]))");
    const atlasExample = run("atlasExample"), atlasNames = run("window.EDITION.names");
    for (const w of mapWords.values()) {
        exampleIndex.definition(w.en,w.ipa,w.zh);
        add(w.en, "atlas", atlas + "index.html#term/" + w.id + "/" + encodeURIComponent(w.en), [w.zh]);
        const place = atlasPlaces.get(w.id);
        const [en,zh] = atlasExample(w,place?.name,atlasNames[w.id]?.zh ?? place?.name);
        exampleIndex.passage("世界地图",en,zh,atlas+"index.html#term/"+w.id+"/"+encodeURIComponent(w.en),
            "atlas:"+w.id+":"+runSpelling(w.en));
    }

    async function visit(dir) {
        for (const item of readdirSync(path.join(root, dir), {withFileTypes: true})) {
            if (item.name.startsWith(".") || item.name === "node_modules" || item.name === "assets" || item.name === "test-results" || item.name==="target") continue;
            const rel = path.posix.join(dir, item.name);
            if (item.isDirectory()) { if (!inactiveFolders.has(rel)) await visit(rel); continue; }
            if (item.name === "lookup-collection.mjs") {
                if (assembler && process.memoryUsage.rss()>420e6) globalThis.gc?.();
                const provider = globalThis.daily?.loadProvider(rel) ?? await import(pathToFileURL(path.join(root,rel)));
                const evaluate = (file, expression, fallback, globals) => {
                    const name = path.posix.join(dir,file);
                    if (fallback !== undefined && !shards.has(path.join(root,name))) return fallback;
                    const raw=read(name);
                    if (expression==="[dateEverythingEntries,dateEverythingLocationBlockSize]") {
                        const size=/^const dateEverythingLocationBlockSize = (\d+);/.exec(raw);
                        if (size) return [parseAssignment(raw.slice(size[0].length)).value,Number(size[1])];
                    }
                    if (expression==="gameEntries" || expression==="gameSourceIds" || /^gameEvidence\[\d+\]$/.test(expression)) {
                        const prefix=expression.startsWith("gameEvidence")?expression:"const "+expression;
                        if (raw.startsWith(prefix+" = ")) return JSON.parse(raw.slice(prefix.length+3).trim().replace(/;$/,""));
                    }
                    return vm.runInNewContext(raw + "\n" + expression,globals);
                };
                const {id,title,game,reviewed,words: entries,examples = [],definitions = []} = provider.default(evaluate);
                for (const [en,zh,href,sourceId] of examples) {
                    exampleIndex.passage(title,en,zh,path.posix.join(dir,href),sourceId && id + ":" + sourceId);
                }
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
                    writeChanged(path.join(root,dir,"reviewed-lines.js"),"const gameReviewedLines = " + JSON.stringify(reviewed) + ";\n");
                    const book = evaluate("book.js","gameBook");
                    if (book.sourceIdPageSize) writeSourcePacks(path.join(root,dir),book,
                        evaluate("source-ids.js","gameSourceIds"),reviewed);
                }
                for (const {word,href,aliases = [],count,definition,scene,channels,reviewId,ipa} of entries) {
                    if (game) gameDetails.add(id,word,definition,{count,scene:scene || "",channels});
                    const names = [...aliases,...(gameAliases.get(runSpelling(word)) || [])];
                    const metadata = count ? [...names, {count, rating:rating(count)}] : names;
                    if (reviewId) metadata.push({reviewId, ipa});
                    add(word,id,path.posix.join(dir,href),metadata);
                }
                continue;
            }
            if (item.name !== "index.html") continue;
            const html = read(rel);
            const project = html.match(/data-word-project="([^"]+)"/)?.[1];
            if (!project) continue;
            for (const [,attrs,en,zh] of html.matchAll(/<p\b([^>]*\blang="en"[^>]*)>([\s\S]*?)<\/p>\s*<p>([\s\S]*?)<\/p>/g)) {
                const id = attrs.match(/\bdata-review-id="([^"]+)"/)?.[1];
                exampleIndex.passage(project,...[en,zh].map(line=>line.replace(/<[^>]*>/g,"").replaceAll("&amp;","&")),rel,id);
            }
            projects[rel] = project;
            for (const match of html.matchAll(/data-word="([^"]+)"[^>]*data-meaning="([^"]+)"/g)) {
                add(match[1], rel, rel + "#entry=" + encodeURIComponent(match[1]), [match[2]]);
                inlineTerms.add(runSpelling(match[1]));
            }
        }
    }
    await visit("");
    mark("collect");
    projects.games = "游戏词典";
    if (assembler) globalThis.gc?.({type:"major",execution:"sync",flavor:"last-resort"});
    const catalogue = gameDetails.write(path.join(root,"shared","game-words"),exampleIndex.game);
    let exampleWords=assembler?.finish();
    if (assembler) {
        localPairs=null;
        assembler=gameDetails=exampleIndex=null;
    }
    // 数据转换、倒排索引和发布各自有独立的大型暂存表。CLI 允许在阶段之间回收。
    globalThis.gc?.();
    mark("catalogue");
    if (!options.has("--defer-publish")) prepareSourcePages(root,catalogue);
    // Use the same collection, ranking and star calculation as a full dictionary.
    scope.gameWordProjects = gameProjects;
    scope.gameProfiles = browserProfiles(gameProjects);
    const randomExcluded = randomGameExclusions(catalogue,wordsAPI);
    const bookDir="shared/game-titles/";
    cache.stage("books",[commonInputs,gameProjects,scope.gameProfiles,cache.inputs(["shared/build-book-indexes.mjs",
        "shared/game-library.js","shared/game-classifications.json"]),catalogue],
        ["browse","pools","front","text","text-baseline.json","search-updates.js","meaning-index.js"].map(file=>bookDir+file),()=>{
            const library=vm.runInNewContext(read("shared/game-library.js")+"\ngameLibrary",{
                dailyWords:wordsAPI,gameCatalogueRows:catalogue,gameProfiles:scope.gameProfiles});
            writeBookIndexes(root,library,wordsAPI);
        });
    mark("books");
    globalThis.gc?.();
    exampleWords??=exampleIndex.finish();
    mark("examples");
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
        writeChanged(path.join(root,orderFile),JSON.stringify(order,null,2)+"\n");
    }
    const scopeFiles = {};
    const scopeDir = path.join(root,"shared/lookup-scopes");
    mkdirSync(scopeDir,{recursive:true});
    for (const [id,rows] of collections) {
        const file = projectFileKey(id)+".js";
        scopeFiles[id] = file;
        const excluded = Object.hasOwn(gameProjects,id) || id === "examples" ? randomExcluded : null;
        writeChanged(path.join(scopeDir,file),"document.currentScript.records = "+lookupRows(rows,run("dailyWords"),excluded)+";\n");
    }
    writeChanged(path.join(root, "shared/word-index.js"), "const wordProjects = " + JSON.stringify(projects)
        + ";\nconst gameWordProjects = " + JSON.stringify(gameProjects)
        + ";\nconst gameProfiles = " + JSON.stringify(scope.gameProfiles)
        + ";\nconst lookupProjectOrder = " + JSON.stringify(order.filter(id=>Object.hasOwn(projects,id)))
        + ";\nconst lookupScopeFiles = " + JSON.stringify(scopeFiles)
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
        shards.stage(path.join(linkDir,bucket+".js"),"document.currentScript.records = {prefixes:" + JSON.stringify(prefixes)
            + ",patterns:" + JSON.stringify(patterns) + ",exact:{\n" + fields(exact)
            + "\n},phrases:{\n" + fields(part.phrases) + "\n}};\n");
    });
    shards.restrict(linkDir,name=>Number(name.slice(0,-3))<linkParts.length);
    writeChanged(path.join(root,"shared/lookup-global.js"),globalLookup(collections,gameProjects,run("dailyWords"),randomExcluded));
    writeRandomIndex(root,collections,gameProjects,catalogue,randomExcluded,wordsAPI);
    writeLookup();
    mark("links");
    words.clear();
    lookupLemmas.clear();
    globalThis.gc?.();
    verifyLibrary(root,collections,catalogue);
    mark("verifyLibrary");
    console.log(index.length + " shared words in " + Object.keys(projects).length + " collections");
    return {catalogue,cache,summary:{words:catalogue.length,exampleWords:exampleWords.length,
        projects:Object.keys(gameProjects),profiles:scope.gameProfiles}};
}

async function generateOnce() {
    const resources=[];
    let generated;
    try { generated=await generate(resources); }
    finally { for (const dispose of resources) dispose(); }
    globalThis.gc?.({type:"major",execution:"sync",flavor:"last-resort"});
    return generated;
}

async function rebuild() {
    const {catalogue,cache,summary}=await generateOnce();
    if (!options.has("--defer-publish")) await publishWordIndex(catalogue);
    mark("publish");
    cache.commit();
    return summary;
}
if (ready) await build();
else execFileSync(process.execPath,[...flags,import.meta.filename,...process.argv.slice(2)],{stdio:"inherit",windowsHide:true});

async function build() {
    let mode="rebuild",summary=plan.old?.summary;
    if (plan.dirty?.length===0) mode="unchanged";
    else if (plan.current && await patchSenses(root,plan,vm.runInNewContext(read("shared/words.js")+"\ndailyWords"))) mode="senses";
    else summary=await rebuild();
    mark(mode);
    if (reviewFile) {
        const {verifyReviewStatus}=globalThis.daily?.loadProvider("shared/verify-review-status.mjs") ?? await import("./verify-review-status.mjs");
        verifyReviewStatus(root,reviewFile);
    }
    if (mode!=="unchanged") plan.save(summary);
    mark("receipt");
    const metrics = {builtMillis:Date.now(),full:options.has("--full"),deferred:options.has("--defer-publish"),
        durationMillis:Math.round(performance.now()),peakBytes:process.resourceUsage().maxRSS*1024,
        words:summary.words,exampleWords:summary.exampleWords,projects:summary.projects,mode,stages,
        engine:native?"rust":"node",changed:plan.dirty?.length,changedSenses:plan.changedSenses,memory};
    const metricsDir=path.join(root,".local-game-inputs/metrics");
    mkdirSync(metricsDir,{recursive:true});
    appendFileSync(path.join(metricsDir,"builds.jsonl"),JSON.stringify(metrics)+"\n");
    console.log(JSON.stringify(metrics));
}
