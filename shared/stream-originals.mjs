// 适配各作已有文本格式，按词发送。管道背压限制预读，复核版本后才发送提交标记。
import {mkdirSync} from "node:fs";
import {basename,dirname,resolve} from "node:path";
import {gameProfiles} from "./game-projects.mjs";
import {streamNative} from "./native.mjs";
import {originalDatabase,originalDirectory} from "./original-store.mjs";
import {originalReader} from "./review-originals.mjs";
import {reviewIndexes,reviewSnapshot} from "./review-index.mjs";
import {spelling} from "./words.js";

export async function streamOriginals(root,project,catalogue,version,file=originalDatabase(root),affected) {
    if (!gameProfiles.has(project) || dirname(resolve(file))!==resolve(originalDirectory(root))) throw Error("无效的语料目标");
    // Rust 打开数据库和首次迭代读取索引会并行启动，空工作区先建好父目录。
    mkdirSync(originalDirectory(root),{recursive:true});
    const start=performance.now();
    function* records() {
        let batch="",words=0;
        const read=originalReader(root,({word,ipa,senses,frequency,count},rows)=>{
            const data=rows.map(({id,en,zh="",label="",place="",note=null})=>[id,en,zh,label,place,note]);
            batch+=JSON.stringify([word,ipa,senses,frequency,count,data])+"\n";
            words++;
            return [];
        });
        for (const index of reviewIndexes(root)) {
            for (const game of catalogue) {
                if (!game[3].some(([owner])=>owner===project)) continue;
                const key=spelling(game[0]);
                if (affected && !affected.delete(key)) continue;
                read(key,{gameCatalogue:[game]},index.definition,project);
                if (batch.length>=128*1024) { yield batch; batch=""; }
            }
        }
        if (batch) yield batch;
        if (affected?.size) throw Error("关联已移除，请全作同步 "+project);
        if (!words || reviewSnapshot(root).version!==version) throw Error("缺少待转换词条或词库版本已变化");
        yield JSON.stringify({words,version})+"\n";
    }
    const args=["import-project",project,basename(file),version];
    if (affected) args.push("--patch");
    const stats=await streamNative(args,records(),root);
    return {...stats,seconds:Math.round((performance.now()-start)/1000)};
}
