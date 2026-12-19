import {existsSync, mkdirSync, realpathSync, writeFileSync} from "node:fs";
import {join} from "node:path";
import {fileURLToPath} from "node:url";

const root = fileURLToPath(new URL("../", import.meta.url));

export function tsvRow(values) {
    return values.map(value=>'"'+String(value).replaceAll('"','""')+'"').join("\t");
}

export function reportTarget(args, base = root) {
    if (!args.length) return null;
    const [flag, name] = args;
    if (args.length !== 2 || flag !== "--output" || !/^[\p{L}\p{N}_][\p{L}\p{N}_.-]*\.tsv$/u.test(name)
        || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])\./i.test(name))
        throw new Error("仅支持 --output 文件名.tsv，省略时只校验");
    let dir = realpathSync(base);
    for (const part of [".local-game-inputs", "reports"]) {
        dir = join(dir, part);
        mkdirSync(dir, {recursive: true});
        if (realpathSync(dir) !== dir) throw new Error("报告目录不能重定向");
    }
    const file = join(dir, name);
    if (existsSync(file)) throw new Error("报告已存在，请更换文件名 " + file);
    return content => {
        writeFileSync(file, content, {flag: "wx"});
        console.log("已导出 " + file);
    };
}
