"use strict";

// One spelling has one set of Chinese senses; the selected title only limits evidence and frequency.
const gameLibrary = (() => {
    const order = Object.keys(gameProfiles);
    const priority = id => order.includes(id) ? order.indexOf(id) : order.length;
    const owner = dailyWords.gameOwner;
    const entries = new Map();
    function add([word,ipa,senses,listings,registered]) {
        const spelling = dailyWords.spelling(word);
        const members = [], scenes = [];
        for (const [id,count,,scene,mask,locator,oldWord] of listings) {
            if (scene) scenes.push({id,scene,slug:id==="missions" ? locator : "",oldWord});
            if (members.some(m=>m.id===id)) continue;
            members.push({id,count,word:id!=="missions" && id!=="gta" && locator || word,mask,recordKey:id==="gta" ? locator : null,
                href:"games/"+(owner(id)==="gta" ? "gta-vi" : id)+"/index.html#entry="+encodeURIComponent(word)});
        }
        members.sort((a,b)=>priority(a.id)-priority(b.id));
        // A previously opened word must resume its source order when the full catalogue arrives.
        entries.delete(spelling);
        entries.set(spelling,{id:"games",word,spelling,ipa,senses,registered,gloss:senses.map(([,meaning])=>meaning).join("　"),members,scenes});
    }
    const full = typeof gameCatalogueRows !== "undefined";
    if (full) gameCatalogueRows.forEach(add);
    async function loadEntry(word) {
        const spelling = dailyWords.spelling(word);
        if (full || entries.has(spelling)) return;
        const records = await dailyWords.load(dailyWords.gameCatalogueFile(spelling));
        if (entries.has(spelling)) return;
        // 旧版页面可能仍持有按拼写索引的串行化目录。
        if (!Array.isArray(records)) {
            if (Object.hasOwn(records,spelling)) add(JSON.parse(records[spelling]));
            return;
        }
        const row=records.find(([name])=>dailyWords.spelling(name)===spelling);
        if (row) add(row);
    }
    function definitionPack(word,load) {
        return load(dailyWords.gameDefinitionFile(word));
    }
    async function definition(word,load) {
        const [pack] = await Promise.all([definitionPack(word,load),loadEntry(word)]);
        return pack[dailyWords.spelling(word)];
    }
    function entry(word) { return entries.get(dailyWords.spelling(word)); }
    function forScope(item,scope) {
        if (!item) return;
        const all = scope === "games";
        const members = all ? item.members : item.members.filter(m=>owner(m.id)===scope);
        if (members.length) return {...item,scope,members,scenes:all ? item.scenes : item.scenes.filter(s=>owner(s.id)===scope),
            count:members.reduce((n,m)=>n+m.count,0)};
    }
    function collection(scope) {
        const items = [];
        for (const item of entries.values()) {
            const row = forScope(item,scope);
            if (row) items.push(row);
        }
        items.sort((a,b)=>b.count-a.count || a.word.localeCompare(b.word,"en"));
        const scale = dailyWords.frequencyScale(items.filter(i=>i.count).map(i=>i.count));
        for (const item of items) item.rating = item.count ? scale(item.count) : null;
        return items;
    }
    const titles = [...new Set(order.map(owner))];
    function openBook(scope,front) {
        let pool;
        const index = new Map();
        function listed([word,ipa,gloss,count,rating,owners]) {
            const spelling = dailyWords.spelling(word);
            if (!index.has(spelling)) index.set(spelling,{word,ipa,gloss,count,rating,scope,spelling,members:owners.map(id=>({id}))});
            return index.get(spelling);
        }
        async function wordPool() { return pool ??= await dailyWords.load(front.pool); }
        async function find(key,{preloadDefinition = false,preloadSources = false} = {}) {
            if (Object.hasOwn(front.aliases,key)) key = dailyWords.spelling(front.aliases[key]);
            if (preloadDefinition) {
                definitionPack(key,dailyWords.load).catch(()=>{});
                if (preloadSources) dailyWords.prepareSources(key,scope);
            }
            if (!index.has(key)) {
                await loadEntry(key);
                const row = forScope(entry(key),scope);
                if (!row) return;
                row.rating = front.ratings.find(([min])=>row.count>=min)?.[1] || null;
                index.set(key,row);
            }
            return index.get(key);
        }
        const book = {items:front.rows.map(listed),total:front.total,scenes:front.scenes,listed,wordPool,find};
        return book;
    }
    const inlineSource = ([label])=>label==="游戏画面原文" || label==="语言表原文";
    return {entry,loadEntry,definition,collection,openBook,owner,titles,priority,inlineSource};
})();

Object.assign(dailyWords.shardRoutes,{"shared/game-catalogue/":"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","shared/game-words/":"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","shared/source-pages/":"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","shared/word-links/":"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"});

;
"use strict";

const gameLexiconUI = (() => {
    const el = (tag, cls, text) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined) node.textContent = text;
        return node;
    };
    const part = String.raw`(?:n|v|vt|vi|a|adj|ad|adv|pron|prep|conj|art|det|num|interj|int|aux|modal|abbr|pl|vbl|phr|pref|suf|exclam|comb|na|un|ph)\.`;
    const form = "(?:过去式|过去分词|现在分词|第三人称单数|复数形式|复数|比较级|最高级)";
    const lemma = String.raw`[a-zA-Z][a-zA-Z'’-]*(?: +[a-zA-Z][a-zA-Z'’-]*)* *的 *`;
    const grammar = "(?:" + part + "|" + lemma + form + ")";
    const separator = new RegExp(String.raw`[ \t]+/[ \t]+(?=${grammar})|(?<=[。；;）)]) *(?=${grammar})`,"gu");
    const parentheticForm = new RegExp("[（(] *("+lemma+form+"(?:[、和与及或]"+form+")*) *[）)](?=$|[。；;，,\\n])","gu");
    const inlinePart = new RegExp("(?<=[\\p{Script=Han}]) +(?="+part+")","gu");
    const pairedForms = new RegExp("("+lemma+")("+form+") *(、|和|与|及|或|, *) *("+form+")","gu");
    const pairedParts = new RegExp("^("+part+") *(?:& *|和 *)?("+part+") *(.*)$","u");
    function formatMeaning(text) {
        // Only grammatical boundaries start a line. A slash inside a gloss or an English phrase stays intact.
        const lines = text.replaceAll("　","\n").replace(separator,"\n").replace(inlinePart,"\n")
            .replace(parentheticForm,(_,description)=>"\n"+description)
            .replace(pairedForms,(phrase,base,first,join,second)=>{
                if ((first==="过去式" && second==="过去分词") || (first==="过去分词" && second==="过去式")) return phrase;
                return base+first+"\n"+(join==="或" ? "或 " : "")+base+second;
            });
        return lines.split("\n").map(line=>line.trim()).filter(Boolean).map(line=>{
            const pair=line.match(pairedParts);
            return pair ? pair[1]+" "+pair[3]+"\n"+pair[2]+" "+pair[3] : line;
        }).join("\n");
    }
    function listEntry({key, title, ipa, gloss, stars, open, expand, toggle, select}) {
        const row = el("details","lex-entry"), summary = el("summary");
        row.dataset.word = key;
        const head = el("div","lex-headword"), word = el("strong","", title);
        word.lang = "en";
        head.append(word,el("small","ipa",ipa));
        summary.append(head,stars,el("span","lex-gloss",formatMeaning(gloss)));
        row.append(summary);
        row.open = open;
        if (select) summary.addEventListener("click", () => { if (!row.open) select(); });
        row.ontoggle = () => {
            if (row.open && row.childElementCount === 1) row.append(expand());
            toggle?.(row.open);
        };
        return row;
    }
    function pattern(word) {
        const literal = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const numberBoundary = /^\d/.test(word) ? "(?<!\\d[,.])" : "";
        const escaped = numberBoundary + literal.replaceAll("'", "['’‘]").replaceAll("-", "[-‐‑]").replaceAll(" ", "(?:\\*(?!\\*))?[ \\t]+(?:\\*(?!\\*))?");
        const letter = "[\\p{L}\\p{N}_'’‘]", dash = "[-‐‑]";
        const ordinary = "(?<!" + letter + ")(?:(?<!" + dash + ")|(?<=" + dash + "{2}))"
            + escaped + "(?!" + letter + "|" + dash + "(?!" + dash + "))";
        const quoted = "(?<=['‘])(?<!" + letter + "['‘])" + escaped + "(?=[.!?,:;…]*['’](?![\\p{L}\\p{N}_]))";
        const titleWord = "[\\p{L}\\p{N}_-]+";
        const titleStart = "(?<=['‘])(?<!" + letter + "['‘])" + escaped
            + "(?=(?: " + titleWord + ")+[.!?,:;…]*['’](?![\\p{L}\\p{N}_]))";
        const titleEnd = "(?<=(?<!" + letter + ")['‘](?:" + titleWord + " )+)" + escaped
            + "(?=['’](?![\\p{L}\\p{N}_]))";
        return new RegExp([ordinary, quoted, titleStart, titleEnd].join("|"), "giu");
    }
    function markedText(text, word) {
        const line = el("p", "example");
        line.lang = "en";
        let start = 0;
        for (const hit of text.matchAll(pattern(word))) {
            line.append(text.slice(start, hit.index), el("strong", "", hit[0]));
            start = hit.index + hit[0].length;
        }
        line.append(text.slice(start));
        return line;
    }
    function sourcePages(bar, groupName, page, pages, start, end, change) {
        const number = new Intl.NumberFormat("zh-CN");
        bar.className = "source-pages";
        const range = el("span", "", "第 " + number.format(start + 1) + "–" + number.format(end) + " 条");
        bar.replaceChildren(range);
        appendPageControls(bar, groupName + "出处", page, pages, change);
    }
    function appendPageControls(bar, name, page, pages, change) {
        for (const [label, target] of [["首页", 1], ["上一页", page - 1], ["下一页", page + 1], ["末页", pages]]) {
            const button = el("button", "text-button", label);
            button.type = "button";
            button.disabled = target === page || target < 1 || target > pages;
            button.setAttribute("aria-label", name + label);
            button.onclick = () => change(target);
            bar.append(button);
        }
        if (pages > 2) {
            const form = el("form", "source-jump-page");
            const field = el("input");
            field.type = "number";
            field.min = "1";
            field.max = pages;
            field.required = true;
            field.value = page;
            field.inputMode = "numeric";
            field.setAttribute("aria-label", name + "页码");
            const go = el("button", "text-button", "跳页");
            form.append(field, el("span", "", "/ " + pages.toLocaleString("zh-CN") + " 页"), go);
            form.onsubmit = event => {
                event.preventDefault();
                if (field.checkValidity()) change(field.valueAsNumber);
            };
            bar.append(form);
        } else {
            bar.append(el("span", "", "第 " + page + " / " + pages + " 页"));
        }
    }
    function editorialRegisters(meaning) {
        const senses = [];
        const leading = meaning.match(/^（([^）]*(?:俚语|口语|粗俗|委婉语)[^）]*)）([^。]+。?)/);
        if (leading) senses.push([leading[1],leading[2],"本站"]);
        else if (/^[\p{L}'’-]+ 的口语(?:省音|弱读|拼写|写法)[。，]/u.test(meaning)) {
            senses.push(["口语写法",meaning,"本站"]);
        }
        const irony = meaning.split("。").find(sentence=>/语气带反讽|也能反讽/.test(sentence));
        if (irony) senses.push(["反讽",irony+"。","本站"]);
        return senses;
    }
    function registerPanel(senses) {
        const panel = document.createElement("section");
        if (!senses.length) return panel;
        panel.className = "register-senses";
        const title = document.createElement("h3");
        title.textContent = "义项与语域";
        panel.append(title);
        const wiki = new Set();
        for (const [register, gloss, source, head, games] of senses) {
            const p = document.createElement("p");
            const label = document.createElement("strong");
            label.textContent = register + "　";
            p.append(label, gloss);
            if (games) p.append(el("small","game-credit",games));
            panel.append(p);
            if (source === "维基词典") wiki.add(head);
        }
        const credit = document.createElement("small");
        credit.append("释义来源 · " + [...new Set(senses.map(s => s[2]))].join("、"));
        for (const head of wiki) {
            const a = document.createElement("a");
            a.href = "https://zh.wiktionary.org/wiki/" + encodeURIComponent(head) + "#%E8%8B%B1%E8%AA%9E";
            a.textContent = head;
            credit.append(" · ", a);
        }
        if (wiki.size) {
            const license = document.createElement("a");
            license.href = "https://creativecommons.org/licenses/by-sa/4.0/";
            license.textContent = "CC BY-SA 4.0";
            credit.append(" · ", license);
        }
        panel.append(credit);
        return panel;
    }
    return {listEntry, formatMeaning, pattern, markedText, sourcePages, appendPageControls, registerPanel, editorialRegisters};
})();

;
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
    function sceneSources(id,[place,surface]) {
        return [{id,description:[place,surface].filter(Boolean).join(" · ")}];
    }
    function prependSourceTags(box,sources) {
        if (!sources.length) return;
        const games = new Map();
        for (const {id,description,translation} of sources) {
            const game = dailyWords.gameOwner(id);
            if (!games.has(game)) games.set(game,new Set());
            const detail = [description,translation].filter(Boolean).join(" · ");
            if (detail) games.get(game).add(detail);
        }
        const tags = el("div",null,"game-source-tags");
        for (const [game,descriptions] of games) {
            const tag = el("span",gameWordProjects[game],"game-source-tag");
            if (descriptions.size) tag.setAttribute("aria-description",[...descriptions].join("；"));
            tags.append(tag);
        }
        box.prepend(tags);
    }
    const textKey = dailyWords.sentenceText;

    function bilingualText(box,english,word,translations) {
        box.append(gameLexiconUI.markedText(english,word));
        for (const text of translations) if (text) box.append(el("p",text));
    }
    function exampleTranslation(box,sample,translations) {
        const [,,zh,citation,,note] = sample;
        if (zh && !translations?.has(textKey(zh))) box.append(el("p",zh));
        if (citation) box.append(credit(citation));
        if (note && !translations?.has(textKey(note[1]))) box.append(el("small",note.join(" · "),"game-credit"));
    }
    function usageExample(sample,word,id,fromSource) {
        const box = el("section",null,"game-quotation"), section = el("section",null,"game-example");
        box.append(gameLexiconUI.markedText(sample[1],word));
        exampleTranslation(box,sample);
        const scene = sample[6];
        if (scene) {
            prependSourceTags(box,sceneSources(id,scene));
            if (scene[2]?.length) box.append(el("p",scene[2].join(" · "),"game-phrases"));
        } else if (fromSource) prependSourceTags(box,[{id,description:sample[0]}]);
        section.append(el("h3",sample[0]==="本站例句" ? sample[0] : "例句"),box);
        return section;
    }
    function sourceGroup(box,records,word,sample,english,owner,example,rid) {
        box.replaceChildren();
        if (!records.length) return;
        const {en} = (records.find(({row})=>!row.excerpt) || records[0]).row;
        const translations = new Map();
        function addTranslation(text,id,row,label) {
            const normalized = textKey(text);
            if (!translations.has(normalized)) translations.set(normalized,{text,sources:[]});
            const {sources} = translations.get(normalized);
            if (row.scene) sources.push(...sceneSources(id,row.scene));
            else sources.push({id,description:[row.place,label].filter(Boolean).join(" · ")});
        }
        for (const {id,row} of records) {
            if (row.zh || !row.note) addTranslation(row.zh || "",id,row,row.zh ? row.label : "英文原文");
            if (row.note) addTranslation(row.note[1],id,row,row.note[0]);
        }
        const variants = [...translations.values()];
        bilingualText(box,en,word,variants.map(({text})=>text));
        if (records.some(({row})=>row.label==="本站补译" && row.zh))
            box.append(el("small","本站补译","game-credit"));
        const reference = sample[4];
        const sameRecord = rid != null && records.find(({id,row})=>id===owner && row.id===rid);
        const sameSentence = english===textKey(en);
        if (sameSentence) exampleTranslation(box,sample,translations);
        const saved = sameRecord?.row?.example;
        if (saved) exampleTranslation(box,saved,translations);
        if (sameRecord && reference?.[2] && !translations.has(textKey(reference[2]))) {
            box.append(el("small","本站补充 · "+reference[2],"game-credit"));
        }
        const phrases = new Set(records.flatMap(({row})=>row.scene?.[2] || []));
        // 出处已显示，独立例句不再占位。只把匹配该出处的搭配附在原句下。
        if (example) example.remove();
        if (sameRecord || (sameSentence && records.some(({id,row})=>
            dailyWords.gameOwner(id)===owner && !row.excerpt && textKey(row.en)===english))) {
            for (const phrase of sample[6]?.[2] || []) phrases.add(phrase);
        }
        if (phrases.size) box.append(el("p",[...phrases].join(" · "),"game-phrases"));
        prependSourceTags(box,variants.flatMap(({text,sources})=>
            variants.length===1 ? sources : sources.map(source=>({...source,translation:text}))));
    }

    async function selected(item,load) {
        const [ipa,examples,registers,evidence,metadata] = await gameLibrary.definition(item.word,load);
        const contributors = gameLibrary.entry(item.word).members;
        const members = item.members ? contributors.filter(m=>item.members.some(member=>member.id===m.id)) : contributors;
        const first = members[0].id, index = metadata[first][0];
        const key = dailyWords.spelling(item.word), raw = examples[index][1];
        const sample = Array.isArray(raw[1]) ? raw : dailyWords.unpackSample(key,raw);
        const readSample = ()=>dailyWords.readSample(key,examples[index],evidence);
        return {ipa,examples,registers,evidence,metadata,members,first,sample,readSample};
    }
    async function sourcedExample(reference,load) {
        if (typeof gameExamples === "undefined") await load("games/gta-vi/lexicon/game-examples.js");
        return gameExamples.pair(...reference.slice(0,2));
    }
    async function quizExample(item) {
        const {first,readSample} = await selected(item,dailyWords.load);
        const [label,en,zh,,reference,note] = await readSample();
        if (!reference) return [en,[zh,note?.[1]].filter(Boolean).join(" · "),owners([first])+" · "+label];
        const [english,chinese] = await sourcedExample(reference,dailyWords.load);
        return [english,[chinese,reference[2]].filter(Boolean).join(" · "),owners([first])+" · "+label];
    }
    function representative(sample,word,id,fromSource,load,signal) {
        if (!sample[4]) return usageExample(sample,word,id,fromSource);
        const body = el("section",null,"game-example");
        const reference = sample[4];
        async function read() {
            body.replaceChildren(el("h3","例句"),el("p","正在读取例句…"));
            try {
                const [en,zh] = await sourcedExample(reference,load);
                if (signal.aborted || !body.isConnected) return;
                const quote = el("section",null,"game-quotation");
                bilingualText(quote,en,word,[zh]);
                if (reference[2]) quote.append(el("small","本站补充 · "+reference[2],"game-credit"));
                prependSourceTags(quote,[{id,description:sample[0]}]);
                body.replaceChildren(el("h3","例句"),quote);
            } catch {
                if (signal.aborted || !body.isConnected) return;
                const retry = el("button","重新读取例句");
                retry.type = "button";
                retry.onclick = read;
                body.replaceChildren(el("h3","例句"),retry);
            }
        }
        read();
        return body;
    }
    function deferSources(sources,signal,read,{direct,restore,eager}) {
        const heading = el("h3","游戏出处");
        const button = el("button","加载游戏出处");
        button.type = "button";
        const slot = el("div",null,"game-sources-pending");
        slot.append(button);
        sources.append(heading);
        sources.append(slot);
        const observer = new IntersectionObserver(([entry])=>{
            if (entry.isIntersecting) start();
        },{rootMargin:"500px 0px"});
        function stop() {
            observer.disconnect();
            signal.removeEventListener("abort",stop);
        }
        async function start() {
            if (signal.aborted || !sources.isConnected || button.disabled) return;
            stop();
            button.disabled = true;
            slot.setAttribute("aria-busy","true");
            button.hidden = true;
            try {
                await read();
                if (direct && !signal.aborted && sources.isConnected)
                    sources.querySelector("h3")?.scrollIntoView({block:"start"});
            } catch {
                if (signal.aborted || !sources.isConnected) return;
                slot.removeAttribute("aria-busy");
                sources.replaceChildren(heading,slot);
                button.hidden = false;
                button.disabled = false;
                button.textContent = "重新读取出处";
            }
        }
        button.onclick = start;
        signal.addEventListener("abort",stop,{once:true});
        if (restore) return start();
        if (direct || eager) start();
        else observer.observe(button);
    }

    async function render(root,item,load,base,signal,{restoreSources = false} = {}) {
        if (typeof mergedGameSources==="undefined") load("shared/game-sources.js").catch(()=>{});
        const data = await selected(item,load);
        if (signal.aborted || !root.isConnected) return;
        const {ipa,examples,registers,evidence,metadata,members,sample,first} = data;
        const {senses} = gameLibrary.entry(item.word);
        const head = el("header"), title = el(root.closest("#entry-panel") ? "h1" : "h2",item.word);
        title.lang = "en";
        head.append(title);
        if (item.rating) head.append(dailyWords.frequencyBadge(item.rating,item.count),
            el("span","共 "+item.count.toLocaleString("zh-CN")+" 次","game-total"));
        head.append(dailyWords.entryActions(item.word,"games"));
        root.replaceChildren(head,el("p",ipa.map(v=>"/"+v+"/").join(" · "),"game-ipa"));
        root.append(el("h3","释义"));
        for (const [,meaning] of senses) root.append(el("p",gameLexiconUI.formatMeaning(meaning),"game-meaning"));
        if (registers.length) root.append(gameLexiconUI.registerPanel(registers.map(([ids,[label,gloss,source,word]])=>
            [label,gloss,source,word,owners(ids)])));
        const english = typeof sample[1] === "string" && textKey(sample[1]);
        const rid = Array.isArray(sample[1]) ? evidence[first][sample[1][0]][0] : sample[4]?.[1][0];
        const linked = rid != null;
        const fromSource = linked || gameLibrary.inlineSource(sample) || members.some(({id})=>
            id!=="gta" && evidence[id]?.some(row=>{
                const en = examples[row[3]]?.[1][1];
                return typeof en==="string" && textKey(en)===english;
            }));
        // 首次读取期间只留占位，避免先显示例句再跳动。
        const marker = document.createComment("example");
        const sources = el("section",null,"game-sources");
        let example;
        root.append(marker);
        root.append(dailyWords.links(item.word,item.scope || "games"));
        const textSources = members.filter(({id})=>id==="gta" ||
            (!metadata[id][2] && !evidence[id]?.some(row=>row[3]===null)));
        const hasText = textSources.some(({id})=>metadata[id][1] ||
            examples.some(([ids,example])=>ids.includes(id) && gameLibrary.inlineSource(example)));
        const packed = members.filter(({id})=>
            gameProfiles[id]?.localSource==="ink" && metadata[id][2] && metadata[id][1]);
        function needsExample() {
            return marker.isConnected && !signal.aborted && !example?.isConnected &&
                !sources.querySelector(".game-source-tag");
        }
        async function fallback() {
            if (!needsExample()) return;
            const restored = linked ? await data.readSample().catch(()=>null) : sample;
            if (!restored || !needsExample()) return;
            example = representative(restored,item.word,first,fromSource,load,signal);
            marker.before(example);
        }
        if (!hasText && !packed.length) return fallback();
        root.append(sources);
        const usage = english && !fromSource ? {english,translation:sample[2]} : null;
        const direct = root.closest("#entry-panel") && new URLSearchParams(location.hash.slice(1)).has("source");
        async function readSources() {
            await load("shared/game-sources.js");
            if (signal.aborted || !sources.isConnected) return;
            const local = packed.length ? Promise.all(packed.map(member=>
                mergedGameSources.localInkFeed({...member,word:item.word},metadata,load)
            )) : [];
            await mergedGameSources.pages(sources,textSources.map(m=>({...m,term:item.word})),evidence,examples,metadata,load,base,signal,
                (box,records)=>sourceGroup(box,records,item.word,sample,english,dailyWords.gameOwner(first),example,rid),usage,local,fallback);
        }
        return deferSources(sources,signal,()=>readSources().finally(fallback),
            {direct:direct && !restoreSources,restore:restoreSources,eager:linked || !!packed.length});
    }
    return {render,quizExample,credit,prependSourceTags,sceneSources,bilingualText};
})();
