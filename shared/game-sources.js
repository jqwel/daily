"use strict";

const mergedGameSources = (() => {
    const pools = new WeakMap();
    function reader(member, base, dialog) {
        let pool = pools.get(dialog);
        if (!pool) {
            pool = new Map();
            pools.set(dialog,pool);
            dialog.addEventListener("close",() => {
                for (const {frame} of pool.values()) frame.remove();
                pools.delete(dialog);
            },{once:true});
        }
        if (!pool.has(member.id)) {
            const frame = document.createElement("iframe");
            const url = new URL("games/fieldbook/source-reader.html",base);
            url.searchParams.set("game",new URL(member.href,base).pathname.split("/").at(-2));
            frame.hidden = true;
            frame.title = "游戏出处数据";
            const ready = new Promise((resolve,reject)=>{
                frame.onload = resolve;
                frame.onerror = () => {
                    pool.delete(member.id);
                    frame.remove();
                    reject(Error("出处索引读取失败"));
                };
            });
            frame.src = url.href;
            document.body.append(frame);
            pool.set(member.id,{frame,ready});
        }
        return pool.get(member.id);
    }

    async function fieldbook(member,offset,limit,base,dialog,signal,samples) {
        const {frame,ready} = reader(member,base,dialog);
        await ready;
        signal.throwIfAborted();
        return new Promise((resolve,reject)=>{
            const channel = new MessageChannel();
            function finish(data) {
                clearTimeout(timer);
                signal.removeEventListener("abort",abort);
                channel.port1.close();
                if (data?.records) resolve(data);
                else reject(Error("出处读取失败"));
            }
            const abort = () => finish();
            const timer = setTimeout(abort,45000);
            signal.addEventListener("abort",abort,{once:true});
            channel.port1.onmessage = event => {
                if (event.data.fatal) {
                    pools.get(dialog)?.delete(member.id);
                    frame.remove();
                }
                finish(event.data);
            };
            frame.contentWindow.postMessage({type:"daily-game-sources",word:member.word,order:member.order,offset,limit,samples},
                location.protocol === "file:" ? "*" : location.origin,[channel.port2]);
        });
    }

    function gtaReader(member,load,counts) {
        let groups;
        return async (offset,limit) => {
            if (!groups) {
                if (typeof gameExamples === "undefined") await load("games/gta-vi/lexicon/game-examples.js");
                groups = await gameExamples.occurrences([member.recordKey,null,counts]);
            }
            const batch = [];
            const total = groups.reduce((n,group)=>n+group.length,0);
            let start = 0;
            for (const [channel,group] of groups.entries()) {
                for (let i=Math.max(0,offset-start); i<group.length && batch.length<limit; i++) {
                    batch.push(gameExamples.evidence(group[i],channel).then(({en,zh,supplement})=>({
                        en,zh,label:"游戏简中",place:["对白","界面","游戏内社交","说话人名称"][channel],
                        note:supplement && ["本站中文说明",supplement]
                    })));
                }
                start += group.length;
            }
            return {records:await Promise.all(batch),total};
        };
    }

    // Seek into the interleaved records without allocating a list for a common word's entire corpus.
    function pageRows(feeds,start,size) {
        const max = Math.max(...feeds.map(feed=>feed.total));
        const before = round=>feeds.reduce((n,feed)=>n+Math.min(round,feed.total),0);
        let low = 0, high = max;
        while (low < high) {
            const mid = Math.ceil((low+high)/2);
            if (before(mid) <= start) low = mid;
            else high = mid-1;
        }
        let skip = start-before(low);
        const rows = [];
        for (let offset=low; offset<max && rows.length<size; offset++) {
            for (const feed of feeds) {
                if (offset>=feed.total) continue;
                if (skip) { skip--; continue; }
                rows.push({feed,offset});
                if (rows.length===size) break;
            }
        }
        return rows;
    }

    function pages(root,members,evidence,examples,metadata,load,base,signal,renderRecord,renderScene) {
        const dialog = root.closest("dialog, .lookup-page") || document, feeds = [];
        for (const member of members) {
            const [,total] = metadata[member.id];
            if (!total) {
                const local = examples.filter(([ids,sample])=>ids.includes(member.id) && sample[0]==="游戏画面原文");
                if (local.length) feeds.push({member,total:local.length,local});
                continue;
            }
            const refs = evidence[member.id];
            const samples = member.id === "gta" ? [] : refs.map(([id,place,origin,i])=>{
                const [,en,zh] = examples[i][1];
                return [id,en,origin === null ? "" : zh,place,origin];
            });
            feeds.push({member,total,read:member.id==="gta" ? gtaReader(member,load,refs) :
                (offset,limit)=>fieldbook(member,offset,limit,base,dialog,signal,samples)});
        }
        if (!feeds.length) return;
        const total = feeds.reduce((sum,feed)=>sum+feed.total,0), perPage = 20;
        const count = Math.ceil(total/perPage);
        const heading = document.createElement("h3"), list = document.createElement("div");
        const top = document.createElement("nav"), bottom = document.createElement("nav");
        heading.textContent = "游戏出处 · "+total.toLocaleString("zh-CN")+" 条";
        root.append(heading,top,list,bottom);
        const stateKey = dialog===document ? "bookSourcePage" : "lookupSourcePage";
        const identity = members.map(m=>m.id).join("/")+"|"+members[0].word;
        let generation = 0;
        function show(page,scroll) {
            const ticket = ++generation, start = (page-1)*perPage;
            const byFeed = new Map();
            list.replaceChildren();
            for (const {feed,offset} of pageRows(feeds,start,perPage)) {
                const box = document.createElement("section");
                box.className = "game-quotation";
                list.append(box);
                if (feed.local) {
                    renderScene(box,feed.local[offset]);
                    continue;
                }
                box.textContent = gameWordProjects[feed.member.id]+" · 正在读取出处…";
                if (!byFeed.has(feed)) byFeed.set(feed,{offset,boxes:[]});
                byFeed.get(feed).boxes.push(box);
            }
            for (const [feed,{offset,boxes}] of byFeed) {
                async function fill(i) {
                    try {
                        while (i < boxes.length && ticket === generation && !signal.aborted) {
                            const {records,total} = await feed.read(offset+i,boxes.length-i);
                            if (ticket !== generation || signal.aborted) return;
                            if (total!==feed.total || !records.length || records.length>boxes.length-i)
                                throw Error("出处版本不匹配");
                            for (const row of records) renderRecord(boxes[i++],feed.member.id,row);
                        }
                    } catch {
                        if (ticket !== generation || signal.aborted) return;
                        for (const box of boxes.slice(i)) box.textContent=gameWordProjects[feed.member.id]+" · 出处暂时无法读取";
                        const retry = document.createElement("button");
                        retry.textContent = "重试"; retry.onclick = ()=>{ retry.disabled=true; fill(i); };
                        boxes[i].append(" ",retry);
                    }
                }
                fill(0);
            }
            if (count > 1) {
                for (const bar of [top,bottom]) gameLexiconUI.sourcePages(bar,"游戏",page,count,start,Math.min(start+perPage,total),p=>show(p,true));
            }
            if (scroll) {
                history.replaceState({...history.state,[stateKey]:{identity,page}},"");
                heading.scrollIntoView({block:"start"});
            }
        }
        const saved = history.state?.[stateKey];
        const page = saved?.identity===identity && Number.isInteger(saved.page) ? saved.page : 1;
        show(Math.max(1,Math.min(page,count)),false);
    }
    return {pages};
})();
