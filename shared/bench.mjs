// 按相同口径统计进程内同步文件读取。字节数不含 SQLite 原生读取与操作系统缓存。
import fs from "node:fs";
import {syncBuiltinESMExports} from "node:module";
import {createHash} from "node:crypto";
import {fileURLToPath} from "node:url";

const root=fileURLToPath(new URL("../",import.meta.url));
const read=fs.readFileSync;
let reads=0, bytes=0;
fs.readFileSync=(...args)=>{
    const value=read(...args);
    reads++;
    bytes+=Buffer.byteLength(value);
    return value;
};
syncBuiltinESMExports();
const start=performance.now();
const {queryWords}=await import("./query-word.mjs");
const [stage="query",...args]=process.argv.slice(2);
for (const words of [args.length ? args : ["copper"],["copper","fondue","reflect on"]]) {
    reads=bytes=0;
    const t=performance.now();
    const result=queryWords(root,words,{examples:true});
    const end=performance.now();
    const row={stage,words,reads,bytes,ms:Math.round(end-t),elapsed:Math.round(end-start),
        peakBytes:process.resourceUsage().maxRSS*1024,
        digest:createHash("sha256").update(JSON.stringify(result)).digest("hex")};
    const dir=new URL("../.local-game-inputs/metrics/",import.meta.url);
    fs.mkdirSync(dir,{recursive:true});
    fs.appendFileSync(new URL("queries.jsonl",dir),JSON.stringify(row)+"\n");
    console.log(JSON.stringify(row));
}
