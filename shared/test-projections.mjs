import assert from "node:assert/strict";
import {test} from "node:test";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import {changes} from "./build-plan.mjs";
import {pagePlan} from "./build-source-pages.mjs";
import {sameShape} from "./patch-senses.mjs";

const read=file=>readFileSync(new URL(file,import.meta.url),"utf8");
const {randomSlots,drawGlobal}=vm.runInNewContext(read("lookup/pool.js")+"\n({randomSlots,drawGlobal})",
    {atob,lookupScopeFiles:{atlas:"atlas.js"},dailyWords:{key:value=>value.toLowerCase()}});
const layout={sections:[["games",2,4,"CQ=="],["atlas",1,1,""],["examples",1,1,""]],pageSize:4,ratings:[[3,40]]};

test("候选位图跨空位、末尾和例句开关寻址，旧位置不能套用新词",async()=>{
    const slots=randomSlots(layout,false);
    assert.equal(slots.total,3);
    assert.deepEqual(Array.from(slots.locate(1)),["games",3]);
    assert.equal(slots.locate(3),undefined);
    assert.equal(randomSlots(layout,true).locate(3)[0],"examples");
    const index={
        scriptAt:async file=>file.endsWith("random.js")?layout:file.includes("atlas")?[["Iron"]]:[["iron",0,0,4],null,null,["zinc",0,0,3]],
        lookupItem:(id,[word,count,,rating])=>({id,word,count,rating,key:word.toLowerCase()})
    };
    const draw=(saved=[],refresh=false)=>drawGlobal(index,false,12,saved,refresh,()=>true);
    const rows=await draw();
    assert.equal(rows.length,2);
    assert.equal(rows.find(r=>r.word==="zinc").rating,40);
    assert.deepEqual((await draw(rows)).map(r=>r.word),rows.map(r=>r.word));
    assert.equal((await draw(rows,true)).length,2);
    assert.equal(await draw([{word:"stale",position:0,id:"games"}]),null);
});

test("翻译优先、跨作品复用同句和本机补充记录的顺序一致",()=>{
    const {plannedGroups}=vm.runInNewContext(read("game-sources.js")+"\nmergedGameSources");
    const data=[["a",[[false,"x"],[true],[true,"y"]]],["b",[[true,"x"],[false,"y"]]]];
    const feeds=data.map(([id,rows])=>({member:{id},total:rows.length}));
    feeds.push({member:{id:"c"},total:1,localGroups:()=>[{groupId:"x",translated:true}]});
    const groups=plannedGroups(feeds,pagePlan(data,true));
    assert.deepEqual(Array.from(groups,g=>Array.from(g,r=>r.feed.member.id+r.offset)),[["a1"],["a2","b1"],["b0","c0","a0"]]);
    assert.throws(()=>plannedGroups(feeds,{}),/不一致/);
});

test("增删依赖与改写归属必须使旧收据失效",()=>{
    assert.deepEqual(changes({a:"1",b:"1"},{b:"2",c:"1"}).sort(),["a","b","c"]);
    const rows=[[["abc"],"一"]];
    const signature=createHash("sha256").update(JSON.stringify(rows)).digest("hex");
    assert.equal(sameShape(rows,[[["abc"],"二"]],signature),true);
    assert.equal(sameShape(rows,[[["abc","def"],"二"]],signature),false);
    assert.equal(sameShape(rows,rows,"old"),false);
});

test("代表例句补译只提升命中的原文，其他作品无须加载编号或分组分片",async()=>{
    const {groupedRecords}=vm.runInNewContext(read("game-sources.js")+"\nmergedGameSources");
    const feeds=[
        {member:{id:"a"},total:2,keys:()=>["a0","a1"]},
        {member:{id:"b"},total:1,keys:()=>assert.fail("无关作品不应回查编号")}
    ];
    const plan=pagePlan([["a",[[false,"x"],[false]]],["b",[[true,"x"]]]],false);
    const load=file=>{
        assert.equal(file,"shared/game-source-groups/usage.js");
        return {test:[["a","a1"]]};
    };
    let matched=0;
    const observe=async translation=>Array.from(await groupedRecords(feeds,load,
        {english:"test",translation,matched:()=>matched++},plan),
        g=>Array.from(g,r=>r.feed.member.id+r.offset));
    assert.deepEqual(await observe(""),[["b0","a0"],["a1"]]);
    assert.deepEqual(await observe("译文"),[["a1"],["b0","a0"]]);
    assert.equal(matched,2);
});

function sourceWasm() {
    return vm.runInNewContext(read("lookup/wasm.js")+"\n"+read("lookup/accelerator.js")+
        "\n({sourceGroups,sourceOffsets})",{atob});
}

test("Wasm 分页保留组号 0、跨页署名、本地优先级和前一次查词的页表",()=>{
    const {sourceGroups,sourceOffsets}=sourceWasm();
    const {plannedGroups}=vm.runInNewContext(read("game-sources.js")+"\nmergedGameSources");
    const rows=[["a",Array.from({length:41},(_,i)=>[i!==0,i%20===0?"same":undefined])],
        ["b",[[true,"same"],[false,"more"]]]];
    for (const local of [false,true]) {
        const feeds=rows.map(([id,list])=>({member:{id},total:list.length}));
        if (local) feeds.push({member:{id:"c"},total:1,localGroups:()=>[{groupId:"same",translated:true}]});
        const plan=pagePlan(rows,local), expected=plannedGroups(feeds,plan);
        const pages=sourceGroups(feeds,plan);
        assert.equal(pages.length,expected.length);
        const offsets=sourceOffsets("\x00\x81\x01",2);
        sourceOffsets("\x01".repeat(80000),80000);
        assert.deepEqual(Array.from(offsets),[0,129]);
        const describe=groups=>Array.from(groups,g=>Array.from(g,({feed,offset})=>[feed.member.id,offset]));
        for (let i=0;i<expected.length;i+=20)
            assert.deepEqual(describe(pages.slice(i,i+20)),describe(expected.slice(i,i+20)));
    }
    const feeds=[{member:{id:"gta"},total:2}];
    for (const plan of [[2,[0,1,0,1],[]],[2,[],[0,3]],[2,[0],[]],[1,[],[]]])
        assert.throws(()=>sourceGroups(feeds,{gta:plan}),/出处/);
    assert.throws(()=>sourceOffsets("\x80",1),/出处/);
});

test("Wasm 被禁用时允许退回普通脚本",()=>{
    const {sourceGroups,sourceOffsets}=vm.runInNewContext(read("lookup/accelerator.js")+
        "\n({sourceGroups,sourceOffsets})",{WebAssembly:undefined});
    assert.equal(sourceGroups([{total:2}],{}),null);
    assert.equal(sourceOffsets("x",1),null);
});
