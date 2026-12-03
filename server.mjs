import {createServer} from "node:http";
import {createReadStream, mkdirSync, readFileSync, realpathSync, statSync} from "node:fs";
import path from "node:path";
import {fileURLToPath, pathToFileURL} from "node:url";
import {pipeline} from "node:stream/promises";
import {spelling} from "./shared/words.js";
import {writeGeneratedText} from "./shared/write-generated-text.mjs";

const projectRoot = fileURLToPath(new URL(".",import.meta.url));
const heading = "## 待校对词汇";
const template = `# 词条修订

在「待校对词汇」下每行写一个英文单词或短语。

AI 校对每一行时，先回查项目已收录的原形、变形（如复数、所有格、动词变位）和相关派生词，再用这些词形反查已收录的组合，包括分写、连写或带连字符的复合词、固定搭配和专名。清单列出组合时，也要回查其中与本次用法相关的独立词条。

逐条核对这些词形和组合在各作品及例句索引中的全部出处，对照英文原句、上下文和中文译文，补全实际用到的义项，修正误译。语境仍有歧义时，在待校对清单之外记下词形、原句和待确认之处。

清单中的词及其相关词汇全部核验完毕后，由 AI 删除对应的清单行。只要还有待确认的用例，或相关词形尚未查完，就保留该行。

${heading}
`;
const mime = {
    ".html":"text/html", ".js":"text/javascript", ".css":"text/css", ".json":"application/json",
    ".svg":"image/svg+xml", ".webp":"image/webp", ".png":"image/png", ".jpg":"image/jpeg",
    ".woff2":"font/woff2", ".md":"text/markdown", ".tsv":"text/tab-separated-values", ".txt":"text/plain"
};

function fail(status,message) { throw Object.assign(new Error(message),{status}); }

async function submittedWord(request) {
    if (request.headers["content-type"]?.split(";")[0] !== "application/json") fail(415,"请提交 JSON。");
    const chunks = [];
    let size = 0;
    for await (const chunk of request) {
        size += chunk.length;
        if (size > 4096) fail(413,"词条过长。");
        chunks.push(chunk);
    }
    let word;
    try { word = JSON.parse(Buffer.concat(chunks).toString("utf8"))?.word; }
    catch { fail(400,"JSON 格式无效。"); }
    if (typeof word !== "string" || /[\x00-\x1f\x7f\u2028\u2029]/u.test(word)) fail(400,"词条必须是单行文本。");
    word = word.trim();
    if (!word || [...word].length > 180 || /^#{1,6}(?:\s|$)/.test(word)) fail(400,"词条格式无效。");
    return word;
}

function readReviewList(root) {
    const file = path.join(root,"todo","word-revisions.md");
    let text;
    try { text = readFileSync(file,"utf8"); }
    catch (error) { if (error.code !== "ENOENT") throw error; text = template; }
    const newline = text.includes("\r\n") ? "\r\n" : "\n";
    const lines = text.split(/\r?\n/);
    while (lines.length && !lines.at(-1)) lines.pop();
    let start = lines.findIndex(line=>line.trimEnd() === heading);
    if (start < 0) { if (lines.length) lines.push(""); lines.push(heading); start = lines.length-1; }
    let end = start+1;
    const words = new Set();
    while (end < lines.length && !/^#{1,6}(?:\s|$)/.test(lines[end])) {
        const key = spelling(lines[end]);
        if (key) words.add(key);
        end++;
    }
    while (end > start+1 && !lines[end-1].trim()) end--;
    return {file,newline,lines,start,end,words};
}

// Read and change membership synchronously so requests cannot overwrite each other's edits.
function setReviewWord(root,word,listed) {
    const {file,newline,lines,start,end,words} = readReviewList(root);
    const key = spelling(word);
    if (words.has(key) === listed) return false;
    if (listed) {
        lines.splice(end,0,word);
        mkdirSync(path.dirname(file),{recursive:true});
    } else {
        for (let i = end-1; i > start; i--) {
            if (spelling(lines[i]) === key) lines.splice(i,1);
        }
        while (lines.length && !lines.at(-1).trim()) lines.pop();
    }
    writeGeneratedText(file,lines.join(newline)+newline);
    return true;
}

function publicFile(root,pathname) {
    let decoded;
    try { decoded = decodeURIComponent(pathname); } catch { fail(400,"无效路径。"); }
    const parts = decoded.split("/").filter(Boolean);
    const privatePart = name => name.startsWith(".") || /[. ]$/.test(name) || ["todo","test-results","node_modules"].includes(name.toLowerCase());
    if (/[\\:\x00-\x1f]/.test(decoded) || parts.some(privatePart)) fail(404,"文件不存在。");
    let file = path.join(root,...parts);
    const directory = statSync(file).isDirectory();
    if (directory) file = path.join(file,"index.html");
    file = realpathSync(file);
    const rel = path.relative(root,file);
    if (path.isAbsolute(rel) || rel.split(path.sep).some(privatePart)) fail(404,"文件不存在。");
    return {file,directory};
}

export function createReviewServer(directory = projectRoot) {
    const root = realpathSync(directory);
    return createServer(async (request,response)=>{
        try {
            const {host,origin} = request.headers, port = request.socket.localPort;
            if (host !== "127.0.0.1:"+port && host !== "localhost:"+port) fail(403,"仅限本机访问。");
            const {pathname,search} = new URL(request.url,"http://"+host);
            response.setHeader("X-Content-Type-Options","nosniff");
            response.setHeader("X-Frame-Options","SAMEORIGIN");
            if (pathname === "/api/word-revisions") {
                response.setHeader("Cache-Control","no-store");
                if (request.method === "GET") {
                    const {words} = readReviewList(root);
                    response.writeHead(200,{"Content-Type":"application/json"});
                    response.end(JSON.stringify({words:[...words]}));
                    return;
                }
                if (request.method !== "POST" && request.method !== "DELETE") fail(405,"请使用 GET、POST 或 DELETE。");
                if (origin !== "http://"+host) fail(403,"请从本地页面提交。");
                const adding = request.method === "POST";
                const changed = setReviewWord(root,await submittedWord(request),adding);
                response.writeHead(adding && changed ? 201 : 200,{"Content-Type":"application/json"});
                response.end(JSON.stringify(adding ? {saved:true,added:changed} : {saved:true,removed:changed}));
                return;
            }
            if (request.method !== "GET" && request.method !== "HEAD") fail(405,"请求方法无效。");
            const {file,directory} = publicFile(root,pathname);
            if (directory && !pathname.endsWith("/")) {
                response.writeHead(308,{Location:"http://"+host+pathname+"/"+search});
                response.end();
                return;
            }
            const ext = path.extname(file).toLowerCase();
            if (!Object.hasOwn(mime,ext)) fail(404,"文件不存在。");
            response.setHeader("Content-Type",mime[ext]+(mime[ext].startsWith("text/") ? "; charset=utf-8" : ""));
            if (ext === ".html") {
                response.setHeader("Cache-Control","no-store");
                const html = readFileSync(file,"utf8").replace(/<head\b[^>]*>/i,'$&<meta name="daily-local-review" content="enabled">');
                response.end(request.method === "HEAD" ? undefined : html);
                return;
            }
            const {size,mtimeMs} = statSync(file);
            const tag = 'W/"'+size+'-'+mtimeMs+'"';
            response.setHeader("ETag",tag);
            if (request.headers["if-none-match"] === tag) { response.writeHead(304); response.end(); return; }
            response.setHeader("Content-Length",size);
            if (request.method === "HEAD") response.end();
            else await pipeline(createReadStream(file),response);
        } catch (error) {
            if (response.headersSent || response.destroyed) { response.destroy(); return; }
            const status = error.status || (["ENOENT","ENOTDIR"].includes(error.code) ? 404 : 500);
            if (status === 500) console.error(error);
            response.writeHead(status,{"Content-Type":"text/plain; charset=utf-8"});
            response.end(error.status ? error.message : status === 404 ? "文件不存在。" : "操作失败，请检查本地服务日志。");
        }
    });
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
    const server = createReviewServer();
    server.on("error",error=>{ console.error(error.message); process.exitCode = 1; });
    server.listen(4173,"127.0.0.1",()=>console.log("本地词条校对已启动 http://127.0.0.1:4173/"));
}
