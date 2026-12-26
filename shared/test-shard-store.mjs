import assert from "node:assert/strict";
import {test} from "node:test";
import {createHash} from "node:crypto";
import {existsSync,mkdirSync,mkdtempSync,readFileSync,realpathSync,rmSync,unlinkSync,writeFileSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {shardStore} from "./shard-store.mjs";
import {shardManifest,shardRevisions} from "./check-shard-diff.mjs";
import {verifyFolder} from "./verify-storage.mjs";
import {orderedCatalogue,scopeRows} from "./library-data.mjs";
import {catalogueParts} from "./build-game-words.mjs";
import {catalogueBucket,shardCounts} from "./words.js";
import {decodeSentenceIds,encodeSentenceIds,sentenceKey} from "./build-example-words.mjs";

const hash=value=>createHash("sha256").update(value).digest("hex").slice(0,24);
const pack=value=>"document.currentScript.records = "+JSON.stringify(value)+";\n";

function fixture(t,folder="shared/game-words") {
    const local=fileURLToPath(new URL("../.local-game-inputs/",import.meta.url));
    mkdirSync(local,{recursive:true});
    const base=realpathSync(local);
    const root=mkdtempSync(path.join(base,"shard-store-"));
    t.after(()=>{
        const target=realpathSync(root);
        assert.equal(path.dirname(target),base);
        assert.match(path.basename(target),/^shard-store-\w+$/);
        rmSync(target,{recursive:true});
    });
    const dir=path.join(root,folder);
    const file=path.join(dir,"0.js");
    const loader=path.join(root,"shared/words.js");
    mkdirSync(path.dirname(loader),{recursive:true});
    mkdirSync(path.join(dir,"hashed"),{recursive:true});
    function publish(text) {
        const version=hash(text);
        const asset=path.join(dir,"hashed","0."+version+".js");
        writeFileSync(asset,text);
        const index=pack({"0.js":version});
        writeFileSync(path.join(dir,"hashed","index."+hash(index)+".js"),index);
        writeFileSync(loader,"const shardIndexes = Object.freeze("+JSON.stringify({[folder]:hash(index)})+");\n");
        return {asset,version,check:()=>verifyFolder(root,folder,hash(index))};
    }
    const content=pack(["one"]);
    return {dir,file,root,loader,content,publish,...publish(content),store:shardStore(root)};
}

test("重建复用同内容分片，发布切换后才清除完全相同的暂存文件",t=>{
    const {file,dir,asset,content,store,publish,version,check}=fixture(t);
    assert.deepEqual(store.entries(dir),[["0.js",asset]]);
    store.stage(file,content);
    assert.ok(!existsSync(file));
    check();
    const changed=pack(["two"]);
    store.stage(file,changed);
    assert.equal(store.text(file),changed);
    assert.deepEqual(store.entries(dir),[["0.js",file]]);
    assert.throws(check,/遗留暂存/);
    assert.throws(()=>store.retire(file,version),/保留/);
    assert.equal(readFileSync(file,"utf8"),changed);
    assert.throws(()=>store.retire(file,hash(changed)),/尚未引用/);
    const next=publish(changed);
    store.retire(file,next.version);
    store.finish(dir);
    assert.ok(!existsSync(file));
    assert.equal(store.text(file),changed);
    assert.throws(next.check,/未引用/);
});

test("拒绝路径越界、非分片清理、损坏清单和损坏载荷",t=>{
    const {store,dir,asset,file,check,version,content}=fixture(t);
    assert.throws(()=>store.retire(path.join(dir,"author.js"),version),/不允许/);
    const bad=pack({"../0.js":version});
    assert.throws(()=>shardManifest(()=>bad,"shared/game-words",hash(bad)),/entry/);
    assert.throws(()=>shardManifest(()=>bad,"../shared",hash(bad)),/manifest/);
    assert.throws(()=>shardManifest(()=>bad,"shared/game-words",version),/mismatch/);
    assert.throws(()=>shardRevisions(""),/Missing/);
    writeFileSync(asset,pack(["broken"]));
    assert.throws(check,/损坏/);
    assert.throws(()=>store.text(file),/不一致/);
    store.stage(file,content);
    assert.throws(()=>store.retire(file,version),/保留/);
    assert.ok(existsSync(file));
    unlinkSync(asset);
    assert.throws(check,/ENOENT/);
});

test("延迟发布的淘汰标记只对对应版本有效",t=>{
    const {store,root,dir,file,publish}=fixture(t);
    const stale=path.join(dir,"4.js"), author=path.join(dir,"notes.js");
    writeFileSync(stale,"generated");
    writeFileSync(author,"authored");
    assert.equal(store.has(file),true);
    store.restrict(dir,()=>false);
    assert.ok(!existsSync(stale) && existsSync(author));
    assert.equal(store.has(file),false);
    assert.throws(()=>store.text(file),/ENOENT/);
    assert.deepEqual(shardStore(root).entries(dir),[]);
    const next=publish(pack(["changed"]));
    const fresh=shardStore(root);
    assert.deepEqual(fresh.entries(dir),[["0.js",next.asset]]);
    fresh.finish(dir);
    assert.ok(!existsSync(path.join(dir,".retire-shards.tmp")));
});

test("隐藏作品可以从唯一的来源清单恢复，出现歧义时拒绝猜测",t=>{
    const {store,loader,root,file,publish,content}=fixture(t,"games/sample/evidence");
    writeFileSync(loader,"const shardIndexes = Object.freeze({});");
    assert.equal(store.text(file),content);
    publish(pack(["another"]));
    writeFileSync(loader,"const shardIndexes = Object.freeze({});");
    assert.throws(()=>shardStore(root).text(file),/无法确定/);
});

test("目录按首次收录顺序还原，逐作双向核对归属、重复词形和桶号",()=>{
    const one=["one",[],[],[["a"],["b"]]],two=["two",[],[],[["b"]]];
    const projects={a:1,b:1};
    const collections={a:scopeRows('document.currentScript.records = Object.assign([["one"]],{randomExcluded:[0]});'),
        other:[["ignored"]],b:[["two"],["one"]]};
    const parts=[...catalogueParts([two,one],{catalogueBucket,shardCounts}).values()].map(scopeRows);
    assert.deepEqual(orderedCatalogue(collections,projects,parts),[one,two]);
    assert.throws(()=>orderedCatalogue({...collections,b:[["two"]]},projects,parts),/缺少/);
    assert.throws(()=>orderedCatalogue({...collections,b:[["missing"]]},projects,parts),/缺失/);
    assert.throws(()=>scopeRows("document.currentScript.records = foo();"),/格式/);
    const bucket=catalogueBucket("one");
    parts[bucket].push(one);
    assert.throws(()=>orderedCatalogue(collections,projects,parts),/重复/);
    parts[bucket].pop();
    parts[(bucket+1)%parts.length].push(one);
    assert.throws(()=>orderedCatalogue(collections,projects,parts),/位置/);
});

test("例句编号兼容旧格式，跨块追加保序并拒绝残缺块、重复和非规范编码",()=>{
    const ids=Array.from({length:193},(_,i)=>sentenceKey("item "+i));
    for (const count of [0,1,95,96,97,192,193]) {
        const group=ids.slice(0,count);
        assert.deepEqual(decodeSentenceIds(JSON.stringify(group)),group);
        assert.deepEqual(decodeSentenceIds(encodeSentenceIds(group)),group);
    }
    const packed=JSON.parse(encodeSentenceIds(ids));
    assert.deepEqual(packed.blocks.slice(0,2),JSON.parse(encodeSentenceIds(ids.slice(0,192))).blocks);
    for (const blocks of [[packed.blocks[2],packed.blocks[1]],["???="],["YQ=="],[null],[""]])
        assert.throws(()=>decodeSentenceIds(JSON.stringify({...packed,blocks})),/损坏/);
    assert.throws(()=>decodeSentenceIds("{}"),/未知/);
    assert.throws(()=>encodeSentenceIds(["x"]),/无效/);
    assert.throws(()=>encodeSentenceIds([ids[0],ids[0]]),/重复/);
    assert.throws(()=>decodeSentenceIds(JSON.stringify([...ids,ids[0]])),/重复/);
});
