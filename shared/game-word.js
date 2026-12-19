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
