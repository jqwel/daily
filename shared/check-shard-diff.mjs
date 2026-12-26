import {execFileSync} from "node:child_process";
import {createHash} from "node:crypto";
import {readFileSync,writeFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../",import.meta.url));
const shardHash = /^[0-9a-f]{24}$/;

export function shardRevisions(loader) {
    const raw=loader.match(/const shardIndexes = Object\.freeze\((\{[^\n]*\})\);/);
    if (!raw) throw Error("Missing shard index declaration");
    return JSON.parse(raw[1]);
}

export function shardManifest(read,folder,hash) {
    if (typeof hash!=="string" || !shardHash.test(hash) || !/^(?:[\w-]+\/)*[\w-]+$/.test(folder)) throw Error("Invalid shard manifest: "+folder);
    const file = folder+"/hashed/index."+hash+".js";
    const manifest = read(file).replaceAll("\r\n","\n");
    if (!createHash("sha256").update(manifest).digest("hex").startsWith(hash))
        throw Error("Shard manifest content hash mismatch: "+file);
    const raw=manifest.match(/^document\.currentScript\.records = (\{.*\});\n$/);
    if (!raw) throw Error("Invalid shard manifest format: "+file);
    const entries = JSON.parse(raw[1]);
    for (const [name,digest] of Object.entries(entries))
        if (typeof digest!=="string" || !shardHash.test(digest) || !/^[\w-]+\.js$/.test(name))
            throw Error("Invalid shard manifest entry: "+folder+"/"+name);
    return entries;
}

export function shardSnapshot(read, loader = read("shared/words.js")) {
    const files = Object.create(null);
    for (const [folder,hash] of Object.entries(shardRevisions(loader)))
        for (const [name,digest] of Object.entries(shardManifest(read,folder,hash))) files[folder+"/"+name] = digest;
    return files;
}

export function shardDiff(before,after) {
    const names = [...new Set([...Object.keys(before),...Object.keys(after)])].sort();
    const changes = {added:[],changed:[],removed:[]};
    for (const name of names) {
        const previous = before[name], current = after[name];
        if (previous === current) continue;
        changes[!previous ? "added" : !current ? "removed" : "changed"].push(name);
    }
    return changes;
}

function main([arg = "HEAD",file,expected]) {
    const current = shardSnapshot(name=>readFileSync(path.join(root,name),"utf8"));
    if (arg === "--snapshot") {
        if (!file) throw Error("Expected snapshot output path");
        writeFileSync(file,JSON.stringify(current,null,2)+"\n");
        return;
    }
    let previous;
    if (arg === "--from") previous = JSON.parse(readFileSync(file,"utf8"));
    else {
        if (file) throw Error("Use --from SNAPSHOT [EXPECTED_DIFF] or supply a single Git revision");
        const commit = execFileSync("git",["rev-parse","--verify","--end-of-options",arg+"^{commit}"],{cwd:root,encoding:"utf8"}).trim();
        previous = shardSnapshot(name=>execFileSync("git",["show",commit+":"+name],{cwd:root,encoding:"utf8"}));
    }
    const diff = shardDiff(previous,current);
    console.log(JSON.stringify(diff,null,2));
    if (expected) {
        const allowed = JSON.parse(readFileSync(expected,"utf8"));
        if (Object.entries(diff).some(([kind,names])=>JSON.stringify(names) !== JSON.stringify([...allowed[kind]].sort())))
            throw Error("Shard changes differ from the expected list");
    }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) main(process.argv.slice(2));
