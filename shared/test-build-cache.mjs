import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {buildCache,deferredExamples} from "./build-cache.mjs";

test("只有输入、输出和返回值均一致才能复用，未提交的构建不会取代上版",t=>{
    const parent=fileURLToPath(new URL("../.local-game-inputs/",import.meta.url));
    mkdirSync(parent,{recursive:true});
    const root=mkdtempSync(path.join(parent,"build-test-"));
    t.after(()=>rmSync(root,{recursive:true}));
    let count=0;
    function run(word,{full=false,commit=true}={}) {
        const cache=buildCache(root,full);
        const index=deferredExamples(cache,()=>{
            count++;
            const terms=[];
            return {game:value=>terms.push(value),finish:()=>terms};
        },"version");
        index.game(word);
        assert.deepEqual(index.finish(),[word]);
        if (commit) cache.commit();
    }
    run("cast");
    run("cast");
    assert.equal(count,1);
    run("iron",{commit:false});
    run("cast");
    assert.equal(count,2);
    run("cast",{full:true});
    assert.equal(count,3);
    mkdirSync(path.join(root,"shared/example-words"),{recursive:true});
    writeFileSync(path.join(root,"shared/example-words/words-1.js"),"changed\n");
    run("cast");
    assert.equal(count,4);
    run("iron");
    assert.equal(count,5);
});
