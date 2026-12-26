import {readFileSync} from "node:fs";
import {createHash} from "node:crypto";
import path from "node:path";
import {writeChanged} from "./write-generated-text.mjs";

// 只发布可选位置。游戏沿用浏览页的稳定编号和星级阈值，例句剔除已收录的游戏词。
export function randomLayout(collections,projects,slots,catalogue,excluded,words) {
    const games=new Set(catalogue.map(([word])=>words.spelling(word)));
    const sections=[];
    function section(id,items,eligible) {
        const bits=Buffer.alloc(Math.ceil(items.length/8));
        let count=0;
        items.forEach((item,i)=>{
            if (!eligible(item)) return;
            bits[i>>>3]|=1<<(i&7);
            count++;
        });
        if (count) sections.push([id,count,items.length,count===items.length ? "" : bits.toString("base64")]);
        return count;
    }
    const count=section("games",slots,word=>games.has(word)&&!excluded.has(word));
    if (count!==games.size-excluded.size) throw Error("随机词池与游戏词典不一致");
    for (const [id,items] of collections) {
        if (Object.hasOwn(projects,id)) continue;
        section(id,items,([word])=>id!=="examples"||!games.has(words.spelling(word)));
    }
    return sections;
}

export function writeRandomIndex(root,collections,projects,catalogue,excluded,words) {
    const file=name=>path.join(root,"shared",name);
    const slots=JSON.parse(readFileSync(file("game-titles/browse/games/slots.json"),"utf8"));
    const sections=randomLayout(collections,projects,slots,catalogue,excluded,words);
    const front=readFileSync(file("game-titles/front/games.js"),"utf8");
    const {pageSize,ratings}=JSON.parse(front.slice(front.indexOf(" = ")+3).trim().slice(0,-1));
    const hash=createHash("sha256").update(JSON.stringify(sections));
    for (const [id,rows] of collections) hash.update(JSON.stringify([id,rows]));
    const version=hash.digest("hex").slice(0,24);
    const data=JSON.stringify({sections,pageSize,ratings,version});
    writeChanged(file("lookup-random.js"),"document.currentScript.records = "+data+";\n");
}
