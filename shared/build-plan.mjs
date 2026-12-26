// 构建收据只在发布和验收都成功后切换。任何未识别的变化进入常规构建。
import {existsSync,readFileSync,readdirSync} from "node:fs";
import {createHash} from "node:crypto";
import path from "node:path";
import {fileStamp} from "./review-snapshot.mjs";
import {native,invoke,executable} from "./native.mjs";
import {writeChanged} from "./write-generated-text.mjs";

export const senseFile="games/fieldbook/shared-senses.json";
const skip=new Set([".git","node_modules","target","test-results","playwright-report","__pycache__","todo","assets","fonts"]);
export function fileInventory(root) {
    const files=native ? JSON.parse(invoke(["inventory"],undefined,root)) : Object.create(null);
    function visit(dir) {
        for (const item of readdirSync(path.join(root,dir),{withFileTypes:true})) {
            const name=dir?dir+"/"+item.name:item.name;
            if (item.isDirectory()) {
                if (!item.name.startsWith(".")&&!skip.has(item.name)) visit(name);
            } else if (!/^(?:test-|bench\.)/.test(item.name) &&
                (/\.(?:m?js|json|html|wasm)$/.test(item.name)||item.name===".retire-shards.tmp")) {
                files[name]=fileStamp(path.join(root,name));
            }
        }
    }
    if (!native) visit("");
    else files[".local-game-inputs/native-engine"]=fileStamp(executable);
    for (const name of ["de-en.json","de-actors.json","de-map.json","de-cn.json","de-names.json","cp-subtitles.json","sims-strings.txt"]) {
        for (const dir of ["test-results",".local-game-inputs/review-snapshots"]) {
            files[dir+"/"+name]=fileStamp(path.join(root,dir,name));
        }
    }
    return files;
}

export function changes(before,after) {
    return [...new Set([...Object.keys(after),...Object.keys(before)])].filter(key=>before[key]!==after[key]);
}

const hash=value=>createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function buildPlan(root,options) {
    const dir=path.join(root,".local-game-inputs/build-cache");
    const file=path.join(dir,"build-state.json");
    const deferred=options.has("--defer-publish"), full=options.has("--full");
    const initial=fileInventory(root);
    const previous=!full && !deferred && existsSync(file)?JSON.parse(readFileSync(file,"utf8")):null;
    const trusted=previous?.state?.files && previous.state.senses && previous.state.summary &&
        previous.node===process.version && previous.check===hash(previous.state);
    const dirty=trusted?changes(previous.state.files,initial):null;
    const old=trusted ? previous.state : null;
    const senses=()=>JSON.parse(readFileSync(path.join(root,senseFile),"utf8"));
    const signature=rows=>Object.fromEntries(Object.entries(rows).map(([k,v])=>[k,hash(v)]));
    const current=dirty?.length===1 && dirty[0]===senseFile ? senses() : null;
    function save(summary) {
        if (deferred) return;
        const files=fileInventory(root);
        const concurrent=changes(initial,files).filter(f=>{
            if (f.endsWith(".mjs") || f.startsWith(".local-game-inputs/") || f.startsWith("test-results/")) return true;
            if (f.endsWith(".json")) return !/^shared\/(?:lookup-project-order|example-words\/(?:sentence-ids|gta-tokens|project-senses)|game-titles\/(?:text-baseline|browse\/[^/]+\/slots))\.json$/.test(f);
            if (!f.endsWith(".js") || f.includes("/hashed/")) return false;
            if (f.startsWith("games/")) return !/\/(?:reviewed-lines|(?:source-packs|evidence|occurrences|source-index\/chunks)\/[^/]+)\.js$/.test(f);
            return !/^shared\/(?:lookup(?:-meanings|-global|-random)?\.js|words\.js|word-index\.js|(?:game-titles|lookup-scopes|game-words|game-catalogue|example-words|source-pages|word-links|game-source-groups)\/)/.test(f);
        });
        if (concurrent.length) throw Error("构建时输入已变化，请重试 "+concurrent.join(", "));
        const state={files,summary,senses:signature(senses())};
        writeChanged(file,JSON.stringify({node:process.version,state,check:hash(state)})+"\n");
    }
    return {dirty,old,current,save,changedSenses:current?changes(old.senses,signature(current)):[]};
}
