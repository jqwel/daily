import {invoke} from "./native.mjs";
// 发布只缓存定位及回读摘要。每次都从同构表取完整原文，逐条重新核验证据和通过记录。
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,readFileSync} from "node:fs";
import path from "node:path";
import {fileInventory} from "./build-plan.mjs";
import {writeChanged} from "./write-generated-text.mjs";
import {shardRevisions} from "./check-shard-diff.mjs";

const digest=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");

export function publicationSources(root,loader) {
    const folder=path.join(root,".local-game-inputs/build-cache");
    const file=path.join(folder,"verified-originals.json");
    const stamp=()=>digest([process.version,shardRevisions(loader),Object.entries(fileInventory(root)).filter(([name])=>
        name.startsWith("games/") || name.startsWith("test-results/") || name.startsWith(".local-game-inputs/") ||
        name.endsWith(".mjs") || name==="shared/game-availability.json" || name==="shared/words.js")]);
    const input=stamp();
    const saved=existsSync(file)?JSON.parse(readFileSync(file,"utf8")):null;
    const fingerprint=files=>invoke(["fingerprint"],JSON.stringify(files),root).trim();
    const valid=saved?.input===input && Array.isArray(saved.files) &&
        saved.check===digest([input,saved.hashes,saved.files,saved.content]) &&
        fingerprint(saved.files)===saved.content;
    const paths=new Set(valid?saved.files:["shared/review-originals.mjs","shared/original-store.mjs","shared/words.js"]);
    const old=valid?saved.hashes:{};
    const hashes=Object.create(null);
    let reused=0;
    return {
        observe(file) {
            const relative=path.relative(root,file).split(path.sep).join("/");
            if (relative.startsWith("../") || path.isAbsolute(relative)) throw Error("原文路径越界");
            paths.add(relative);
        },
        read(member,save,resolve,evidence) {
            const key=digest([member,evidence]);
            if (old[key]) {
                const rows=save.previous(member);
                if (rows && digest(rows)===old[key]) {
                    hashes[key]=old[key];
                    reused++;
                    return rows;
                }
            }
            const rows=save(member,resolve());
            hashes[key]=digest(rows);
            return rows;
        },
        commit() {
            if (stamp()!==input) throw Error("校对期间原文输入变化，请重新构建");
            mkdirSync(folder,{recursive:true});
            const files=[...paths].sort(),content=fingerprint(files);
            if (valid && paths.size===saved.files.length && saved.content!==content)
                throw Error("原文内容在校验期间发生变化");
            writeChanged(file,JSON.stringify({input,hashes,files,content,check:digest([input,hashes,files,content])})+"\n");
            console.log(JSON.stringify({reviewedSources:Object.keys(hashes).length,reused}));
        }
    };
}
