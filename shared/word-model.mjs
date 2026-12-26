import {readFileSync} from "node:fs";
import {spelling} from "./words.js";

// 目录使用的分类与展示文案独立。作品专义、署名及语域说明仍保留原归属。
export function classifications(data = JSON.parse(readFileSync(new URL("game-classifications.json",import.meta.url),"utf8"))) {
    function keys(name) {
        const rows=data[name];
        const set=new Set(rows);
        if (!Array.isArray(rows) || rows.length!==set.size || rows.some(key=>!key || spelling(key)!==key))
            throw Error("分类词形重复或未规范化："+name);
        return set;
    }
    const credits=keys("credits"), register=keys("register");
    return {
        excludes:key=>key.startsWith("@") || credits.has(key),
        hasRegister:key=>register.has(key),
        validate(terms) {
            for (const key of [...credits,...register]) if (!terms.has(key)) throw Error("分类引用未收录词形："+key);
        }
    };
}

export const gameTags=classifications();

// 构建内部使用具名字段。紧凑数组仅用于既有静态文件协议。
export function gameTerm(project,word,definition,{count,scene="",channels=0,locator,oldWord}) {
    const key=spelling(word);
    const {ipa,meaning,examples,primary=0,evidence,sourceCount=0,sourceLocations,registers=[]}=definition;
    if (!key || !ipa || !meaning || !examples?.[primary] ||
        !Number.isSafeInteger(count) || count<0 || !Number.isSafeInteger(sourceCount) || sourceCount<0)
        throw Error("无效词条："+project+" / "+word);
    return {project,word,key,readings:ipa.split(", ").filter(Boolean),meaning,examples,primary,evidence,
        sourceCount,sourceLocations,registers,count,scene,channels,locator,oldWord};
}

export function catalogueListing(term,display) {
    const {project,word,count,scene,channels,locator,oldWord}=term;
    const row=[project,count,null,scene,channels];
    if (project==="missions") row.push(locator,oldWord);
    else if (project==="gta") row.push(locator);
    else if (display!==word) row.push(word);
    return row;
}
