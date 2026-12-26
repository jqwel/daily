import {pipeline} from "node:stream/promises";
import {once} from "node:events";
import {execFileSync,spawn} from "node:child_process";
import {closeSync,existsSync,mkdirSync,mkdtempSync,openSync,readFileSync,rmdirSync,unlinkSync,writeFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import path from "node:path";

const root=fileURLToPath(new URL("../",import.meta.url));
const exe=path.join(root,".local-game-inputs/cargo-target/release",process.platform==="win32"?"daily.exe":"daily");

// 新工作区仍可只用 Node 构建。已选择原生工具后，校验失败必须原样抛出。
export const executable=exe;
export const native=process.env.DAILY_ENGINE!=="node" && existsSync(exe);
if (!native && process.env.DAILY_ENGINE==="rust") throw Error("请先运行 cargo build --release");
export function invoke(args,input,dir=root) {
    // Windows 同步管道传输大字典的代价很高。单次运行只清理自己创建的两个文件。
    if (process.platform==="win32" && ["index","tokenize","source-pages","prepare-shards"].includes(args[0])) {
        const local=path.join(dir,".local-game-inputs");
        mkdirSync(local,{recursive:true});
        const work=mkdtempSync(path.join(local,"daily-io-"));
        const source=path.join(work,"input"), target=path.join(work,"output");
        const handles=[];
        try {
            writeFileSync(source,input,{flag:"wx"});
            handles.push(openSync(source,"r"));
            handles.push(openSync(target,"wx"));
            execFileSync(exe,args,{cwd:dir,windowsHide:true,stdio:[...handles,"inherit"]});
            return readFileSync(target,"utf8");
        } finally {
            for (const fd of handles) closeSync(fd);
            for (const file of [source,target]) if (existsSync(file)) unlinkSync(file);
            rmdirSync(work);
        }
    }
    return execFileSync(exe,args,{cwd:dir,input,windowsHide:true,maxBuffer:192*1024*1024,encoding:"utf8"});
}


export async function streamNative(args,records,dir=root) {
    const child=spawn(exe,args,{cwd:dir,windowsHide:true,stdio:["pipe","pipe","inherit"]});
    let output="";
    child.stdout.setEncoding("utf8").on("data",text=>output+=text);
    const [status,input]=await Promise.allSettled([once(child,"close"),pipeline(records,child.stdin)]);
    if (input.status==="rejected") throw input.reason;
    if (status.status==="rejected") throw status.reason;
    if (status.value[0]!==0) throw Error(args[0]+" 执行失败");
    return JSON.parse(output);
}

// 先按词头的稳定顺序分批。每个批次只需一次顺序读取，所有文件由调用者统一关闭。
export function nativeBatch(dir,args) {
    const local=path.join(dir,".local-game-inputs");
    mkdirSync(local,{recursive:true});
    const work=mkdtempSync(path.join(local,"daily-io-"));
    const files=new Map(),target=path.join(work,"output");
    const batchSize=4096;
    function close() {
        for (const file of files.values()) if (file.fd!==undefined) {
            closeSync(file.fd);
            file.fd=undefined;
        }
    }
    function dispose() {
        close();
        for (const f of [...files.keys(),target]) if (existsSync(f)) unlinkSync(f);
        if (existsSync(work)) rmdirSync(work);
    }
    function flush(file) {
        if (!file.body) return;
        writeFileSync(file.fd,file.body);
        file.body="";
    }
    function push(key,data) {
        const name=typeof key==="number"?String(Math.floor(key/batchSize)):"input";
        const source=path.join(work,name);
        if (!files.has(source)) files.set(source,{fd:openSync(source,"wx"),body:""});
        const file=files.get(source);
        file.body+=(key==="header"?"":key+"\t")+JSON.stringify(key==="end"?[data,batchSize]:data)+"\n";
        if (file.body.length>=128*1024) flush(file);
    }
    function run() {
        for (const file of files.values()) flush(file);
        close();
        const input=openSync(path.join(work,"input"),"r");
        try {
            const output=openSync(target,"wx");
            try {
                execFileSync(exe,[...args,path.basename(work)],{cwd:dir,windowsHide:true,stdio:[input,output,"inherit"]});
            } finally { closeSync(output); }
        } finally { closeSync(input); }
        return JSON.parse(readFileSync(target,"utf8"));
    }
    return {push,run,dispose};
}
