import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cpSync,existsSync,mkdirSync,mkdtempSync,readdirSync,readFileSync,realpathSync,writeFileSync} from "node:fs";
import {rm} from "node:fs/promises";
import path from "node:path";
import vm from "node:vm";
import {fileURLToPath} from "node:url";
import {decodeSentenceIds,sentenceKey,sentenceWords} from "./build-example-words.mjs";
import {shardDiff,shardSnapshot} from "./check-shard-diff.mjs";

const root = path.resolve(fileURLToPath(new URL("../",import.meta.url)));
const readFrom = dir=>name=>readFileSync(path.join(dir,name),"utf8");
const read = readFrom(root), baseline = shardSnapshot(read);
const words = vm.runInNewContext(read("shared/words.js")+"\ndailyWords");
const registryFile = "shared/example-words/sentence-ids.json";
const originalIds = decodeSentenceIds(read(registryFile));
const local = path.join(root,".local-game-inputs");
mkdirSync(local,{recursive:true});
const temp = realpathSync(local);
const fixture = mkdtempSync(path.join(temp,"daily-shard-locality-"));
const skip = new Set(["target","test-results","node_modules","__pycache__","local-source","local-game-examples.js","assets","fonts"]);

try {
    for (const item of readdirSync(root,{withFileTypes:true})) {
        if (item.name.startsWith(".") || skip.has(item.name) || !item.isDirectory()) continue;
        cpSync(path.join(root,item.name),path.join(fixture,item.name),{recursive:true,filter:file=>
            !path.basename(file).startsWith(".") && !skip.has(path.basename(file)) &&
            !/\.(?:webp|png|jpe?g|svg)$/i.test(file)});
    }
    const readFixture = readFrom(fixture);
    // 只借用原工作区的可执行文件。所有发布、缓存及读回都限定在独立副本里。
    const binary=path.join(".local-game-inputs/cargo-target/release",process.platform==="win32"?"daily.exe":"daily");
    assert.ok(existsSync(path.join(root,binary)),"请先编译 daily");
    const write = (name,content)=>writeFileSync(path.join(fixture,name),content);
    function rebuild(...flags) {
        execFileSync(path.join(root,binary),["build",...flags],{cwd:fixture,stdio:"inherit",env:{...process.env,PATH:"",Path:""}});
        return shardDiff(baseline,shardSnapshot(readFixture));
    }
    // 篡改一份缓存分片，全量词条没有变化也必须修复。
    const damaged = "shared/game-titles/text/0.js";
    write(damaged,"document.currentScript.records = {};\n");
    assert.deepEqual(rebuild("--full"),{added:[],changed:[],removed:[]});
    assert.deepEqual(rebuild(),{added:[],changed:[],removed:[]});
    const latest=()=>JSON.parse(readFixture(".local-game-inputs/metrics/builds.jsonl").trim().split("\n").at(-1));
    assert.equal(latest().mode,"unchanged");
    // 恢复时会把原来的增量补丁并入倒排表。逐项对照现行词库验证位置和覆盖率。
    assert.notEqual(readFixture(damaged),"document.currentScript.records = {};\n");
    execFileSync(process.execPath,["shared/verify-game-words.mjs"],{cwd:fixture,stdio:"inherit"});
    const sensesFile = "games/fieldbook/shared-senses.json";
    const senses = JSON.parse(read(sensesFile));
    senses.pass[0][1] += " 本条用于隔离构建验证。";
    write(sensesFile,JSON.stringify(senses)+"\n");
    const definition = rebuild();
    assert.equal(latest().mode,"senses");
    execFileSync(process.execPath,["shared/verify-game-words.mjs"],{cwd:fixture,stdio:"inherit"});
    assert.deepEqual(definition,{added:[],changed:[`shared/game-catalogue/${words.catalogueBucket("pass")}.js`],removed:[]});
    assert.deepEqual(decodeSentenceIds(readFixture(registryFile)),originalIds);
    write(sensesFile,read(sensesFile));

    const history = "history/index.html";
    const sentence = "I had another cup of coffee before breakfast.";
    const marker = '<div class="directory-title">';
    const html = read(history);
    assert.ok(html.includes(marker));
    assert.ok(!originalIds.includes(sentenceKey(sentence)));
    write(history,html.replace(marker,marker+`<p lang="en">${sentence}</p><p>早餐前，我又喝了一杯咖啡。</p>`));
    const example = rebuild();
    assert.deepEqual(decodeSentenceIds(readFixture(registryFile)),[...originalIds,sentenceKey(sentence)]);
    const touched = [...new Set([...sentenceWords(sentence)].map(word=>`shared/example-words/words-${words.exampleBucket(word)}.js`))];
    const sentenceFile = `shared/example-words/sentences-${Math.floor(originalIds.length/1024)}.js`;
    assert.deepEqual(example,{
        added:Object.hasOwn(baseline,sentenceFile) ? [] : [sentenceFile],
        changed:[...touched,...(Object.hasOwn(baseline,sentenceFile) ? [sentenceFile] : [])].sort(),
        removed:[],
    });
    console.log(JSON.stringify({publicShards:Object.keys(baseline).length,definition,example},null,2));
} finally {
    // Remove only the temporary tree created by this process.
    const resolved = realpathSync(fixture);
    if (path.dirname(resolved) !== temp || !path.basename(resolved).startsWith("daily-shard-locality-"))
        throw Error("Unexpected test directory: "+resolved);
    await rm(resolved,{recursive:true,maxRetries:8,retryDelay:200});
}
