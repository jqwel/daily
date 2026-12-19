// 只创建并清理独立快照，逐行比较两个转换器的业务视图。
import {randomUUID,createHash} from "node:crypto";
import {appendFileSync,unlinkSync,mkdirSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {originalDirectory,withOriginalSnapshot} from "./original-store.mjs";
import {withOriginalReader} from "./review-originals.mjs";
import {reviewSnapshot,withReviewIndex} from "./review-index.mjs";
import {streamOriginals} from "./stream-originals.mjs";
import {parseAssignment} from "./word-review-sources.mjs";
import {spelling} from "./words.js";
import {gameProfiles} from "./game-projects.mjs";

const root=fileURLToPath(new URL("../",import.meta.url));
const project=process.argv[2]??"watch-dogs-legion";
if (!gameProfiles.has(project)) throw Error("未登记的作品");
const {version,games}=reviewSnapshot(root);
const catalogue=parseAssignment(games).value;
const dir=originalDirectory(root);
mkdirSync(dir,{recursive:true});
const results=[];
for (const engine of ["node","rust"]) {
    const file=path.join(dir,"originals-"+randomUUID()+".sqlite3");
    try {
        const start=performance.now();
        if (engine==="rust") await streamOriginals(root,project,catalogue,version,file);
        else withOriginalReader(root,read=>withReviewIndex(root,index=>{
            for (const game of catalogue) if (game[3].some(([owner])=>owner===project))
                read(spelling(game[0]),{gameCatalogue:[game]},index.definition,project);
            if (reviewSnapshot(root).version!==version) throw Error("输入版本已变化");
        }),{replaceProject:project,file,version});
        const elapsedMillis=Math.round(performance.now()-start);
        const result={engine,elapsedMillis,project,version};
        if (engine==="rust") {
            const affected=withOriginalSnapshot(root,db=>new Set(db.prepare("SELECT word FROM entries ORDER BY word LIMIT 2").all().map(row=>row.word)),file);
            const patch=await streamOriginals(root,project,catalogue,version,file,affected);
            result.patchWords=patch.words;
        }
        withOriginalSnapshot(root,db=>{
            const hash=createHash("sha256");
            for (const [table,order] of [["entries","word"],["originals","id,version"],["links","word,position"],["coverage","project"]]) {
                result[table]=0;
                for (const row of db.prepare("SELECT * FROM "+table+" ORDER BY "+order).iterate()) {
                    hash.update(JSON.stringify(row)+"\n");
                    result[table]++;
                }
            }
            result.digest=hash.digest("hex");
        },file);
        console.log(JSON.stringify(result));
        results.push(result);
    } finally {
        for (const suffix of ["","-wal","-shm","-journal"]) try { unlinkSync(file+suffix); } catch (e) { if (e.code!=="ENOENT") throw e; }
    }
}
if (results[0].digest!==results[1].digest) throw Error("语料转换结果不同");
mkdirSync(path.join(root,".local-game-inputs/metrics"),{recursive:true});
appendFileSync(path.join(root,".local-game-inputs/metrics/originals.jsonl"),JSON.stringify(results)+"\n");
