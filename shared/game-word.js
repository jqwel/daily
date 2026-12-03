"use strict";

const mergedGameWord = (() => {
    function el(tag, text, className) {
        const node = document.createElement(tag);
        if (text) node.textContent = text;
        if (className) node.className = className;
        return node;
    }
    function external(label, url) {
        const link = el("a",label);
        link.href = url; link.target = "_blank"; link.rel = "noopener noreferrer";
        return link;
    }
    const owners = ids => ids.map(id=>gameWordProjects[id]).join("、");
    function credit(data) {
        const line = el("small",null,"game-credit");
        for (const [side,id,author,cc] of [["英",...data.slice(0,3)],["中",...data.slice(3)]]) {
            if (line.childNodes.length) line.append(" · ");
            if (!id) { line.append("本站参考译文"); continue; }
            line.append(external(side+" · "+(author && author !== "\\N" ? author : "Tatoeba"),"https://tatoeba.org/en/sentences/show/"+id),
                " ",external(cc ? "CC0" : "CC BY 2.0 FR",cc ? "https://creativecommons.org/publicdomain/zero/1.0/" : "https://creativecommons.org/licenses/by/2.0/fr/"));
        }
        return line;
    }
    async function example(box, sample, word, load, sourceIds) {
        const [label,en,zh,citation,reference,note,scene] = sample;
        const caption = sourceIds ? [el("small",owners(sourceIds)+" · "+label,"game-credit")] : [];
        const show = (english,chinese) => {
            box.replaceChildren(...caption,gameLexiconUI.markedText(english,word),el("p",chinese));
            if (scene) {
                const [place,surface,source,capture,phrases] = scene;
                const line = el("small",null,"game-credit");
                line.append([place,surface].filter(Boolean).join(" · "));
                if (source) line.append(" · ",external(source[0],source[1]));
                if (capture) line.append(" · ",external("游戏画面",capture));
                box.append(line);
                if (phrases?.length) box.append(el("p",phrases.join(" · "),"game-phrases"));
            }
            if (citation) box.append(credit(citation));
            if (note) box.append(el("small",note.join(" · "),"game-credit"));
        };
        if (!reference) { show(en,zh); return; }
        try {
            box.replaceChildren(...caption,el("p","正在读取原句…"));
            if (typeof gameExamples === "undefined") await load("games/gta-vi/lexicon/game-examples.js");
            const [key,ref,context] = reference;
            const [english,chinese] = await gameExamples.pair(key,ref);
            show(english,chinese);
            if (context) box.append(el("small","本站补充 · "+context));
        } catch {
            const retry = el("button","重新读取原句");
            retry.onclick=()=>example(box,sample,word,load,sourceIds);
            box.replaceChildren(...caption,retry);
        }
    }
    function attribution(id,row) {
        const label = owners([id]) + " · " + row.place;
        const line = el("small",null,"game-credit");
        line.append(row.url ? external(label,row.url) : label);
        if (row.zh) line.append(" · " + row.label);
        else if (row.note) line.append(" · " + row.note[0]);
        else line.append(" · 英文原文");
        return line;
    }

    async function selected(item,load) {
        const [ipa,examples,registers,evidence,metadata] = await gameLibrary.definition(item.word,load);
        const contributors = gameLibrary.entry(item.word).members;
        const members = item.members ? contributors.filter(m=>item.members.some(member=>member.id===m.id)) : contributors;
        const first = members[0].id, index = metadata[first][0];
        return {ipa,examples,registers,evidence,metadata,members,first,sample:examples[index][1]};
    }
    async function quizExample(item) {
        const {first,sample} = await selected(item,dailyWords.load);
        const [label,en,zh,,reference,note] = sample;
        if (!reference) return [en,[zh,note?.[1]].filter(Boolean).join(" · "),owners([first])+" · "+label];
        if (typeof gameExamples === "undefined") await dailyWords.load("games/gta-vi/lexicon/game-examples.js");
        const [english,chinese] = await gameExamples.pair(...reference.slice(0,2));
        return [english,[chinese,reference[2]].filter(Boolean).join(" · "),owners([first])+" · "+label];
    }
    async function render(root,item,load,base,signal) {
        const [data] = await Promise.all([selected(item,load),
            typeof gameLexiconUI === "undefined" ? load("games/fieldbook/lexicon-ui.js") : null,
            load("shared/game-sources.js")]);
        if (signal.aborted || !root.isConnected) return;
        const {ipa,examples,registers,evidence,metadata,members,sample} = data;
        const {senses} = gameLibrary.entry(item.word);
        const head = el("header"), title = el(root.closest("#entry-panel") ? "h1" : "h2",item.word);
        title.lang = "en";
        head.append(title);
        if (item.rating) head.append(dailyWords.frequencyBadge(item.rating,item.count),
            el("span","共 "+item.count.toLocaleString("zh-CN")+" 次","game-total"));
        head.append(dailyWords.entryActions(item.word));
        root.replaceChildren(head,el("p",ipa.map(v=>"/"+v+"/").join(" · "),"game-ipa"));
        root.append(dailyWords.links(item.word,item.scope || "games"));
        root.append(el("h3","释义"));
        for (const [,meaning] of senses) root.append(el("p",meaning,"game-meaning"));
        if (registers.length) root.append(gameLexiconUI.registerPanel(registers.map(([ids,[label,gloss,source,word]])=>
            [label,gloss,source,word,owners(ids)])));
        const usage = el("section",null,"game-example"), sources = el("section",null,"game-sources");
        const box = el("section",null,"game-quotation");
        usage.append(el("h3","例句"),box);
        root.append(usage,sources);
        example(box,sample,item.word,load);
        mergedGameSources.pages(sources,members,evidence,examples,metadata,load,base,signal,(slot,id,row)=>{
            slot.replaceChildren(attribution(id,row),gameLexiconUI.markedText(row.en,item.word));
            if (row.zh) slot.append(el("p",row.zh));
            if (row.note) slot.append(el("small",row.note[0],"game-credit"),el("p",row.note[1]));
        },(slot,[ids,source])=>example(slot,source,item.word,load,ids));
    }
    return {render,quizExample,credit};
})();
