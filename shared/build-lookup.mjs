// 所有页面仍加载同一个普通脚本，直接打开本地 HTML 时无需模块服务器。
import {readFileSync} from "node:fs";
import {fileURLToPath} from "node:url";
import {Script} from "node:vm";
import {writeChanged} from "./write-generated-text.mjs";

const output = fileURLToPath(new URL("lookup.js",import.meta.url));
const parts = ["view","wasm","accelerator","search","pool","random","selection","page"];

export function embedWasm(binary=readFileSync(new URL("../.local-game-inputs/cargo-target/wasm32-unknown-unknown/release/daily_lookup.wasm",import.meta.url))) {
    const mod=new WebAssembly.Module(binary);
    const names=new Set(WebAssembly.Module.exports(mod).map(e=>e.name));
    for (const name of ["select_rows","group_rows","decode_offsets"]) {
        if (!names.has(name)) throw Error("缺少 Wasm 入口 "+name);
    }
    writeChanged(fileURLToPath(new URL("lookup/wasm.js",import.meta.url)),
        '// 由 crates/lookup 生成，运行 daily wasm 更新。\nconst lookupBinary="'+binary.toString("base64")+'";\n');
}

export function writeLookup(check = false) {
    const sources = parts.map(name=>readFileSync(new URL("lookup/"+name+".js",import.meta.url),"utf8")
        .replaceAll("\r\n","\n").trimEnd());
    const source = '// 由 shared/build-lookup.mjs 生成，请修改 shared/lookup/ 下的源码。\n"use strict";\n\n'
        + sources.join("\n\n") + "\n";
    new Script(source,{filename:output});
    if (!check) writeChanged(output,source);
    else if (readFileSync(output,"utf8").replaceAll("\r\n","\n")!==source)
        throw Error("查词脚本与源码不一致，请运行 daily build");
}

if (import.meta.main) {
    const args=process.argv.slice(2);
    if (args.length>1 || args.some(flag=>!["--check","--wasm"].includes(flag))) throw Error("用法：node shared/build-lookup.mjs [--check|--wasm]");
    if (args.includes("--wasm")) embedWasm();
    writeLookup(process.argv.includes("--check"));
}
