// Check the catalogue and all lazy definition shards against the registered game collections.
import {shardSnapshot} from "./check-shard-diff.mjs";
import {reportTarget} from "./report-target.mjs";
import assert from "node:assert/strict";
import {randomGameExclusions} from "./build-global-lookup.mjs";
import {projectFileKey} from "./build-game-words.mjs";
import {verifyBookIndex} from "./verify-book-index.mjs";
import {libraryData} from "./library-data.mjs";
import {locationPages,shards} from "./shard-store.mjs";
import vm from "node:vm";

const saveReport = reportTarget(process.argv.slice(2));
const report = saveReport ? [] : null;

const read = name => shards.text(new URL(name,import.meta.url));
const context = vm.createContext({atob});
const load = (file, expression) => vm.runInContext(read(file)+"\n"+expression,context);
const projects = load("word-index.js","gameWordProjects");
const data = libraryData();
const catalogue = vm.runInContext(data.lookup+"\ndailyLookupCollections",context);
const words = load("words.js","dailyWords");
const {formatMeaning} = load("../games/fieldbook/lexicon-ui.js","gameLexiconUI");
assert.equal(formatMeaning("n. 少量 / vt. 控制 / bite 的过去式、过去分词（咬）"),
    "n. 少量\nvt. 控制\nbite 的过去式、过去分词（咬）");
assert.equal(formatMeaning("vt.& vi. 催促 / hustle 的现在分词"),"vt. 催促\nvi. 催促\nhustle 的现在分词");
assert.equal(formatMeaning("v. 立基于（base的过去式和过去分词）"),"v. 立基于\nbase的过去式和过去分词");
assert.equal(formatMeaning("cut 的过去分词或过去式"),"cut 的过去分词或过去式");
assert.equal(formatMeaning("run 的复数、第三人称单数"),"run 的复数\nrun 的第三人称单数");
assert.equal(formatMeaning("is / was 表示「是」；Mr. A. 是称呼。"),"is / was 表示「是」；Mr. A. 是称呼。");
const links = Array.from({length:words.shardCounts.links},(_,bucket)=>records("word-links/"+bucket+".js"));
const phrases = Object.create(null);
for (const [bucket,part] of links.entries()) {
    for (const kind of ["exact","phrases"])
        for (const word of Object.keys(part[kind])) assert.equal(words.linkBucket(word),bucket,word);
    Object.assign(phrases,part.phrases);
}
const swiss = catalogue.atlas.find(([word])=>word==="Cheese fondue");
assert.ok(swiss);
assert.ok(phrases.fondue.some(([id,word,href])=>id==="atlas" && word===swiss[0] && href===swiss[1]));
assert.ok(phrases["cheese fondue"].some(([id,word])=>id==="games" && words.spelling(word)==="fondue"));
assert.ok(!phrases.fond?.some(([id,word])=>id==="atlas" && word===swiss[0]));
const iron = catalogue.elements.find(([word])=>words.spelling(word)==="iron");
assert.ok(phrases["cast iron"].some(([id,word,href])=>id==="elements" && word===iron[0] && href===iron[1]));
assert.ok(phrases.iron.some(([id,word])=>id==="games" && words.spelling(word)==="cast iron"));
const expected = new Map();
const titleSpellings = new Map();
for (const id of Object.keys(projects)) {
    assert.ok(catalogue[id]?.length,id);
    titleSpellings.set(id,new Set(catalogue[id].map(([word])=>word)));
    for (const [word] of catalogue[id]) {
        const key = words.spelling(word);
        if (!expected.has(key)) expected.set(key,new Set());
        expected.get(key).add(id);
    }
}
const glossary = new Map(vm.runInContext(data.games+"\ngameCatalogueRows",context).map(([word,,senses,listings])=>[words.spelling(word),{senses,listings}]));
assert.equal(glossary.size,expected.size);
// The fast lookup projections must resolve to the same published data as the full catalogues.
function records(file) {
    const script = {currentScript:{}};
    vm.runInNewContext(read(file),{document:script});
    return script.currentScript.records;
}
// Use the shipped shards and the reader's grouping before taking page slices.
const sources = load("game-sources.js","mergedGameSources");
const feed = (id,keys)=>({member:{id},total:keys.length,keys:()=>keys});
const grouped = (feeds,usage)=>sources.groupedRecords(feeds,file=>records(file.slice("shared/".length)),usage);
const sprinterGta = feed("gta",[32626639,32667968,32678627,40322211,40346908]);
const sprinterDisco = feed("disco-elysium",["523/17"]);
const sprinterGroups = await grouped([sprinterGta,sprinterDisco]);
assert.deepEqual(Array.from(sprinterGroups,group=>group.length),[1,2,2,1]);
assert.deepEqual(Array.from(sprinterGroups[2],r=>r.offset),[3,4]);
assert.equal((await grouped([sprinterGta])).length,3);
assert.equal((await grouped([sprinterDisco])).length,1);
// The same English at distant positions and in another game keeps all three credits on page one.
const sameAcrossPages = feed("gta",[185349,...Array.from({length:21},(_,i)=>i),50767428]);
const crossGame = await grouped([sameAcrossPages,feed("cyberpunk-2077",["3205829464387133440:female"])]);
assert.equal(crossGame.length,22);
assert.deepEqual(Array.from(crossGame[0],r=>[r.feed.member.id,r.offset]),[["gta",0],["gta",22],["cyberpunk-2077",0]]);
assert.equal(crossGame.slice(20).length,2);
assert.equal(crossGame.flat().length,24);
// Each translation tier respects title order, including untranslated credits on a shared sentence.
const mixedGta=feed("gta",[732255,185349,1384436]);
const mixedCyber=feed("cyberpunk-2077",["3205829464387133440:female","planner:attribute.body"]);
const mixedDisco=feed("disco-elysium",["20/22","523/17"]);
const mixed=await grouped([mixedGta,mixedCyber,mixedDisco]);
assert.deepEqual(Array.from(mixed,group=>group.map(r=>r.feed.member.id+":"+r.offset).join(",")),[
    "gta:1,cyberpunk-2077:0","cyberpunk-2077:1","disco-elysium:1","gta:0","gta:2","disco-elysium:0"
]);
// The translated side of a shared sentence may also be a word-specific local translation.
mixedGta.translated=()=>false;
mixedCyber.translated=()=>true;
const promoted=await grouped([mixedGta,mixedCyber]);
assert.deepEqual(Array.from(promoted[0],r=>r.feed.member.id),["cyberpunk-2077","gta"]);
assert.deepEqual(Array.from(promoted,group=>group[0].offset),[0,1,0,2]);
// The same licensed example can be a source on another page, or independent in a different scope.
let matched = 0;
const usage = {english:"Cut it out!",matched() { matched++; }};
await grouped([feed("gta",[...Array.from({length:21},(_,i)=>i),1886897])],usage);
assert.equal(matched,1);
await grouped([sprinterDisco],usage);
assert.equal(matched,1);
await grouped([feed("gta",[1886897])],usage);
assert.equal(matched,2);
const comeNear = feed("cyberpunk-2077",["3205829464387133440:female","1897985373717929988:female"]);
const useTranslation = {english:"Don't come near me.",translation:"别靠近我。",matched() {}};
assert.deepEqual(Array.from(await grouped([comeNear]),group=>group[0].offset),[0,1]);
assert.deepEqual(Array.from(await grouped([comeNear],useTranslation),group=>group[0].offset),[1,0]);
const fullRows = new Map(vm.runInContext("gameCatalogueRows",context).map(row=>[words.spelling(row[0]),row]));
const randomExcluded = randomGameExclusions(fullRows.values(),words);
for (const word of ["@vicecityPD","Martin Wiklund","Wiklund","mxmtoon","Raney Shockne","Barksy","marina",
    "Jake Wesley Rogers","Wesley","Rico Nasty","kinks"])
    assert.ok(randomExcluded.has(words.spelling(word)),word);
for (const word of ["9-5","performer","affixed","bylines","fondue","point guard"]) {
    assert.ok(fullRows.has(words.spelling(word)),word);
    assert.ok(!randomExcluded.has(words.spelling(word)),word);
}
function verifyRandomPositions(id,rows) {
    const gameOrExample = id === "games" || id === "examples" || Object.hasOwn(projects,id);
    const expected = [];
    if (gameOrExample) rows.forEach(([word],i)=>{
        if (randomExcluded.has(words.spelling(word))) expected.push(i);
    });
    assert.deepEqual(Array.from(rows.randomExcluded || []),expected,id+" random candidates");
}
const scopeFiles = vm.runInContext("lookupScopeFiles",context);
assert.deepEqual(Object.keys(scopeFiles).sort(),Object.keys(catalogue).sort());
const exactLinks = new Map();
for (const [id,file] of Object.entries(scopeFiles)) {
    const rows = records("lookup-scopes/"+file);
    verifyRandomPositions(id,rows);
    assert.equal(JSON.stringify(rows),JSON.stringify(catalogue[id]),id);
    if (id==="examples") continue;
    for (const row of rows) {
        const spelling = words.spelling(row[0]);
        const href = id==="gta" ? "games/gta-vi/index.html#entry="+encodeURIComponent(typeof row[3]==="string" ? row[3] : words.key(row[0])) : row[1];
        if (!exactLinks.has(spelling)) exactLinks.set(spelling,[]);
        exactLinks.get(spelling).push([id,href]);
    }
}
const gameDirectory = read("../games/index.html");
const directoryOrder = [...gameDirectory.matchAll(/<a class="topic-row" href="([^"]+)"/g)]
    .map(([,href])=>"games/"+href);
const profiles = vm.runInContext("gameProfiles",context);
assert.deepEqual(Object.keys(profiles).sort(),Object.keys(projects).sort());
assert.deepEqual(Object.keys(profiles).filter(id=>id!=="missions").map(id=>"games/"+(id==="gta" ? "gta-vi" : id)+"/index.html"),
    directoryOrder.slice(1),"作品资料应按游戏图鉴排列");
for (const [spelling,refs] of exactLinks) {
    const actual = Array.from(words.destinations(links[words.linkBucket(spelling)],spelling));
    assert.equal(JSON.stringify([...actual].sort()),JSON.stringify(refs.length>1 ? [...refs].sort() : []),spelling);
    const ranks = actual.map(([,href])=>directoryOrder.indexOf(href.split("#",1)[0])).filter(rank=>rank>=0);
    assert.deepEqual(ranks,[...ranks].sort((a,b)=>a-b),spelling+" game directory order");
}
assert.equal(links.reduce((count,part)=>count+Object.keys(part.exact).length,0),
    [...exactLinks.values()].filter(refs=>refs.length>1).length);
const versions=shardSnapshot(name=>read("../"+name));
const meaningRows = records("lookup-meanings.js");
assert.equal(meaningRows.length,fullRows.size);
assert.equal(new Set(meaningRows.map(row=>row[0])).size,fullRows.size);
for (const [key,...senses] of meaningRows)
    assert.deepEqual(senses,Array.from(fullRows.get(key)[2],row=>row[1]),key);
let partitionSize = 0;
for (let i=0;i<words.shardCounts.catalogue;i++) {
    for (const row of records("game-catalogue/hashed/"+i+"."+versions["shared/game-catalogue/"+i+".js"]+".js")) {
        const key=words.spelling(row[0]);
        assert.equal(words.catalogueBucket(key),i,key);
        assert.equal(JSON.stringify(row),JSON.stringify(fullRows.get(key)),key);
        partitionSize++;
    }
}
assert.equal(partitionSize,fullRows.size);
const globalGroups = records("lookup-global.js");
for (const [id,rows,excluded] of globalGroups) {
    if (excluded) rows.randomExcluded=excluded;
    verifyRandomPositions(id,rows);
}
// 全量对照各专题、游戏空槽、署名排除和纯例句候选，防止局部抽样漏掉整段词形。
const randomLayout=records("lookup-random.js");
const randomSlots=load("lookup/pool.js","randomSlots");
const slots=JSON.parse(read("game-titles/browse/games/slots.json"));
for (const examples of [false,true]) {
    const pool=randomSlots(randomLayout,examples);
    const wanted=globalGroups.filter(([id])=>examples||id!=="examples").flatMap(([id,rows])=>
        rows.filter(([word])=>id!=="games"||!randomExcluded.has(words.spelling(word)))
            .map(([word])=>id+"/"+words.spelling(word)));
    assert.equal(pool.total,wanted.length);
    const actual=Array.from({length:pool.total},(_,rank)=>{
        const [id,position]=pool.locate(rank);
        return id+"/"+(id==="games"?slots[position]:words.spelling(catalogue[id][position][0]));
    });
    assert.deepEqual(actual.sort(),Array.from(wanted).sort());
}
const mergedRows = globalGroups.filter(([id])=>id==="games").flatMap(([,rows])=>rows);
assert.equal(mergedRows.length,expected.size);
assert.equal(new Set(mergedRows.map(([word])=>words.spelling(word))).size,expected.size);
const counts = new Map();
for (const [id,rows] of Object.entries(catalogue)) if (Object.hasOwn(projects,id)) {
    for (const row of rows) {
        const key = words.spelling(row[0]);
        counts.set(key,(counts.get(key) || 0) + (id === "gta" ? row[2] : row.at(-1)?.count || 0));
    }
}
const ranked = [...counts].filter(([,count])=>count).sort((a,b)=>b[1]-a[1]);
const stars = words.frequencyScale(ranked.map(([,count])=>count));
for (const [word,count,rank,rating] of mergedRows) {
    const key = words.spelling(word);
    assert.equal(count,counts.get(key),key);
    if (count) { assert.equal(ranked[rank][0],key,key); assert.equal(rating,stars(count),key); }
}
const library = load("game-library.js","gameLibrary");
const openBrowse = load("../games/fieldbook/browse-index.js","gameBrowse.open");
let globalIDs;
for (const id of ["games",...library.titles]) {
    const items = library.collection(id);
    const front = records("game-titles/front/"+projectFileKey(id)+".js");
    const ids=await verifyBookIndex({scope:id,items,front,words,open:openBrowse,read,globalIDs});
    if (id==="games") globalIDs=ids;
    const book = library.openBook(id,front);
    const displayed = row=>[row.word,row.ipa,row.gloss,row.count,row.rating,[...row.members].map(m=>m.id)];
    assert.equal(book.total,items.length,id);
    assert.equal(JSON.stringify(book.items.map(displayed)),JSON.stringify(items.slice(0,100).map(displayed)),id);
    assert.equal(JSON.stringify(book.scenes),JSON.stringify([...new Set(items.flatMap(row=>row.scenes.map(s=>s.scene)))]),id);
    assert.equal(JSON.stringify(records("../"+front.pool)),JSON.stringify(items.map(row=>row.word)),id);
    for (const row of items) assert.equal(front.ratings.find(([min])=>row.count>=min)?.[1] || null,row.rating,row.word);
    if (id==="games") continue;
    const local = new Set(items.map(i=>i.spelling));
    for (const memberId of Object.keys(projects).filter(key=>library.owner(key)===id)) {
        for (const [word] of catalogue[memberId]) assert.ok(local.has(words.spelling(word)),memberId+": "+word);
    }
    for (const item of items) {
        assert.equal(item.senses,library.entry(item.word).senses,item.word);
        for (const m of item.members) {
            assert.equal(library.owner(m.id),id);
            if (m.id!=="missions") assert.ok(titleSpellings.get(m.id).has(m.word),m.id+": "+item.word);
        }
    }
}
// Literal overlap is a triage signal. A free translation can correctly convey a sense without it.

const fields = values => values.map(value=>String(value).replace(/[\t\r\n]+/g," ")).join("\t")+"\n";
if (report !== null) report.push(fields(["词形","游戏","例句类型","英文例句","中文译文及校注","共享释义","收录词频"]));
function chineseClues(senses) {
    const clues = new Set();
    for (const [,sense] of senses) for (const [run] of sense.matchAll(/\p{Script=Han}+/gu)) {
        const chars = [...run];
        if (chars.length === 1) clues.add(run);
        for (let i=1;i<chars.length;i++) clues.add(chars[i-1]+chars[i]);
    }
    return [...clues];
}
let total = 0, bilingual = 0, located = 0, flagged = 0;
const locatorPacks = new Map();
const locationPage = locationPages(new URL("../games/date-everything/",import.meta.url));
for (let bucket=0; bucket<words.shardCounts.definitions; bucket++) {
    const script = read("game-words/"+bucket+".js");
    const definitions = JSON.parse(script.slice("document.currentScript.records = ".length).trim().slice(0,-1));
    for (const [key,[ipa,examples,registers,evidence,metadata]] of Object.entries(definitions)) {
        const members = expected.get(key);
        const {senses,listings} = glossary.get(key);
        assert.deepEqual(new Set(listings.map(row=>row[0])),members,key);
        assert.equal(words.definitionBucket(key),bucket,key);
        assert.ok(members?.size && ipa.length && !ipa.some(v=>!v || v.includes("ɹ")),key);
        for (const group of [senses,examples]) {
            assert.deepEqual(new Set(group.flatMap(([ids])=>ids)),members,key);
            assert.equal(new Set(group.map(([,value])=>JSON.stringify(value))).size,group.length,key);
        }
        for (const id of members) {
            const [primary,count,locations] = metadata[id];
            assert.ok(examples[primary]?.[0].includes(id),key+" primary example "+id);
            if (id === "missions" || id === "miami") continue;
            assert.ok(Number.isSafeInteger(count) && count>0,key+" total records "+id);
            const data = evidence[id];
            if (locations) {
                const [folder,start,size] = locations;
                assert.equal(folder,"games/"+id+"/locations",key);
                assert.ok(!data && Number.isSafeInteger(start) && start>=0 && Number.isSafeInteger(size) && size>0,key);
                const ids = new Set();
                for (let offset=start;offset<start+count;offset++) {
                    const file=folder+"/"+Math.floor(offset/size)+".js";
                    if (!locatorPacks.has(file)) locatorPacks.set(file,id==="date-everything" ? locationPage(Math.floor(offset/size)) : records("../"+file));
                    const [locator,place] = locatorPacks.get(file)[offset%size];
                    assert.ok(locator && place && !ids.has(locator),key+" unique source locations");
                    ids.add(locator);
                }
                continue;
            }
            assert.ok(data?.length,key+" source locators "+id);
            assert.ok(id==="gta" ? count===data.reduce((a,b)=>a+b,0) : count>=data.length,key+" evidence count "+id);
            if (id === "gta") assert.ok((data.length === 3 || (data.length === 4 && data[3] > 0)) &&
                data.every(n=>Number.isSafeInteger(n) && n >= 0),key);
            else for (const [rid,place,,index] of data) {
                assert.ok(rid && place && (index===null || examples[index]?.[0].includes(id) && examples[index][1][1]),key);
                if (index===null) assert.ok(count===data.length && data.every(row=>row[3]===null),key+" locator coverage "+id);
            }
        }
        for (const [ids,note] of registers) assert.ok(ids.every(id=>members.has(id)) && note[0] && note[1],key);
        const clues = report === null ? null : chineseClues(senses);
        for (const [ids,[label,en,zh,credit,ref,note,scene]] of examples) {
            if (scene) assert.ok(scene.length===2 || (scene.length===3 && Array.isArray(scene[2])),key+" local scene");
            assert.ok(label,key);
            if (ref) {
                assert.ok(ref[0] && ref[1]?.length===2 && Number.isSafeInteger(ref[1][1]),key+" paired game record");
                located++;
            } else {
                assert.ok(en?.trim() && (/\p{Script=Han}/u.test(zh || "") || /\p{Script=Han}/u.test(note?.[1] || "")),key+" bilingual example");
                bilingual++;
                if (clues) {
                    const translation = [zh,note?.[1]].filter(Boolean).join(" · ");
                    if (!clues.some(clue=>translation.includes(clue))) {
                        const frequency = listings.reduce((n,row)=>n+row[1],0);
                        report.push(fields([key,ids.map(id=>projects[id]).join("、"),label,en,translation,senses.map(row=>row[1]).join(" / "),frequency]));
                        flagged++;
                    }
                }
            }
            if (label === "用法例句") assert.ok(credit?.[0] > 0,key);
        }
        total++;
    }
}
assert.equal(total,expected.size);
if (report !== null) {
    saveReport(report.join(""));
    console.log(flagged+" literal mismatches queued for context review");
}
console.log(total+" game spellings, "+bilingual+" bilingual examples, "+located+" paired game references and cross-project fondue links verified");
