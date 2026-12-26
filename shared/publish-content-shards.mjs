import {verifyStorage} from "./verify-storage.mjs";
import {shardManifest} from "./check-shard-diff.mjs";
import {native,invoke} from "./native.mjs";
import {writeSourcePages} from "./build-source-pages.mjs";
import {shardPattern,shards} from "./shard-store.mjs";
import {runInNewContext} from "node:vm";
import {gameAvailability,inactive,inactiveFolders} from "./game-projects.mjs";
import {publishReviewStatus} from "./review-status.mjs";
import {createHash} from "node:crypto";
import {closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, realpathSync, unlinkSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {writeChanged,writeGeneratedText} from "./write-generated-text.mjs";

const root = fileURLToPath(new URL("../",import.meta.url));
const numeric = /^\d+\.js$/;
const hashOf = content=>createHash("sha256").update(content).digest("hex").slice(0,24);
const versionedName = (name,hash)=>name+"."+hash+".js";
const versionedFile = /^(.+)\.[a-f0-9]{24}\.js$/;
const revisions = /const shardIndexes = Object\.freeze\((\{[^\n]*\})\);/;
const readerDeclaration = /const readerVersions = Object\.freeze\((\{[^\n]*\})\);/;
const staticReaders = new Set(["games/fieldbook/browse-index.js","shared/word-index.js","shared/game-library.js","shared/game-word.js","games/fieldbook/book.js"]);
const bookFront = "shared/game-titles/front/";
const readerFiles = ["shared/lookup-random.js","shared/game-titles/meaning-index.js","shared/example-word.js","shared/game-sources.js","games/fieldbook/evidence.js","games/fieldbook/source-reader.js",...staticReaders];
const staticScript = /(\bsrc=["'])([^"']+)(["'])/g;
const sourceReader = "games/fieldbook/source-reader.js";
const sourceReaderReference = /(\bsrc=["'])(?:source-reader\.js|hashed\/source-reader\.[a-f0-9]{24}\.js)(["'])/g;
const loaderReference = /(\bsrc=["'](?:\.\.\/)*(?:shared\/)?)(?:words\.js|hashed\/words\.[a-f0-9]{24}\.js)(["'])/g;
const skippedFolders = new Set(["hashed","local-source","node_modules","playwright-report","test-results","todo","target"]);
const shared = Object.fromEntries(["game-catalogue","game-words","example-words","word-links","game-source-groups","source-pages"]
    .map(name=>["shared/"+name,shardPattern("shared/"+name)]));
const gta = "games/gta-vi/lexicon";
const gtaGroups = {
    [gta]:/^(?:simplified-lines|standalone)\.js$/,
    [gta+"/occurrences"]:shardPattern(gta+"/occurrences"),
    [gta+"/source-index/chunks"]:shardPattern(gta+"/source-index/chunks"),
    [gta+"/local-source/chunks"]:numeric,
};
const sourceFiles = /^(?:book|translation-notes|pack-sources|source-ids|reviewed-lines|supplement|mirror)\.js$/;

function fieldbookGroups(project) {
    return {
        [project]:sourceFiles,
        [project+"/evidence"]:shardPattern(project+"/evidence"),
        [project+"/source-packs"]:shardPattern(project+"/source-packs"),
    };
}

function writeVersion(dir, name, content) {
    const hash = hashOf(content);
    const destination = path.join(dir,versionedName(name,hash));
    if (!existsSync(destination)) writeGeneratedText(destination,content);
    else if (readFileSync(destination,"utf8").replaceAll("\r\n","\n") !== content)
        throw Error("Content hash collision: "+destination);
    return hash;
}

function prune({dir,accept,keep}) {
    const relative = path.relative(realpathSync(root),realpathSync(dir));
    if (!relative || relative === ".." || relative.startsWith(".."+path.sep) || path.isAbsolute(relative))
        throw Error("Generated shard directory is outside the workspace: "+dir);
    for (const file of readdirSync(dir,{withFileTypes:true})) {
        const version = versionedFile.exec(file.name);
        if (file.isFile() && version && accept(version[1]+".js") && !keep.has(file.name))
            unlinkSync(path.join(dir,file.name));
    }
}

function publishPageReferences(dir, hash, readers) {
    for (const entry of readdirSync(dir,{withFileTypes:true})) {
        const file = path.join(dir,entry.name);
        if (entry.isDirectory() && !entry.name.startsWith(".") && !skippedFolders.has(entry.name))
            publishPageReferences(file,hash,readers);
        if (entry.isFile() && entry.name.endsWith(".html")) {
            const text = readFileSync(file,"utf8");
            const updated = text.replace(loaderReference,`$1hashed/words.${hash}.js$2`)
                .replace(staticScript,(match,prefix,src,suffix)=>{
                    const requested=path.relative(root,path.resolve(dir,src)).split(path.sep).join("/");
                    const canonical=requested.replace(/\/hashed\/([^/]+)\.[a-f0-9]{24}\.js$/,"/$1.js");
                    if ((!staticReaders.has(canonical) && !canonical.startsWith(bookFront)) || !Object.hasOwn(readers,canonical))
                        return match;
                    const asset=path.join(root,path.dirname(canonical),"hashed",versionedName(path.basename(canonical,".js"),readers[canonical]));
                    return prefix+path.relative(dir,asset).split(path.sep).join("/")+suffix;
                });
            if (text !== updated) writeGeneratedText(file,updated);
        }
    }
}

function publishReaders(readers, outputs) {
    const books=path.join(root,bookFront);
    const fronts=existsSync(books) ? readdirSync(books,{withFileTypes:true})
        .filter(file=>file.isFile() && file.name.endsWith(".js")).map(file=>bookFront+file.name) : [];
    for (const key of Object.keys(readers)) if (key.startsWith(bookFront) && inactive(path.basename(key,".js"))) delete readers[key];
    for (const name of [...readerFiles,...fronts]) {
        if (name.startsWith(bookFront) && inactive(path.basename(name,".js"))) continue;
        const file = path.join(root,name);
        if (!existsSync(file)) continue;
        const dir = path.join(path.dirname(file),"hashed"), stem = path.basename(file,".js");
        mkdirSync(dir,{recursive:true});
        const hash = writeVersion(dir,stem,readFileSync(file,"utf8").replaceAll("\r\n","\n"));
        readers[name] = hash;
        outputs.push({dir,accept:file=>file === stem+".js",keep:new Set([versionedName(stem,hash)])});
    }
}

function prepare(folder, accept) {
    const dir = path.join(root,folder);
    if (!existsSync(dir)) return;
    const output = path.join(dir,"hashed");
    const single = shardPattern(folder);
    // 分页作品只加载来源包。完整 ID 表和复核表留给离线工具，避免再次打包。
    const packed = accept===sourceFiles && runInNewContext(
        readFileSync(path.join(dir,"book.js"),"utf8")+"\ngameBook.sourceIdPageSize");
    const files = shards.names(dir)
        .filter(name=>accept.test(name) && !(packed && ["source-ids.js","reviewed-lines.js"].includes(name)));
    if (!files.length && !existsSync(output)) return;
    mkdirSync(output,{recursive:true});
    const versions = shards.versions(dir,files);
    return {folder,dir,output,accept,single,versions};
}

function writeFiles({dir,output,folder,versions}) {
    const index=Object.fromEntries(Object.keys(versions).map(name=>
        [name,writeVersion(output,name.slice(0,-3),shards.text(path.join(dir,name)))]));
    const manifest = "document.currentScript.records = "+JSON.stringify(index)+";\n";
    if (!folder.includes("/local-source/")) return {index,hash:writeVersion(output,"index",manifest)};
    writeChanged(path.join(output,"index.js"),manifest);
    return {index,hash:null};
}

function publish({dir,output,accept,single,versions},{index,hash}) {
    const keep=new Set(Object.entries(index).map(([name,v])=>versionedName(name.slice(0,-3),v)));
    if (hash) keep.add(versionedName("index",hash));
    return {dir:output,accept:name=>name === "index.js" || accept.test(name),keep,hash,retire:single ? ()=> {
        for (const [name,version] of Object.entries(index))
            if (!versions[name]) shards.retire(path.join(dir,name),version);
        shards.finish(dir);
    } : null};
}

// 清退仅移除发布器生成的单作索引，保留作者资料、原始语料和暂存进度。
function pruneInactiveBooks() {
    for (const id of Object.keys(gameAvailability)) {
        const paths = [
            ["shared/game-titles/front",name=>name===id+".js"],
            ["shared/game-titles/front/hashed",name=>versionedFile.exec(name)?.[1]===id],
            ["shared/game-titles/pools",name=>name===id+".js"],
            ["shared/lookup-scopes",name=>name===id+".js" || (id==="gta" && name==="missions.js")],
            ["shared/game-titles/browse/"+id,name=>/^(?:(?:\d+|scene|channel|type|order|global-ids)\.js|slots\.json)$/.test(name)]
        ];
        for (const [folder,accept] of paths) {
            const dir=path.join(root,folder);
            if (!existsSync(dir)) continue;
            if (realpathSync(dir)!==path.join(realpathSync(root),folder)) throw Error("清退目录不能使用链接 "+folder);
            for (const file of readdirSync(dir,{withFileTypes:true}))
                if (file.isFile() && accept(file.name)) unlinkSync(path.join(dir,file.name));
        }
    }
}

async function publishAreas(areas,catalogue,affected) {
    const groups = inactive("gta") ? {...shared} : {...shared,...gtaGroups};
    for (const project of readdirSync(path.join(root,"games"),{withFileTypes:true})) {
        const folder = "games/"+project.name;
        if (!inactiveFolders.has(folder) && project.isDirectory() && existsSync(path.join(root,folder,"book.js")) &&
            existsSync(path.join(root,folder,"evidence")))
            Object.assign(groups,fieldbookGroups(folder));
    }
    const all = !areas.length || areas.includes("all");
    const belongs = (folder,area)=>folder === area || folder.startsWith(area+"/");
    for (const area of areas)
        if (area !== "all" && !Object.keys(groups).some(folder=>belongs(folder,area)))
            throw Error("Unknown shard area: "+area);
    const updates = new Map(), outputs = [];
    const pending=[];
    let start=performance.now();
    const measure=key=>{
        const now=performance.now();
        console.log(JSON.stringify({publishStage:key,elapsedMillis:Math.round(now-start),rssBytes:process.memoryUsage.rss()}));
        start=now;
    };
    if (!affected) await writeSourcePages(root,catalogue);
    measure("source-pages");
    for (const [folder,accept] of Object.entries(groups)) {
        if (all || (!affected && folder==="shared/source-pages") || areas.some(area=>belongs(folder,area))) {
            const spec=prepare(folder,accept);
            if (spec) pending.push(spec);
        }
    }
    const prepared=native && JSON.parse(invoke(["prepare-shards"],
        JSON.stringify(Object.fromEntries(pending.map(({folder,versions})=>[folder,versions]))),root));
    for (const spec of pending) {
        const result=publish(spec,native ? prepared[spec.folder] : writeFiles(spec));
        if (result.hash) updates.set(spec.folder,result.hash);
        outputs.push(result);
    }
    measure("prepare");
    // Switch the browser entry only after every new file and manifest is available.
    const loader = path.join(root,"shared/words.js");
    const source = readFileSync(loader,"utf8");
    const current = source.match(revisions);
    const currentReaders = source.match(readerDeclaration);
    if (!current || !currentReaders) throw Error("Missing generated shard index declaration");
    const indexes = all ? {} : JSON.parse(current[1]);
    for (const [folder,hash] of updates) indexes[folder] = hash;
    const ordered = Object.fromEntries(Object.keys(indexes).sort().map(folder=>[folder,indexes[folder]]));
    const readers = JSON.parse(currentReaders[1]);
    publishReaders(readers,outputs);
    // 代表例句的交集表很小。直接指向同一份已核验的文件，省去一次串行请求。
    const groupFolder="shared/game-source-groups";
    const usage=shardManifest(file=>readFileSync(path.join(root,file),"utf8"),groupFolder,indexes[groupFolder])["usage.js"];
    if (!usage) throw Error("缺少代表例句交集表");
    readers[groupFolder+"/usage.js"]=usage;
    const loaderText = source.replace(revisions,"const shardIndexes = Object.freeze("+JSON.stringify(ordered)+");")
        .replace(readerDeclaration,"const readerVersions = Object.freeze("+JSON.stringify(readers)+");");
    globalThis.gc?.();
    const updated = publishReviewStatus(root,loaderText,catalogue,affected);
    measure("review");
    globalThis.gc?.();
    const output = path.join(root,"shared/hashed");
    mkdirSync(output,{recursive:true});
    const version = writeVersion(output,"words",updated.replaceAll("\r\n","\n"));
    writeChanged(loader,updated);
    publishPageReferences(root,version,readers);
    const readerPage = path.join(root,"games/fieldbook/source-reader.html");
    if (readers[sourceReader] && existsSync(readerPage)) {
        const content = readFileSync(readerPage,"utf8");
        writeChanged(readerPage,content.replace(sourceReaderReference,`$1hashed/source-reader.${readers[sourceReader]}.js$2`));
    }
    outputs.push({dir:output,accept:name=>name === "words.js",keep:new Set([versionedName("words",version)])});
    for (const files of outputs) files.retire?.();
    for (const files of outputs) prune(files);
    if (all) {
        pruneInactiveBooks();
        console.log(JSON.stringify({storage:verifyStorage(root)}));
    }
    measure("switch");
    const patch = path.join(root,"shared/game-titles/search-updates.js");
    const fronts = Object.keys(readers).filter(key=>key.startsWith(bookFront));
    if (existsSync(patch) && fronts.length && fronts.every(key=>
        readFileSync(path.join(root,key),"utf8").includes('"searchUpdates":null'))) unlinkSync(patch);
}

export function publishContentShards(...areas) {
    return publishWithLock(areas);
}

export function publishWordIndex(catalogue) {
    return publishWithLock([],catalogue);
}

export function publishSenseChanges(affected) {
    return publishWithLock(["shared/game-catalogue"],undefined,affected);
}

async function publishWithLock(areas,catalogue,affected) {
    // Concurrent publishers must not prune assets that another publisher is about to reference.
    const lock = path.join(root,"shared/.content-shards.tmp");
    const deadline = performance.now() + 10000;
    const delay = new Int32Array(new SharedArrayBuffer(4));
    let descriptor;
    while (descriptor === undefined) {
        try { descriptor = openSync(lock,"wx"); }
        catch (error) {
            if (error.code !== "EEXIST" || performance.now() >= deadline) throw error;
            Atomics.wait(delay,0,0,100);
        }
    }
    try {
        await publishAreas(areas,catalogue,affected);
    } finally {
        closeSync(descriptor);
        unlinkSync(lock);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    await publishContentShards(...process.argv.slice(2));
