import {test} from "node:test";
import assert from "node:assert/strict";
import {mkdirSync,mkdtempSync,writeFileSync,rmSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {catalogueParts} from "./build-game-words.mjs";
import {shardCounts,catalogueBucket} from "./words.js";
import {withReviewIndex} from "./review-index.mjs";

test("跨项目组合词按原顺序去重，源变化重建，失败不替换可用版本",t=>{
    const parent=fileURLToPath(new URL("../.local-game-inputs/",import.meta.url));
    mkdirSync(parent,{recursive:true});
    const dir=mkdtempSync(path.join(parent,"review-index-test-"));
    t.after(()=>rmSync(dir,{recursive:true}));
    mkdirSync(path.join(dir,"shared"));
    const write=(name,text)=>writeFileSync(path.join(dir,"shared",name+".js"),text+"\n");
    write("words","const shardIndexes = Object.freeze({});");
    mkdirSync(path.join(dir,"shared/lookup-scopes"));
    mkdirSync(path.join(dir,"shared/game-catalogue"));
    const games=["iron","cast"].map(word=>[word,[],[],[["gta"]]]);
    for (const [file,text] of catalogueParts(games,{shardCounts,catalogueBucket}))
        writeFileSync(path.join(dir,"shared/game-catalogue",file),text);
    const change=project=>{
        write("word-index",'const gameWordProjects = {"gta":"GTA"};\nconst lookupScopeFiles = '+
            JSON.stringify({[project]:"subject.js",gta:"gta.js",examples:"examples.js"})+";");
        write("lookup-scopes/subject",'document.currentScript.records = [["Cast iron"]];');
        write("lookup-scopes/gta",'document.currentScript.records = [["iron"],["cast"]];');
        write("lookup-scopes/examples",'document.currentScript.records = [["cast"]];');
    };
    const read=()=>withReviewIndex(dir,index=>[...index.terms(["cast","iron","cast iron"])]);
    change("atlas");
    const first=[["atlas",["Cast iron"]],["gta",["iron"]],["gta",["cast"]],...games.map(row=>[null,row])];
    assert.deepEqual(read(),first);
    assert.deepEqual(read(),first);
    assert.throws(()=>withReviewIndex(dir,()=>change("games")),/变化/);
    assert.equal(read()[0][0],"games");
    write("lookup-scopes/subject","invalid");
    assert.throws(read,/项目词库格式/);
    change("atlas");
    assert.deepEqual(read(),first);
});
