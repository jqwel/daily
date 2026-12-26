import {test} from "node:test";
import assert from "node:assert/strict";
import {compactSearch} from "./build-book-indexes.mjs";

test("搜索增量达到词库十分之一或 512 KiB 时合并",()=>{
    assert.equal(compactSearch(0,0,0),false);
    assert.equal(compactSearch(10000,999,524287),false);
    assert.equal(compactSearch(10000,1000,1000),true);
    assert.equal(compactSearch(10000,1,524288),true);
    assert.equal(compactSearch(70599,9959,1857780),true);
});
