// 普通文件只暂存本批改动。发布完成后，离线工具和浏览器共用同一份不可变分片。
import {inflateSync} from "node:zlib";
import {createHash} from "node:crypto";
import {existsSync,readFileSync,readdirSync,realpathSync,unlinkSync} from "node:fs";
import path from "node:path";
import {fileURLToPath} from "node:url";
import {writeChanged} from "./write-generated-text.mjs";
import {shardManifest,shardRevisions} from "./check-shard-diff.mjs";
import {rawBucket,unpackSample} from "./words.js";

const base=fileURLToPath(new URL("../",import.meta.url));
const local=file=>path.resolve(file instanceof URL ? fileURLToPath(file) : file);
const digest=text=>createHash("sha256").update(text).digest("hex").slice(0,24);
const relative=(root,dir)=>path.relative(root,dir).split(path.sep).join("/");
const read=file=>readFileSync(file,"utf8").replaceAll("\r\n","\n");

// 旧版只读验收入口沿用展开前的字段与例句序号。
const textBlocks=new Map();
function sourceLine(root,id,rid,hash) {
    if (!/^[a-z][a-z0-9-]*$/.test(id) || !/^[a-f0-9]{24}$/.test(hash)) throw Error("无效原文引用");
    const file=path.join(root,"shared/game-text/hashed",id+"-"+rawBucket(rid,256)+"."+hash+".js");
    if (!textBlocks.has(file)) {
        const raw=read(file);
        if (digest(raw)!==hash) throw Error("原文分片摘要不符");
        const bytes=Buffer.from(JSON.parse(raw.slice("document.currentScript.records = ".length).trim().slice(0,-1)),"base64");
        textBlocks.set(file,JSON.parse(inflateSync(bytes,{maxOutputLength:4*1024*1024})));
    }
    return textBlocks.get(file)[rid];
}
export function definitionText(value,root=base,plain=false) {
    const prefix='document.currentScript.records = "d1:';
    if (!value.startsWith(prefix)) return value;
    if (!value.endsWith('";\n')) throw Error("词条分片不完整");
    const json=inflateSync(Buffer.from(value.slice(prefix.length,-3),"base64"),{maxOutputLength:4*1024*1024}).toString("utf8");
    if (plain || json.startsWith("[")) return "document.currentScript.records = "+json+";\n";
    const data=JSON.parse(json);
    const rows=Object.entries(data).map(([key,row])=>{
        for (const item of row[1]) {
            const [[id],sample]=item, link=sample[1];
            const line=Array.isArray(link) ? sourceLine(root,id,row[3][id][link[0]][0],link[1]) : null;
            item[1]=unpackSample(key,sample,line);
        }
        return JSON.stringify(key)+":"+JSON.stringify(row);
    });
    return "document.currentScript.records = {\n"+rows.join(",\n")+"\n};\n";
}

// 历史校对工具只读适配。索引写入、排序、去重及校验均由 Rust 负责。
export function locationPages(directory,observe) {
    directory=local(directory);
    const file=path.join(directory,"locations/index.json.z");
    let table;
    return page=>{
        const staged=path.join(directory,"locations",page+".js");
        if (existsSync(staged)) {
            observe?.(staged);
            return JSON.parse(read(staged).slice("document.currentScript.records = ".length).trim().slice(0,-1));
        }
        if (!table) {
            observe?.(file);
            table=JSON.parse(inflateSync(readFileSync(file),{maxOutputLength:64*1024*1024}));
            if (table.version!==1) throw Error("未知定位表版本");
        }
        const start=page*table.size;
        if (!Number.isSafeInteger(start) || start<0 || start>=table.positions.length) throw Error("定位页越界");
        return table.positions.slice(start,start+table.size).map(i=>table.rows[i]);
    };
}

export function shardPattern(folder) {
    if (folder==="shared/game-text") return /^[a-z0-9-]+-\d+\.js$/;
    if (folder==="shared/source-pages") return /^\d+\.js$/;
    if (folder==="shared/example-words") return /^(?:words|sentences|dictionary)-\d+\.js$/;
    if (folder==="shared/game-source-groups") return /^(?:usage|[a-z0-9-]+-(?:translations|\d+))\.js$/;
    if (/^games\/[a-z0-9-]+\/source-packs$/.test(folder)) return /^(?:ids|reviewed)-\d+\.js$/;
    if (/^(?:shared\/(?:game-words|game-catalogue|word-links)|games\/[a-z0-9-]+\/evidence|games\/gta-vi\/lexicon\/(?:occurrences|source-index\/chunks))$/.test(folder))
        return /^\d+\.js$/;
}

// 每个操作使用独立的清单快照。隐藏的作品保留最后一份来源清单，恢复时只接受唯一版本。
export function shardStore(root=base) {
    root=local(root);
    const folders=new Map(),visible=new Map(),switched=new Map();
    let revisions;
    function published(dir) {
        if (folders.has(dir)) return folders.get(dir);
        const folder=relative(root,dir);
        const pattern=shardPattern(folder);
        const files=new Map();
        if (pattern) {
            const loader=path.join(root,"shared/words.js");
            revisions??=existsSync(loader) ? shardRevisions(read(loader)) : {};
            let hash=revisions[folder];
            const output=path.join(dir,"hashed");
            if (!hash && folder.startsWith("games/") && existsSync(output)) {
                const indexes=readdirSync(output).filter(file=>/^index\.[0-9a-f]{24}\.js$/.test(file));
                if (indexes.length>1) throw Error("无法确定停用作品的分片版本 "+folder);
                hash=indexes[0]?.split(".")[1];
            }
            if (hash) {
                const index=shardManifest(file=>read(path.join(root,file)),folder,hash);
                for (const [name,version] of Object.entries(index)) {
                    if (!pattern.test(name)) throw Error("清单包含未知分片 "+folder+"/"+name);
                    files.set(name,{file:path.join(output,name.slice(0,-3)+"."+version+".js"),version});
                }
            }
        }
        folders.set(dir,files);
        return files;
    }
    const retired=dir=>path.join(dir,".retire-shards.tmp");
    function current(dir) {
        if (visible.has(dir)) return visible.get(dir);
        const files=new Map(published(dir));
        if (existsSync(retired(dir))) for (const [name,version] of JSON.parse(read(retired(dir)))) {
            if (files.get(name)?.version===version) files.delete(name);
        }
        visible.set(dir,files);
        return files;
    }
    function entry(file) {
        return current(path.dirname(file)).get(path.basename(file));
    }
    // 缩减分片数时记住被淘汰的版本，延迟发布也不丢失删除意图，不能误删后来的新版本。
    function restrict(directory,keep) {
        const dir=local(directory);
        const pattern=shardPattern(relative(root,dir));
        if (!pattern || realpathSync(dir)!==path.join(realpathSync(root),relative(root,dir))) throw Error("非法的分片目录 "+dir);
        visible.delete(dir);
        const old=published(dir);
        const omitted=[...old].filter(([name])=>!keep(name)).map(([name,row])=>[name,row.version]);
        if (omitted.length) writeChanged(retired(dir),JSON.stringify(omitted)+"\n");
        else if (existsSync(retired(dir))) unlinkSync(retired(dir));
        // 完整重建可能在上次暂存中断后缩容，仅移除本目录已注册且明确淘汰的普通分片。
        for (const item of readdirSync(dir,{withFileTypes:true}))
            if (item.isFile() && pattern.test(item.name) && !keep(item.name)) unlinkSync(path.join(dir,item.name));
    }
    function names(directory) {
        const dir=local(directory);
        const result=new Set(current(dir).keys());
        for (const item of readdirSync(dir,{withFileTypes:true})) if (item.isFile()) result.add(item.name);
        return [...result].sort();
    }
    function text(input) {
        const file=local(input);
        const asset=existsSync(file) ? null : entry(file);
        const value=read(asset?.file ?? file);
        if (asset && digest(value)!==asset.version) throw Error("分片与发布清单不一致 "+file);
        if (value.startsWith('document.currentScript.records = "d1:')) {
            const dir=path.dirname(file);
            return definitionText(value,root,path.basename(dir)==="source-pages" || path.basename(path.dirname(dir))==="browse");
        }
        const prefix='document.currentScript.records = "z1:';
        if (!value.startsWith(prefix)) return value;
        if (!value.endsWith('";\n')) throw Error("压缩分片不完整 "+file);
        return inflateSync(Buffer.from(value.slice(prefix.length,-3),"base64"),{maxOutputLength:4*1024*1024}).toString("utf8");
    }
    function has(input) {
        const file=local(input);
        return existsSync(file) || Boolean(entry(file));
    }
    // 只允许批量回读校验过的不可变版本跳过逐文件读取，普通暂存文件始终优先。
    function reusable(input) {
        const file=local(input);
        return existsSync(file) ? undefined : entry(file)?.version;
    }
    function versions(directory,files) {
        const dir=local(directory);
        const pattern=shardPattern(relative(root,dir));
        if (!files && !pattern) throw Error("未注册的分片目录 "+dir);
        // 同一目录只枚举一次普通文件。新增和改写的暂存稿优先于哈希版。
        if (!pattern) return Object.fromEntries(files.map(name=>[name,null]));
        const staged=new Set(readdirSync(dir,{withFileTypes:true})
            .filter(entry=>entry.isFile() && pattern.test(entry.name)).map(entry=>entry.name));
        const published=current(dir);
        const selected=files ?? [...new Set([...published.keys(),...staged])].sort();
        return Object.fromEntries(selected.map(name=>[name,staged.has(name) ? null : published.get(name)?.version ?? null]));
    }
    function stage(input,value) {
        const file=local(input);
        if (!existsSync(file)) {
            const asset=entry(file);
            if (asset && existsSync(asset.file) && read(asset.file)===value && digest(value)===asset.version) return;
        }
        writeChanged(file,value);
    }
    // 首次迁移和后续发布均在切换页面之后清除已核对的普通副本。
    function retire(input,version) {
        const file=local(input);
        const dir=path.dirname(file), name=path.basename(file), folder=relative(root,dir);
        if (!shardPattern(folder)?.test(name) || !/^[a-f0-9]{24}$/.test(version)) throw Error("不允许清理 "+file);
        if (!existsSync(file)) return;
        if (!switched.has(folder)) {
            const index=shardRevisions(read(path.join(root,"shared/words.js")));
            switched.set(folder,shardManifest(file=>read(path.join(root,file)),folder,index[folder]));
        }
        if (switched.get(folder)[name]!==version) {
            switched.delete(folder);
            throw Error("页面尚未引用该版本，保留 "+file);
        }
        const asset=path.join(dir,"hashed",name.slice(0,-3)+"."+version+".js");
        const expected=path.join(realpathSync(root),folder);
        if (realpathSync(file)!==path.join(expected,name) || realpathSync(asset)!==path.join(expected,"hashed",path.basename(asset)))
            throw Error("分片目录或目标使用了链接 "+file);
        const source=read(file);
        if (digest(source)!==version || read(asset)!==source) {
            switched.delete(folder);
            throw Error("分片在切换后有新改动，保留 "+file);
        }
        unlinkSync(file);
    }
    function entries(directory) {
        const dir=local(directory);
        const pattern=shardPattern(relative(root,dir));
        if (!pattern) throw Error("未注册的分片目录 "+dir);
        return names(dir).filter(name=>pattern.test(name)).map(name=>{
            const file=path.join(dir,name);
            if (existsSync(file)) return [name,file];
            text(file);
            return [name,entry(file).file];
        });
    }
    function finish(directory) {
        const dir=local(directory);
        if (existsSync(retired(dir))) unlinkSync(retired(dir));
        folders.clear();
        visible.clear();
        switched.clear();
        revisions=undefined;
    }
    return {names,versions,text,has,stage,retire,entries,restrict,finish,reusable};
}

export const shards=shardStore();

// Python 语料工具沿用相同的清单解析、暂存优先级和版本检查。
if (import.meta.main) {
    const [directory,mode,...rest]=process.argv.slice(2);
    if (!directory || rest.length || (mode && mode!=="--keep")) throw Error("请指定一个分片目录");
    if (mode==="--keep") {
        const names=JSON.parse(readFileSync(0,"utf8"));
        const pattern=shardPattern(relative(base,local(directory)));
        if (!pattern || !Array.isArray(names) || !names.length || names.some(name=>
            typeof name!=="string" || !pattern.test(name) || !shards.has(path.join(directory,name))))
            throw Error("无效的完整分片清单 "+directory);
        const keep=new Set(names);
        shards.restrict(directory,name=>keep.has(name));
    } else console.log(JSON.stringify(shards.entries(directory)));
}
