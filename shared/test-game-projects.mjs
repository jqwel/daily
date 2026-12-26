import assert from "node:assert/strict";
import {test} from "node:test";
import {existsSync,readFileSync} from "node:fs";
import vm from "node:vm";
import {browserProfiles,directoryOrder,gameProfiles,validateProject} from "./game-projects.mjs";
import {authoredExamplePath,gameSourcePath,gameReviewPages} from "./word-review-sources.mjs";

test("目录与每款游戏的资料对应，浏览器只接收展示字段",()=>{
    const pages=[...gameProfiles.values()].map(p=>p.page);
    assert.deepEqual(pages.sort(),[...directoryOrder.keys()].slice(1).sort());
    const script=readFileSync(new URL("word-index.js",import.meta.url),"utf8");
    const projects=vm.runInNewContext(script+"\ngameWordProjects");
    const profiles=browserProfiles(projects);
    assert.equal(JSON.stringify(profiles),vm.runInNewContext(script+"\nJSON.stringify(gameProfiles)"));
    for (const [id,profile] of gameProfiles) {
        assert.ok(Object.hasOwn(projects,id));
        assert.ok(profile.channels.length);
        assert.ok(!("source" in profiles[id]) && !("authored" in profiles[id]));
        for (const file of [gameSourcePath(id),authoredExamplePath(id)])
            if (file) assert.ok(existsSync(new URL("../"+file,import.meta.url)),file);
    }
    assert.deepEqual(gameReviewPages("pick up",["missions","gta"]),[
        "games/gta-vi/index.html#entry=pick%20up","games/all/index.html#entry=pick%20up",
        "shared/selection-lookup.html#pick%20up"
    ]);
    assert.equal(Object.keys(browserProfiles({"new-title":"新作",...projects})).at(-1),"new-title");
});

test("校验作品标识、出处类型和来源路径",()=>{
    const profile={id:"demo",channels:["对白","任务"]};
    assert.equal(validateProject("demo",profile).page,"games/demo/index.html");
    for (const invalid of [{id:"other"},{channels:["任务","任务"]},{localSource:"other"},
        {source:"games/../draft.json"},{authored:"D:/test.js"},{fieldbookNotes:true}])
        assert.throws(()=>validateProject("demo",{...profile,...invalid}));
});
