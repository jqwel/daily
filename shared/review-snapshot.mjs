import {createHash} from "node:crypto";
import {readFileSync,readdirSync,statSync} from "node:fs";
import path from "node:path";
import {gameProfiles} from "./game-projects.mjs";
import {shardRevisions} from "./check-shard-diff.mjs";
import {authoredExampleIndex,parseAssignment} from "./word-review-sources.mjs";

const pairs="games/gta-vi/lexicon/local-game-examples.js";
const authored=[...gameProfiles.values()].filter(p=>p.authored);

// 不可变分片由发布清单寻址。可编辑输入比较文件标识、大小、变更时间和写入时间。
export function fileStamp(file) {
    const stat=statSync(file,{bigint:true,throwIfNoEntry:false});
    return stat ? [stat.dev,stat.ino,stat.size,stat.ctimeNs,stat.mtimeNs].join("/") : null;
}

export function reviewStamp(root,loader) {
    const read=name=>readFileSync(path.join(root,name),"utf8");
    const dirs=name=>readdirSync(path.join(root,name)).sort();
    const revisions=shardRevisions(loader??read("shared/words.js"));
    const hash=createHash("sha256");
    const add=(...args)=>hash.update(JSON.stringify(args));
    const record=file=>add(file,fileStamp(path.join(root,file)));
    for (const folder of ["shared/game-catalogue","shared/game-words","shared/example-words"]) {
        const id=revisions[folder];
        add(folder,id);
        if (id) record(folder+"/hashed/index."+id+".js");
    }
    add(read("shared/word-index.js"));
    for (const name of dirs("shared/lookup-scopes")) record("shared/lookup-scopes/"+name);
    for (const name of dirs("shared/game-catalogue")) {
        if (/^\d+\.js$/.test(name)||name===".retire-shards.tmp") record("shared/game-catalogue/"+name);
    }
    const sources=[pairs,...authored.map(p=>p.authored)];
    const local=JSON.stringify(sources.map(file=>[file,fileStamp(path.join(root,file))]));
    add(local);
    return {stamp:hash.digest("hex"),local};
}

// 只将来源定位和本地对照句放在本地数据库里，绝不进入公开分片。
export function refreshLocal(db,root,local) {
    if (db.prepare("SELECT local FROM view_stamp").get()?.local===local) return;
    db.exec("DELETE FROM local_examples");
    const insert=db.prepare("INSERT INTO local_examples VALUES(?,?,?)");
    for (const [file,stamp] of JSON.parse(local)) {
        if (!stamp) continue;
        const source=readFileSync(path.join(root,file),"utf8").replace(/^\ufeff/,"");
        if (file===pairs) {
            for (const [word,pair] of Object.entries(parseAssignment(source).value)) insert.run(file,word,JSON.stringify(pair));
        } else {
            for (const [key,id] of authoredExampleIndex(JSON.parse(source)).byQuote) insert.run(file,key,JSON.stringify(id));
        }
    }
}

export function localExamples(db) {
    const lookup=db.prepare("SELECT value FROM local_examples WHERE file=? AND key=?");
    const read=(file,key)=>JSON.parse(lookup.get(file,key)?.value??"null");
    return {authoredId:read,localPair:word=>read(pairs,word)};
}
