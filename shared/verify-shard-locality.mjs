import assert from "node:assert/strict";
import {execFileSync} from "node:child_process";
import {cpSync,mkdtempSync,readFileSync,realpathSync,rmSync,writeFileSync} from "node:fs";
import os from "node:os";
import path from "node:path";
import vm from "node:vm";
import {fileURLToPath} from "node:url";
import {sentenceKey,sentenceWords} from "./build-example-words.mjs";
import {shardDiff,shardSnapshot} from "./check-shard-diff.mjs";

const root = path.resolve(fileURLToPath(new URL("../",import.meta.url)));
const readFrom = dir=>name=>readFileSync(path.join(dir,name),"utf8");
const read = readFrom(root), baseline = shardSnapshot(read);
const words = vm.runInNewContext(read("shared/words.js")+"\ndailyWords");
const registryFile = "shared/example-words/sentence-ids.json";
const originalIds = JSON.parse(read(registryFile));
const temp = realpathSync(os.tmpdir());
const fixture = mkdtempSync(path.join(temp,"daily-shard-locality-"));
const skip = new Set(["test-results","node_modules","__pycache__","local-source","local-game-examples.js"]);

try {
    cpSync(root,fixture,{recursive:true,filter:file=>file === root ||
        (!path.basename(file).startsWith(".") && !skip.has(path.basename(file)))});
    const readFixture = readFrom(fixture);
    const write = (name,content)=>writeFileSync(path.join(fixture,name),content);
    function rebuild() {
        execFileSync(process.execPath,["shared/build-word-index.mjs"],{cwd:fixture,stdio:"inherit"});
        return shardDiff(baseline,shardSnapshot(readFixture));
    }
    const sensesFile = "games/fieldbook/shared-senses.json";
    const senses = JSON.parse(read(sensesFile));
    senses.pass[0][1] += " 本条用于隔离构建验证。";
    write(sensesFile,JSON.stringify(senses)+"\n");
    const definition = rebuild();
    assert.deepEqual(definition,{added:[],changed:[`shared/game-catalogue/${words.catalogueBucket("pass")}.js`],removed:[]});
    assert.deepEqual(JSON.parse(readFixture(registryFile)),originalIds);
    write(sensesFile,read(sensesFile));

    const history = "history/index.html";
    const sentence = "I had another cup of coffee before breakfast.";
    const marker = '<div class="directory-title">';
    const html = read(history);
    assert.ok(html.includes(marker));
    assert.ok(!originalIds.includes(sentenceKey(sentence)));
    write(history,html.replace(marker,marker+`<p lang="en">${sentence}</p><p>早餐前，我又喝了一杯咖啡。</p>`));
    const example = rebuild();
    assert.deepEqual(JSON.parse(readFixture(registryFile)),[...originalIds,sentenceKey(sentence)]);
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
    rmSync(resolved,{recursive:true});
}
