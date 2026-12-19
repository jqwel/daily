// 验收直接读取页面引用的版本，防止暂存文件掩盖缺失或损坏的发布内容。
import {createHash} from "node:crypto";
import {existsSync,readFileSync,readdirSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {decodeSentenceIds} from "./build-example-words.mjs";
import {shardManifest,shardRevisions} from "./check-shard-diff.mjs";
import {gameProfiles} from "./game-projects.mjs";
import {libraryData,compareLibrary} from "./library-data.mjs";
import {shardPattern} from "./shard-store.mjs";
import {shardCounts} from "./words.js";
import {native,invoke} from "./native.mjs";

export function verifyLibrary(root,collections,catalogue) {
    if (collections && catalogue) compareLibrary(root,collections,catalogue);
    else libraryData(root);
}

export function verifyFolder(root,folder,hash,batch) {
    const read=name=>readFileSync(path.join(root,name),"utf8").replaceAll("\r\n","\n");
    const manifest=shardManifest(read,folder,hash);
    const expected=new Set(["index."+hash+".js"]);
    const pattern=shardPattern(folder);
    for (const [name,version] of Object.entries(manifest)) {
        if (pattern && !pattern.test(name)) throw Error("未知分片 "+folder+"/"+name);
        const file=name.slice(0,-3)+"."+version+".js";
        if (batch) batch[folder+"/"+name]=version;
        else if (!createHash("sha256").update(read(folder+"/hashed/"+file)).digest("hex").startsWith(version))
            throw Error("发布分片内容损坏 "+folder+"/"+file);
        expected.add(file);
    }
    if (pattern) {
        for (const name of readdirSync(path.join(root,folder)))
            if (pattern.test(name) || name===".retire-shards.tmp") throw Error("遗留暂存文件 "+folder+"/"+name);
        for (const name of readdirSync(path.join(root,folder,"hashed")))
            if (/\.[a-f0-9]{24}\.js$/.test(name) && !expected.has(name)) throw Error("未引用分片 "+folder+"/"+name);
    }
    return manifest;
}

export function verifyStorage(root) {
    for (const name of ["shared/game-catalogue.js","shared/lookup-index.js"])
        if (existsSync(path.join(root,name))) throw Error("冗余汇总索引 "+name);
    const read=file=>readFileSync(path.join(root,file),"utf8");
    const indexes=shardRevisions(read("shared/words.js"));
    const folders=new Map();
    const batch=native ? Object.create(null) : null;
    let files=0;
    for (const [folder,hash] of Object.entries(indexes)) {
        const manifest=verifyFolder(root,folder,hash,batch);
        folders.set(folder,manifest);
        files+=Object.keys(manifest).length;
    }
    if (batch) invoke(["verify-files"],JSON.stringify(batch),root);
    if (!folders.get("shared/game-source-groups")?.["usage.js"]) throw Error("缺少跨游戏例句分组");
    for (const {id,page,fieldbookNotes} of gameProfiles.values()) {
        const game=path.posix.dirname(page);
        const required=id==="gta" ? ["lexicon/occurrences","lexicon/source-index/chunks"]
            : fieldbookNotes ? ["evidence"] : [];
        for (const sub of required) {
            const key=game+"/"+sub;
            if (!Object.keys(folders.get(key) ?? {}).length) throw Error("缺少作品出处分片 "+key);
        }
        if (fieldbookNotes) {
            const files=folders.get(game);
            const packs=folders.get(game+"/source-packs");
            if (!files?.["book.js"] || !(packs?.["ids-0.js"] || files["source-ids.js"])) throw Error("缺少出处编号 "+game);
            if (packs?.["ids-0.js"] && (files["source-ids.js"] || files["reviewed-lines.js"])) throw Error("重复打包出处 "+game);
        }
    }
    const ids=decodeSentenceIds(read("shared/example-words/sentence-ids.json"));
    function requireParts(folder,groups) {
        const manifest=folders.get("shared/"+folder);
        let count=0;
        for (const [prefix,size] of groups) for (let i=0;i<size;i++) {
            const name=prefix+i+".js";
            if (!manifest || !Object.hasOwn(manifest,name)) throw Error("发布清单缺少 "+folder+"/"+name);
            count++;
        }
        if (Object.keys(manifest).length!==count) throw Error("多余的分片 "+folder);
    }
    requireParts("game-catalogue",[["",shardCounts.catalogue]]);
    requireParts("game-words",[["",shardCounts.definitions]]);
    requireParts("word-links",[["",shardCounts.links]]);
    requireParts("source-pages",[["",shardCounts.sourcePages]]);
    requireParts("example-words",[["words-",shardCounts.examples],["dictionary-",shardCounts.examples],["sentences-",Math.ceil(ids.length/1024)]]);
    return {folders:folders.size,files,sentenceIds:ids.length};
}

if (import.meta.main) {
    const root=fileURLToPath(new URL("../",import.meta.url));
    const report=verifyStorage(root);
    verifyLibrary(root);
    console.log(JSON.stringify(report));
}
