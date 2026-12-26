import {readFileSync} from "node:fs";

const channelsByCategory = new Map([["对白",1],["任务标题",2],["任务目标",4],["任务说明",4],["人物档案",8],["文字收集品",16]]);
const objectiveMarkup = /\[(?:OBJECTIVE_KEYWORD|CSS_END)\]/g;
const lineBreaks = /\[(?:LF|CR)\]/g;

export const watchDogsSourceText = text => text.replace(objectiveMarkup,"").replace(lineBreaks,"\n");

export default function watchDogsLegionCollection() {
    const title = "看门狗：军团";
    const {entries, records} = JSON.parse(readFileSync(new URL("reviewed-corpus.json",import.meta.url),"utf8"));
    return {
        id:"watch-dogs-legion", title, game:title,
        words:entries.map(([word,ipa,meaning,en,zh,sources])=>{
            let channels = 0;
            const examples = [["本站例句",en,zh]];
            const evidence = [];
            for (const [id] of sources) {
                const [english,chinese,place,category,url] = records[id];
                const channel = channelsByCategory.get(category);
                if (!channel) throw new Error("Unknown Watch Dogs: Legion source category: "+category);
                channels |= channel;
                evidence.push([id,place,null,examples.length]);
                examples.push(["语言表原文",watchDogsSourceText(english),
                    chinese.replace(lineBreaks,"\n"),null,null,null,
                    [place,"本站补译",["出处核对",url]]]);
            }
            return {word,count:sources.reduce((total,[,count])=>total+count,0),channels,
                href:"index.html#entry="+encodeURIComponent(word),
                definition:{ipa,meaning,examples,evidence,sourceCount:evidence.length}};
        })
    };
}
