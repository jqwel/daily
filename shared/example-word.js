"use strict";

const exampleWord = (() => {
    const load = dailyWords.load;
    const folder = "shared/example-words/";
    function element(tag, text, style) {
        const item = document.createElement(tag);
        if (text) item.textContent = text;
        if (style) item.className = style;
        return item;
    }
    async function readSource(ref) {
        if (ref.length === 4) {
            const [label,en,zh,href] = ref;
            return {en,zh,label,href};
        }
        const [key,pos] = ref;
        const words = await load("shared/game-words/"+dailyWords.gameBucket(key)+".js");
        const [owners,[label,english,chinese,credit,located,note,scene]] = words[key][1][pos];
        let en=english, zh=chinese;
        if (located) {
            await load("games/gta-vi/lexicon/game-examples.js");
            [en,zh] = await gameExamples.pair(...located.slice(0,2));
        }
        return {en,zh,key,owners,label,credit,scene,note:note || (located?.[2] && ["本站补充",located[2]])};
    }
    function sourceLink(label,href,base) {
        const link = element("a",label);
        link.href = new URL(href,base);
        if (link.origin !== location.origin) { link.target="_blank"; link.rel="noopener noreferrer"; }
        return link;
    }
    function sourceLine({label,credit,href,owners,scene},base) {
        if (href) return sourceLink(label,href,base);
        const source = element("small","","game-credit");
        for (const [id,key] of [...owners].sort(([a],[b])=>gameLibrary.priority(a)-gameLibrary.priority(b))) {
            const link = element("a",gameWordProjects[id]);
            link.href = new URL("games/all/index.html#entry="+encodeURIComponent(key),base);
            link.dataset.lookupWord = key;
            link.dataset.lookupProject = id;
            if (source.childNodes.length) source.append("、");
            source.append(link);
        }
        source.append(" · "+label);
        if (credit) source.append(" · ",mergedGameWord.credit(credit));
        if (scene) {
            const [place,surface,origin,capture] = scene;
            for (const text of [place,surface]) if (text) source.append(" · "+text);
            for (const link of [origin,capture && ["游戏画面",capture]]) {
                if (link) source.append(" · ",sourceLink(link[0],link[1],base));
            }
        }
        return source;
    }
    async function sentence(id,word,base,retry) {
        const rows = await load(folder+"sentences-"+Math.floor(id/1024)+".js");
        const entry = rows[id%1024];
        const refs = Array.isArray(entry[0]) ? entry : [entry];
        const loaded = await Promise.allSettled(refs.map(readSource));
        const samples = loaded.filter(result=>result.status==="fulfilled").map(result=>result.value);
        if (!samples.length) throw loaded[0].reason;
        const translations = new Map();
        function addTranslation(zh,{label,credit,owners,key,href,scene}) {
            if (!translations.has(zh)) translations.set(zh,new Map());
            const sources = translations.get(zh);
            // A missing linked translation has no translator or license of its own.
            const citation = credit?.[3] ? credit : credit?.slice(0,3);
            const identity = JSON.stringify([label,citation,href,scene?.slice(0,4)]);
            if (!sources.has(identity)) sources.set(identity,{label,credit:citation,href,scene,owners:new Map()});
            const links = sources.get(identity).owners;
            for (const id of owners || []) if (!links.has(id)) links.set(id,key);
        }
        for (const sample of samples) {
            addTranslation(sample.zh,sample);
            if (sample.note?.[1]) addTranslation(sample.note[1],{...sample,label:sample.note[0],credit:null});
        }
        const content = document.createDocumentFragment();
        const english = gameLexiconUI.markedText(samples[0].en,word);
        if (translations.size>1) content.append(english);
        for (const [zh,sources] of translations) {
            for (const source of sources.values()) content.append(sourceLine(source,base));
            if (translations.size===1) content.append(english);
            if (zh) content.append(element("p",zh));
        }
        if (samples.length<refs.length) {
            const button=element("button","重新读取其余出处");
            button.onclick=retry;
            content.append(button);
        }
        return content;
    }
    async function render(root,item,base,signal) {
        const key = item.spelling, bucket = dailyWords.gameBucket(key);
        const [wordRows,dictionary] = await Promise.all([load(folder+"words-"+bucket+".js"),load(folder+"dictionary-"+bucket+".js"),
            gameLibrary.loadEntry(key),load("shared/game-word.js"),load("games/fieldbook/lexicon-ui.js")]);
        if (signal.aborted) return;
        const game = gameLibrary.entry(key);
        const [ipa,extra,wiki] = Object.hasOwn(dictionary,key) ? dictionary[key] : [];
        const header = element("header",null,"example-word-header");
        const title = element("h2",item.word);
        title.lang = "en";
        header.append(title,dailyWords.entryActions(item.word));
        root.replaceChildren(header);
        if (ipa || game?.ipa) root.append(element("p","/"+(ipa || game.ipa)+"/","game-ipa"));
        const senses = new Set([extra,...(game?.senses || []).map(([,sense])=>sense)].filter(Boolean));
        for (const sense of senses) root.append(element("p",sense,"game-meaning"));
        if (wiki) {
            const source=element("a","中文维基词典 · 简体转写");
            source.href="https://zh.wiktionary.org/wiki/"+encodeURIComponent(wiki)+"#英语";
            const license=element("a","CC BY-SA 4.0");
            license.href="https://creativecommons.org/licenses/by-sa/4.0/";
            for (const link of [source,license]) { link.target="_blank"; link.rel="noopener noreferrer"; }
            root.append(source," · ",license);
        }
        let sum=0;
        const refs = wordRows[key].map(n=>sum+=n);
        let page=1,version=0;
        const controls=element("div");
        const examples=element("section");
        root.append(element("h3",refs.length.toLocaleString("zh-CN")+" 条例句"),controls,examples);
        function show(next) {
            page=next;
            const turn=++version, size=10;
            const last=Math.ceil(refs.length/size);
            const start=(page-1)*size, end=Math.min(page*size,refs.length);
            gameLexiconUI.sourcePages(controls,"例句",page,last,start,end,show);
            examples.replaceChildren();
            for (const id of refs.slice(start,end)) {
                const box=element("article","正在读取例句…","game-quotation");
                examples.append(box);
                sentence(id,item.word,base,()=>show(page)).then(content=>{
                    if (signal.aborted || turn!==version) return;
                    box.replaceChildren(content);
                }).catch(()=>{ if (!signal.aborted && turn===version) {
                    const retry=element("button","重新读取例句"); retry.onclick=()=>show(page); box.replaceChildren(retry);
                }});
            }
        }
        show(1);
    }
    return {render};
})();
