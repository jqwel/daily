import {native,invoke} from "./native.mjs";
// 缓存只保存构建收据。源或输出有变化时走同一个生成函数，发布仍由原入口统一执行。
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,readFileSync,readdirSync,statSync} from "node:fs";
import path from "node:path";
import {writeChanged} from "./write-generated-text.mjs";

const digest = data=>createHash("sha256").update(data).digest("hex");

function fingerprint(root,files) {
    if (native && files.some(f=>f.startsWith("shared/game-titles/")))
        return invoke(["fingerprint"],JSON.stringify(files),root).trim();
    const entries=[];
    function visit(file) {
        const target=path.join(root,file);
        if (!existsSync(target)) entries.push([file,null]);
        else if (statSync(target).isFile()) entries.push([file,digest(readFileSync(target))]);
        else for (const entry of readdirSync(target,{withFileTypes:true}).sort((a,b)=>a.name.localeCompare(b.name,"en"))) {
            if ((entry.name==="hashed" && file!=="shared/example-words") || entry.name.endsWith(".tmp") || entry.isSymbolicLink()) continue;
            visit(path.posix.join(file,entry.name));
        }
    }
    files.forEach(visit);
    return digest(JSON.stringify(entries));
}

export function buildCache(root,full=false) {
    const folder=path.join(root,".local-game-inputs/build-cache");
    const pending=[];
    function stage(name,inputs,outputs,generate) {
        if (!/^[a-z-]+$/.test(name)) throw Error("无效构建步骤");
        const file=path.join(folder,name+".json");
        const source=digest(JSON.stringify([process.versions.node,inputs]));
        if (!full && existsSync(file)) {
            const receipt=JSON.parse(readFileSync(file,"utf8"));
            if (receipt.source===source && receipt.result===digest(JSON.stringify(receipt.value)) &&
                receipt.output===fingerprint(root,outputs)) {
                console.log("复用已校验的索引",name);
                return receipt.value;
            }
        }
        const value=generate() ?? null;
        pending.push({file,source,value,outputs});
        return value;
    }
    function commit() {
        mkdirSync(folder,{recursive:true});
        for (const {file,source,value,outputs} of pending) {
            const receipt={source,output:fingerprint(root,outputs),value,result:digest(JSON.stringify(value))};
            writeChanged(file,JSON.stringify(receipt)+"\n");
        }
    }
    return {stage,commit,inputs:files=>fingerprint(root,files)};
}

// 延后分词，先比较真实传入的例句与词条引用。只改释义或词频无需重建例句倒排表。
export function deferredExamples(cache,create,dependencies) {
    const calls=[], hash=createHash("sha256");
    function enqueue(method) {
        return (...args)=>{
            hash.update(JSON.stringify([method,...args])).update("\n");
            calls.push([method,args]);
        };
    }
    function finish() {
        return cache.stage("examples",[dependencies,hash.digest("hex")],["shared/example-words"],()=>{
            const target=create();
            target.prepare?.(calls);
            for (const [method,args] of calls) target[method](...args);
            calls.length=0;
            return target.finish();
        });
    }
    return {definition:enqueue("definition"),passage:enqueue("passage"),game:enqueue("game"),finish};
}
