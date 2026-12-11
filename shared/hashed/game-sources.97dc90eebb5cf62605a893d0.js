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
            if (dailyWords.revision) url.searchParams.set("v",dailyWords.revision);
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

    async function fieldbook(member,offsets,base,dialog,signal,samples) {
        const {frame,ready} = reader(member,base,dialog);
        await ready;
        signal.throwIfAborted();
        return new Promise((resolve,reject)=>{
            const channel = new MessageChannel();
            function finish(data) {
                clearTimeout(timer);
                signal.removeEventListener("abort",abort);
                channel.port1.close();
                if (data?.records || data?.keys) resolve(data);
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
            frame.contentWindow.postMessage({type:"daily-game-sources",word:member.word,offsets,samples},
                location.protocol === "file:" ? "*" : location.origin,[channel.port2]);
        });
    }

    function gtaFeed(member,load,counts) {
        let pending;
        async function locations() {
            if (typeof gameExamples === "undefined") await load("games/gta-vi/lexicon/game-examples.js");
            return pending ??= gameExamples.occurrences([member.recordKey,null,counts])
                .then(groups=>groups.flatMap((group,channel)=>Array.from(group,offset=>[offset,channel])))
                .catch(error=>{ pending=null; throw error; });
        }
        return {
            keys:async ()=>(await locations()).map(([offset])=>offset),
            async read(indices) {
                const pairs=await locations();
                return Promise.all(indices.map(async index=>{
                    const [offset,channel]=pairs[index];
                    try {
                        const {id,en,zh,supplement}=await gameExamples.evidence(offset,channel);
                        return {id,en,zh,label:"游戏简中",place:["对白","界面","游戏内社交","说话人名称"][channel],
                            note:supplement && ["本站中文说明",supplement]};
                    } catch { return null; }
                }));
            }
        };
    }

    function feedFor(member,evidence,examples,metadata,load,base,dialog,signal) {
        const [,total]=metadata[member.id];
        if (!total) {
            const scenes=examples.filter(([ids,sample])=>ids.includes(member.id) && sample[0]==="游戏画面原文");
            return {member,total:scenes.length,keys:()=>scenes.map(([,sample])=>sample[1]),
                translated:(_key,_status,i)=>hasChinese(scenes[i][1][2]),
                read:indices=>indices.map(i=>{
                    const [,[label,en,zh,,,note,scene]]=scenes[i];
                    return {en,zh,label,place:scene[0],note,scene};
                })};
        }
        const refs=evidence[member.id];
        if (member.id==="gta") return {member,total,...gtaFeed(member,load,refs)};
        const localTranslations=new Map();
        const samples=refs.map(([id,place,origin,i])=>{
            const [label,en,zh,,,note]=examples[i][1];
            const clipped=en.startsWith("…") || en.endsWith("…");
            const translated=hasTranslation(label,zh) || (!!note && hasTranslation(...note));
            localTranslations.set(id,{clipped,translated});
            return [id,en,origin===null ? "" : zh,place,origin,clipped];
        });
        const request=indices=>fieldbook(member,indices,base,dialog,signal,samples);
        return {member,total,keys:async ()=>total===1 && samples.length===1 ? [samples[0][0]] : (await request(null)).keys,
            translated(key,status) {
                const sample=localTranslations.get(key);
                if (sample && !sample.clipped) return sample.translated;
                return status ?? sample?.translated ?? false;
            },
            read:async indices=>{
                const response=await request(indices);
                if (response.total!==total) throw Error("出处版本不匹配");
                return response.records;
            }};
    }

    const hasChinese=text=>/[\u3400-\u9fff]/u.test(text || "");
    const hasTranslation=(label,text)=>/译|简中/.test(label) && hasChinese(text);

    async function localInkFeed(member,metadata,load) {
        const [,total,[,start]]=metadata[member.id];
        const folder="games/date-everything/local-source/";
        const index=await load(folder+"index.js");
        const locator=index[dailyWords.spelling(member.word)];
        if (!locator || locator[0]!==start || locator[1]!==total) return null;
        const identity=locator[2] || String(start);
        if (!/^(?:[0-9a-f]{24}|\d+)$/.test(identity)) return null;
        const records=await load(folder+identity+".js");
        const inline=Array.isArray(records);
        const groups=inline ? records.map(([groupId,,zh,,siteTranslation])=>[
            groupId,hasChinese(zh) || hasChinese(siteTranslation)
        ]) : records.groups;
        if (groups.length!==total) return null;
        const read=inline ? indices=>indices.map(index=>records[index]) : async indices=>{
            const {size,shards}=records;
            const pages=new Map();
            return Promise.all(indices.map(async index=>{
                const page=Math.floor(index/size);
                if (!pages.has(page)) pages.set(page,load(folder+shards[page]+".js"));
                const rows=await pages.get(page);
                return rows[index%size];
            }));
        };
        return {
            member,total,
            localGroups:()=>groups.map(([groupId,translated])=>({groupId,translated})),
            read:async indices=>(await read(indices)).map(([,en,zh,place,siteTranslation])=>{
                if (!hasChinese(zh) && siteTranslation) return {en,zh:siteTranslation,label:"本站译文",place};
                return {en,zh:hasChinese(zh) ? zh : "",label:"汉化补丁简中",place,
                    note:siteTranslation && ["本站校译",siteTranslation]};
            })
        };
    }

    function shard(id,key) {
        if (id==="gta") return Math.floor(key/1048576);
        if (id==="missions") return 0;
        let sum=0;
        for (const letter of key) sum+=letter.codePointAt(0);
        return sum%16;
    }
    async function groupIds(feed,keys,load) {
        const buckets=new Map();
        for (const key of keys) {
            const bucket=shard(feed.member.id,key);
            if (!buckets.has(bucket)) buckets.set(bucket,load("shared/game-source-groups/"+feed.member.id+"-"+bucket+".js"));
        }
        const parts=new Map(await Promise.all([...buckets].map(async ([i,p])=>[i,await p])));
        return keys.map(key=>{
            const rows=parts.get(shard(feed.member.id,key));
            if (Object.hasOwn(rows,key)) return rows[key];
            // Two scene cards may cite the same on-screen text without a corpus record.
            if (feed.member.id==="missions") return dailyWords.sentenceText(key);
        });
    }

    // Visit translated sources in title order first. A shared sentence keeps its best source's position.
    async function groupedRecords(feeds,load,usage) {
        const total=feeds.reduce((n,feed)=>n+feed.total,0);
        const overlaps=usage && await load("shared/game-source-groups/usage.js");
        const matches=overlaps && Object.hasOwn(overlaps,usage.english) ? overlaps[usage.english] : [];
        const matchingSources=[];
        const sources=await Promise.all(feeds.map(async feed=>{
            if (feed.localGroups) return feed.localGroups();
            const wanted=new Set(matches.filter(([id])=>id===feed.member.id).map(([,key])=>key));
            if (total<=1 && !wanted.size) return [];
            const keys=await feed.keys();
            if (keys.length!==feed.total) throw Error("出处数量与索引不符");
            if (wanted.size && keys.some(key=>wanted.has(key))) usage.matched?.();
            if (total<=1) return [];
            const [ids,index]=await Promise.all([groupIds(feed,keys,load),feed.member.id==="missions" ? null :
                load("shared/game-source-groups/"+feed.member.id+"-translations.js")]);
            return keys.map((key,i)=>{
                const status=index && (Object.hasOwn(index.overrides,key) ? index.overrides[key] : index.default);
                const translated=feed.translated ? feed.translated(key,status,i) : !!status;
                const source={groupId:ids[i],translated};
                if (wanted.has(key)) matchingSources.push(source);
                return source;
            });
        }));
        if (total===1) return [[{feed:feeds.find(feed=>feed.total),offset:0}]];
        // A matching usage example supplies its translation on the source card itself.
        if (hasChinese(usage?.translation) && !matchingSources.some(source=>source.translated)) {
            for (const source of matchingSources) source.translated=true;
        }
        const byId=new Map(), groups=[];
        for (const translated of [true,false]) {
            feeds.forEach((feed,index)=>{
                sources[index].forEach((source,offset)=>{
                    if (source.translated!==translated) return;
                    let group=byId.get(source.groupId);
                    if (!group) {
                        group=[];
                        groups.push(group);
                        if (source.groupId!==undefined) byId.set(source.groupId,group);
                    }
                    group.push({feed,offset});
                });
            });
        }
        return groups;
    }

    async function pages(root,members,evidence,examples,metadata,load,base,signal,renderGroup,usage,local=[]) {
        const dialog=root.closest("dialog, .lookup-page") || document;
        const feeds=[...members.map(member=>feedFor(member,evidence,examples,metadata,load,base,dialog,signal)),...local]
            .filter(feed=>feed.total);
        if (!feeds.length) return;
        const heading=document.createElement("h3");
        heading.textContent="游戏出处";
        const list=document.createElement("div"), top=document.createElement("nav"), bottom=document.createElement("nav");
        root.replaceChildren(heading,top,list,bottom);
        list.textContent="正在读取出处…";
        let groups;
        try { groups=await groupedRecords(feeds,load,usage); }
        catch {
            if (!signal.aborted && list.isConnected) {
                const retry=document.createElement("button");
                retry.textContent="重新读取出处";
                retry.onclick=()=>pages(root,members,evidence,examples,metadata,load,base,signal,renderGroup,usage,local);
                list.replaceChildren(retry);
            }
            return;
        }
        if (signal.aborted || !list.isConnected) return;
        const size=20, count=Math.ceil(groups.length/size);
        const stateKey=dialog===document ? "bookSourcePage" : "lookupSourcePage";
        const identity=feeds.map(({member})=>member.id).join("/")+"|"+feeds[0].member.word;
        let generation=0;
        function show(page,scroll) {
            const ticket=++generation, start=(page-1)*size, end=Math.min(start+size,groups.length);
            list.replaceChildren();
            const pending=[];
            for (const records of groups.slice(start,end)) {
                const box=document.createElement("section");
                box.className="game-quotation";
                list.append(box);
                const view={box,records,rows:new Map(),limit:records.length>size ? 1 : records.length};
                pending.push(view);
                box.textContent="正在读取出处…";
            }
            // Only read visible sentences. Large groups expose additional source records in bounded batches.
            function paint(view,loading) {
                const {box,rows,records,limit}=view;
                const loaded=records.slice(0,limit).flatMap((ref,i)=>rows.get(i) ? [{id:ref.feed.member.id,row:rows.get(i)}] : []);
                renderGroup(box,loaded);
                if (loading) {
                    box.append("正在读取出处…");
                    return;
                }
                function action(label,nextLimit) {
                    const button = document.createElement("button");
                    button.textContent = label;
                    button.onclick = ()=>{
                        for (const control of box.querySelectorAll(":scope > button")) control.disabled = true;
                        view.limit = nextLimit;
                        fill([view]);
                    };
                    box.append(button);
                }
                if (loaded.length<limit) action("重新读取出处",limit);
                if (limit<records.length) action("查看其余出处",Math.min(limit+size,records.length));
            }
            async function fill(views) {
                const requests=new Map(), remaining=new Map();
                for (const view of views) view.records.slice(0,view.limit).forEach(({feed,offset},i)=>{
                    if (view.rows.has(i)) return;
                    if (!requests.has(feed)) requests.set(feed,[]);
                    requests.get(feed).push({offset,view,i});
                    remaining.set(view,(remaining.get(view) || 0)+1);
                });
                await Promise.all([...requests].map(async ([feed,items])=>{
                    for (let start=0; start<items.length; start+=size) {
                        if (ticket!==generation || signal.aborted) return;
                        const batch=items.slice(start,start+size);
                        let rows;
                        try { rows=await feed.read(batch.map(item=>item.offset)); }
                        catch { rows=[]; }
                        if (ticket!==generation || signal.aborted) return;
                        const changed=new Set();
                        batch.forEach(({view,i},j)=>{
                            if (rows[j]) view.rows.set(i,rows[j]);
                            remaining.set(view,remaining.get(view)-1);
                            changed.add(view);
                        });
                        for (const view of changed) paint(view,remaining.get(view));
                    }
                }));
            }
            const reading=fill(pending);
            if (count>1) for (const bar of [top,bottom]) {
                bar.className="source-pages";
                bar.replaceChildren();
                gameLexiconUI.appendPageControls(bar,"游戏出处",page,count,p=>show(p,true));
            }
            if (scroll) {
                history.replaceState({...history.state,[stateKey]:{identity,page}},"");
                heading.scrollIntoView({block:"start"});
            }
            return reading;
        }
        const saved=history.state?.[stateKey];
        return show(saved?.identity===identity && Number.isInteger(saved.page) ? Math.max(1,Math.min(saved.page,count)) : 1,false);
    }
    return {pages,groupedRecords,localInkFeed};
})();
