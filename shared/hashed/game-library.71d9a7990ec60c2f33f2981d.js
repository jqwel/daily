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
        // 只在本作完整出处已成功显示后收起重复例句，加载失败仍能读例句。
        if (sameRecord || (sameSentence && records.some(({id,row})=>
            dailyWords.gameOwner(id)===owner && !row.excerpt && textKey(row.en)===english))) {
            for (const phrase of sample[6]?.[2] || []) phrases.add(phrase);
            if (example) example.remove();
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
        // 已绑定出处的代表句由当前页直接展示。若本页未读到该记录，再补独立例句。
        let example = linked ? document.createComment("source") :
            english && representative(sample,item.word,first,fromSource,load,signal);
        if (example) root.append(example);
        root.append(dailyWords.links(item.word,item.scope || "games"));
        const textSources = members.filter(({id})=>id==="gta" ||
            (!metadata[id][2] && !evidence[id]?.some(row=>row[3]===null)));
        const hasText = textSources.some(({id})=>metadata[id][1] ||
            examples.some(([ids,example])=>ids.includes(id) && gameLibrary.inlineSource(example)));
        const packed = members.filter(({id})=>
            gameProfiles[id]?.localSource==="ink" && metadata[id][2] && metadata[id][1]);
        async function fallback() {
            if (linked && example.isConnected && example.nodeType === Node.COMMENT_NODE && !signal.aborted) {
                const marker = example;
                const restored = await data.readSample().catch(()=>null);
                if (!restored || !marker.isConnected || signal.aborted) return;
                example = representative(restored,item.word,first,fromSource,load,signal);
                marker.replaceWith(example);
            }
        }
        if (!hasText && !packed.length) return fallback();
        const sources = el("section",null,"game-sources");
        root.append(sources);
        const usage = english && !fromSource ? {english,translation:sample[2]} : null;
        const direct = root.closest("#entry-panel") && new URLSearchParams(location.hash.slice(1)).has("source");
        async function readSources() {
            await load("shared/game-sources.js");
            if (signal.aborted || !sources.isConnected) return;
            const local = packed.length ? Promise.all(packed.map(member=>
                mergedGameSources.localInkFeed({...member,word:item.word},metadata,load).catch(()=>null)
            )).then(feeds=>feeds.filter(Boolean)) : [];
            await mergedGameSources.pages(sources,textSources.map(m=>({...m,term:item.word})),evidence,examples,metadata,load,base,signal,
                (box,records)=>sourceGroup(box,records,item.word,sample,english,dailyWords.gameOwner(first),example,rid),usage,local);
        }
        return deferSources(sources,signal,()=>readSources().finally(fallback),
            {direct:direct && !restoreSources,restore:restoreSources,eager:linked || !!packed.length});
    }
    return {render,quizExample,credit,prependSourceTags,sceneSources,bilingualText};
})();
