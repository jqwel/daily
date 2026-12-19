import assert from "node:assert/strict";
import {test} from "node:test";
import {classifications,gameTags,gameTerm,catalogueListing} from "./word-model.mjs";
import {randomGameExclusions} from "./build-global-lookup.mjs";
import {spelling} from "./words.js";

test("仅改写文案不改变随机资格和语域筛选",()=>{
    for (const text of ["表演署名","演出署名","口语"]) {
        const rows=["Wesley","@test","fondue"].map(word=>[word,"",[[["gta"],text]]]);
        assert.deepEqual([...randomGameExclusions(rows,{spelling})],["wesley","@test"]);
        assert.equal(gameTags.hasRegister("fondue"),false);
    }
    const tags=classifications({credits:["first"],register:["second"]});
    assert.ok(tags.hasRegister("second") && !tags.excludes("second"));
    assert.throws(()=>tags.validate(new Map([["first",1]])),/second/);
    assert.throws(()=>classifications({credits:["x","x"],register:[]}),/重复/);
});

test("独立作品与场景保留旧定位键，校验频次及主例句",()=>{
    const row={ipa:"wɝd",meaning:"词",examples:[["本站例句","A word.","一个词。"]]};
    const make=(id,count=1,primary=0)=>gameTerm(id,"Word",{...row,primary},{count,locator:"x",oldWord:"y"});
    assert.deepEqual(catalogueListing(make("missions",0),"word"),["missions",0,null,"",0,"x","y"]);
    assert.deepEqual(catalogueListing(make("gta"),"word"),["gta",1,null,"",0,"x"]);
    assert.deepEqual(catalogueListing(make("custom"),"word"),["custom",1,null,"",0,"Word"]);
    assert.throws(()=>make("custom",-1),/无效/);
    assert.throws(()=>make("custom",2,1),/无效/);
});
