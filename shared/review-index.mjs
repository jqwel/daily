// 本地只读证据视图。仅缓存能从共享索引重新生成的内容，不保存人工结论。
import {createHash} from "node:crypto";
import {mkdirSync,readFileSync} from "node:fs";
import path from "node:path";
import {DatabaseSync} from "node:sqlite";
import {spelling} from "./words.js";
import {parseAssignment} from "./word-review-sources.mjs";
import {libraryData} from "./library-data.mjs";
import {shardSnapshot} from "./check-shard-diff.mjs";
import {reviewStamp,refreshLocal,localExamples} from "./review-snapshot.mjs";
import {definitionText} from "./shard-store.mjs";

const digest = text=>createHash("sha256").update(text).digest("hex");

export function termKeys(name) {
    const key=spelling(name);
    return new Set([key,...key.split(/[ -]+/).filter(Boolean)]);
}

// 允许只读验收直接从发布清单展开分片，不依赖待核对的本地缓存。
export function reviewSnapshot(root, loader) {
    const read=file=>readFileSync(path.join(root,file),"utf8").replaceAll("\r\n","\n");
    const files=shardSnapshot(read, loader);
    const {lookup,games}=libraryData(root);
    const shards=Object.entries(files).filter(([file])=>/^shared\/(game-words\/|example-words\/(words|sentences)-)/.test(file));
    const version=digest(JSON.stringify([digest(lookup),digest(games),shards]));
    function unpack(file,hash) {
        const text=read(file.replace(/\/([^/]+)\.js$/, "/hashed/$1."+hash+".js"));
        if (!digest(text).startsWith(hash)) throw Error("校对分片内容与清单不一致："+file);
        return parseAssignment(definitionText(text,root)).value;
    }
    return {lookup,games,shards,unpack,version};
}

// 大载荷使用普通行表。只替换哈希变化的分片，保留未变的词形和例句。
export function populate(db,source) {
    db.exec(`
        CREATE TABLE IF NOT EXISTS terms (id INTEGER PRIMARY KEY, project TEXT, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS matches (form TEXT, term INTEGER, PRIMARY KEY(form,term)) WITHOUT ROWID;
        CREATE TABLE IF NOT EXISTS families (form TEXT, lemma TEXT, project TEXT, PRIMARY KEY(form,lemma,project)) WITHOUT ROWID;
        CREATE INDEX IF NOT EXISTS by_lemma ON families(lemma,form);
        CREATE TABLE IF NOT EXISTS sentences (id INTEGER PRIMARY KEY, payload TEXT NOT NULL);
        CREATE TABLE IF NOT EXISTS postings (form TEXT PRIMARY KEY, payload TEXT NOT NULL, shard INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS definitions (form TEXT PRIMARY KEY, payload TEXT NOT NULL, shard INTEGER NOT NULL);
        CREATE TABLE IF NOT EXISTS components (file TEXT PRIMARY KEY, hash TEXT NOT NULL);
    `);
    const old=new Map(db.prepare("SELECT * FROM components").all().map(({file,hash})=>[file,hash]));
    const parts=new Map([...source.shards,["lookup",digest(source.lookup)],["games",digest("explicit-lemma-v1:"+source.games)]]);
    const changed=[...new Set([...old.keys(),...parts.keys()])].filter(file=>old.get(file)!==parts.get(file));
    if (changed.includes("lookup") || changed.includes("games")) {
        const find=db.prepare("SELECT project,payload FROM terms WHERE id=?");
        const term=db.prepare("INSERT OR REPLACE INTO terms VALUES(?,?,?)");
        const match=db.prepare("INSERT INTO matches VALUES(?,?)");
        const remove=db.prepare("DELETE FROM matches WHERE form=? AND term=?");
        const link=db.prepare("INSERT OR IGNORE INTO families VALUES(?,?,?)");
        db.exec("DELETE FROM families");
        let id=0;
        function add(project,row) {
            const payload=JSON.stringify(row), previous=find.get(++id);
            if (previous?.project===project && previous.payload===payload) return;
            if (previous) for (const key of termKeys(JSON.parse(previous.payload)[0])) remove.run(key,id);
            term.run(id,project,payload);
            for (const key of termKeys(row[0])) match.run(key,id);
        }
        for (const [project,rows] of Object.entries(parseAssignment(source.lookup).value)) {
            for (const row of rows) {
                if (project!=="examples") add(project,row);
                const lemma=row.at(-1)?.lemma;
                if (typeof lemma==="string" && spelling(lemma)!==spelling(row[0]))
                    link.run(spelling(row[0]),spelling(lemma),project);
            }
        }
        for (const row of parseAssignment(source.games).value) {
            add(null,row);
            // 只使用词典明确标注的屈折关系，不从拼写相似度推测原形。
            const form=spelling(row[0]);
            for (const [owners,text] of row[2] ?? []) {
                const base=text.match(/^([a-zA-Z][a-zA-Z'’-]*(?: [a-zA-Z][a-zA-Z'’-]*)*) 的(?:复数|第三人称单数|过去式|过去分词|现在分词|动名词|比较级|最高级|一般现在时)/u)?.[1];
                if (base && spelling(base)!==form) for (const owner of owners) link.run(form,spelling(base),owner);
            }
        }
        db.prepare("DELETE FROM terms WHERE id>?").run(id);
        db.prepare("DELETE FROM matches WHERE term>?").run(id);
    }
    const pages=changed.filter(file=>file.includes("/")).map(file=>{
        const n=Number(file.match(/(\d+)\.js$/)[1]);
        const table=file.startsWith("shared/game-words/") ? "definitions" : file.includes("sentences-") ? "sentences" : "postings";
        return {file,n,table};
    });
    // 先删旧分片再写新分片，允许词形跨分片移动。
    const trim=db.prepare("DELETE FROM sentences WHERE id>=? AND id<?");
    for (const {n,table} of pages) if (table==="sentences") trim.run(n*1024,(n+1)*1024);
    for (const table of ["definitions","postings"]) {
        const stale=pages.filter(p=>p.table===table && old.has(p.file)).map(p=>p.n);
        if (stale.length) db.prepare(`DELETE FROM ${table} WHERE shard IN (SELECT value FROM json_each(?))`).run(JSON.stringify(stale));
    }
    const sentence=db.prepare("INSERT INTO sentences VALUES(?,?)");
    const posting=db.prepare("INSERT INTO postings VALUES(?,?,?)");
    const definition=db.prepare("INSERT INTO definitions VALUES(?,?,?)");
    for (const {file,n,table} of pages) {
        if (!parts.has(file)) continue;
        const data=source.unpack(file,parts.get(file));
        if (table==="sentences") {
            data.forEach((row,i)=>{ if (row) sentence.run(n*1024+i,JSON.stringify(row)); });
        } else {
            const put=table==="definitions" ? definition : posting;
            for (const [word,value] of Object.entries(data)) put.run(word,JSON.stringify(value),n);
        }
    }
    const save=db.prepare("INSERT OR REPLACE INTO components VALUES(?,?)");
    const drop=db.prepare("DELETE FROM components WHERE file=?");
    for (const file of changed) if (parts.has(file)) save.run(file,parts.get(file)); else drop.run(file);
    return changed;
}

function reader(db) {
    const terms=db.prepare(`SELECT t.project,t.payload FROM terms t WHERE id IN
        (SELECT term FROM matches WHERE form IN (SELECT value FROM json_each(?))) ORDER BY id`);
    const sentence=db.prepare("SELECT payload FROM sentences WHERE id=?");
    const posting=db.prepare("SELECT payload FROM postings WHERE form=?");
    const definition=db.prepare("SELECT payload FROM definitions WHERE form=?");
    // 同一个词条可能被多条例句引用。只在当前只读快照中复用解析结果。
    const definitions=new Map();
    const family=db.prepare(`SELECT form,lemma,project FROM families WHERE form=? OR lemma=?
        OR lemma IN (SELECT lemma FROM families WHERE form=?) ORDER BY lemma,form,project`);
    return {
        ...localExamples(db),
        family(word) {
            const links=family.all(word,word,word);
            const forms=new Set(links.flatMap(({form,lemma})=>[lemma,form]));
            forms.delete(word);
            const parts=[...termKeys(word)].filter(part=>part!==word);
            return {forms:[...forms],links,parts};
        },
        *terms(keys) {
            for (const {project,payload} of terms.iterate(JSON.stringify([...keys])))
                yield [project,JSON.parse(payload)];
        },
        postings(word) {
            let id=0;
            return new Set(JSON.parse(posting.get(word)?.payload ?? "[]").map(delta=>id+=delta));
        },
        sentence:id=>JSON.parse(sentence.get(id).payload),
        definition(word) {
            if (!definitions.has(word)) {
                if (definitions.size>=512) definitions.delete(definitions.keys().next().value);
                definitions.set(word,JSON.parse(definition.get(word).payload));
            }
            return definitions.get(word);
        }
    };
}

// 将版本检查和查询放在同一个事务快照中，重建中断后仍可读取上一版。
export function withReviewIndex(root,work,loader) {
    let result;
    for (const index of reviewIndexes(root,loader)) result=work(index);
    return result;
}

// 消费期间保持只读事务。生产者异常或提前退出都会回滚并关闭连接。
export function* reviewIndexes(root,loader) {
    const dir=path.join(root,".local-game-inputs/review-index");
    mkdirSync(dir,{recursive:true});
    const db=new DatabaseSync(path.join(dir,"evidence-v2.sqlite3"));
    try {
        db.exec("PRAGMA busy_timeout=60000; PRAGMA journal_mode=WAL; CREATE TABLE IF NOT EXISTS revision (value TEXT)");
        db.exec(`CREATE TABLE IF NOT EXISTS view_stamp(stamp TEXT, local TEXT, version TEXT);
          CREATE TABLE IF NOT EXISTS local_examples(file TEXT,key TEXT,value TEXT,PRIMARY KEY(file,key)) WITHOUT ROWID`);
        const {stamp,local}=reviewStamp(root,loader);
        const matches=db.prepare("SELECT 1 FROM view_stamp JOIN revision ON version=value WHERE stamp=?");
        const current=()=>!!matches.get(stamp);
        const check=()=>{
            if (reviewStamp(root,loader).stamp!==stamp) throw Error("校对期间共享词库发生变化，请重试");
        };
        db.exec("BEGIN");
        if (!current()) {
            db.exec("ROLLBACK; BEGIN IMMEDIATE");
            if (!current()) {
                const source=reviewSnapshot(root,loader);
                const revision="2:"+source.version;
                populate(db,source);
                refreshLocal(db,root,local);
                check();
                db.exec("DELETE FROM revision; DELETE FROM view_stamp");
                db.prepare("INSERT INTO revision VALUES(?)").run(revision);
                db.prepare("INSERT INTO view_stamp VALUES(?,?,?)").run(stamp,local,revision);
            }
            db.exec("COMMIT; BEGIN");
            if (!current()) throw Error("校对索引版本变化，请重试");
        }
        yield reader(db);
        check();
        db.exec("COMMIT");
    } finally {
        if (db.isTransaction) db.exec("ROLLBACK");
        db.close();
    }
}
