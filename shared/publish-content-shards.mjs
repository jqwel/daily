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
const browseReader = "games/fieldbook/browse-index.js";
const bookFront = "shared/game-titles/front/";
const readerFiles = ["shared/example-word.js","shared/game-sources.js","games/fieldbook/evidence.js","games/fieldbook/source-reader.js",browseReader];
const staticScript = /(\bsrc=["'])([^"']+)(["'])/g;
const sourceReader = "games/fieldbook/source-reader.js";
const sourceReaderReference = /(\bsrc=["'])(?:source-reader\.js|hashed\/source-reader\.[a-f0-9]{24}\.js)(["'])/g;
const loaderReference = /(\bsrc=["'](?:\.\.\/)*(?:shared\/)?)(?:words\.js|hashed\/words\.[a-f0-9]{24}\.js)(["'])/g;
const skippedFolders = new Set(["hashed","local-source","node_modules","playwright-report","test-results","todo"]);
const shared = {
    "shared/game-catalogue":numeric,
    "shared/game-words":numeric,
    "shared/example-words":/^(?:dictionary|sentences|words)-\d+\.js$/,
    "shared/word-links":numeric,
    "shared/game-source-groups":/\.js$/,
};
const gta = "games/gta-vi/lexicon";
const gtaGroups = {
    [gta]:/^(?:simplified-lines|standalone)\.js$/,
    [gta+"/occurrences"]:numeric,
    [gta+"/source-index/chunks"]:numeric,
    [gta+"/local-source/chunks"]:numeric,
};
const sourceFiles = /^(?:book|translation-notes|pack-sources|source-ids|reviewed-lines|supplement|mirror)\.js$/;

function fieldbookGroups(project) {
    return {
        [project]:sourceFiles,
        [project+"/evidence"]:numeric,
        [project+"/source-packs"]:/^(?:ids|reviewed)-\d+\.js$/,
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
                    if ((canonical!==browseReader && !canonical.startsWith(bookFront)) || !Object.hasOwn(readers,canonical))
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
    for (const name of [...readerFiles,...fronts]) {
        const file = path.join(root,name);
        if (!existsSync(file)) continue;
        const dir = path.join(path.dirname(file),"hashed"), stem = path.basename(file,".js");
        mkdirSync(dir,{recursive:true});
        const hash = writeVersion(dir,stem,readFileSync(file,"utf8").replaceAll("\r\n","\n"));
        readers[name] = hash;
        outputs.push({dir,accept:file=>file === stem+".js",keep:new Set([versionedName(stem,hash)])});
    }
}

function publish(folder, accept) {
    const dir = path.join(root,folder);
    if (!existsSync(dir)) return;
    const output = path.join(dir,"hashed");
    const files = readdirSync(dir,{withFileTypes:true})
        .filter(file=>file.isFile() && accept.test(file.name)).map(file=>file.name).sort();
    if (!files.length && !existsSync(output)) return;
    mkdirSync(output,{recursive:true});
    const index = Object.create(null), keep = new Set();
    for (const name of files) {
        const content = readFileSync(path.join(dir,name),"utf8").replaceAll("\r\n","\n");
        const stem = name.slice(0,-3);
        index[name] = writeVersion(output,stem,content);
        keep.add(versionedName(stem,index[name]));
    }
    const manifest = "document.currentScript.records = "+JSON.stringify(index)+";\n";
    if (folder.includes("/local-source/")) {
        // The optional private copy must be usable without changing a tracked file.
        writeChanged(path.join(output,"index.js"),manifest);
        return {dir:output,accept:name=>name === "index.js" || accept.test(name),keep};
    }
    const hash = writeVersion(output,"index",manifest);
    keep.add(versionedName("index",hash));
    return {dir:output,accept:name=>name === "index.js" || accept.test(name),keep,hash};
}

function publishAreas(areas) {
    const groups = {...shared,...gtaGroups};
    for (const project of readdirSync(path.join(root,"games"),{withFileTypes:true})) {
        const folder = "games/"+project.name;
        if (project.isDirectory() && existsSync(path.join(root,folder,"book.js")) &&
            existsSync(path.join(root,folder,"evidence")))
            Object.assign(groups,fieldbookGroups(folder));
    }
    const all = !areas.length || areas.includes("all");
    const belongs = (folder,area)=>folder === area || folder.startsWith(area+"/");
    for (const area of areas)
        if (area !== "all" && !Object.keys(groups).some(folder=>belongs(folder,area)))
            throw Error("Unknown shard area: "+area);
    const updates = new Map(), outputs = [];
    for (const [folder,accept] of Object.entries(groups)) {
        if (all || areas.some(area=>belongs(folder,area))) {
            const result = publish(folder,accept);
            if (!result) continue;
            if (result.hash) updates.set(folder,result.hash);
            outputs.push(result);
        }
    }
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
    const updated = source.replace(revisions,"const shardIndexes = Object.freeze("+JSON.stringify(ordered)+");")
        .replace(readerDeclaration,"const readerVersions = Object.freeze("+JSON.stringify(readers)+");");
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
    for (const files of outputs) prune(files);
}

export function publishContentShards(...areas) {
    // Concurrent publishers must not prune assets that another publisher is about to reference.
    const lock = path.join(root,"shared/.content-shards.tmp");
    const descriptor = openSync(lock,"wx");
    try {
        publishAreas(areas);
    } finally {
        closeSync(descriptor);
        unlinkSync(lock);
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url))
    publishContentShards(...process.argv.slice(2));
