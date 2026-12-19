"use strict";

const mergedGameSources = (() => {
    async function fieldbook(member,signal,samples) {
        const ids=await gameSources.ids(member.word,member.id,sourceIdSizes[member.id]);
        signal.throwIfAborted();
        return gameSources.orderedIds(ids,samples).ids;
    }

    // 每条原文到达时按已排好的位置填入。慢分片和失败重试不阻塞同页其他行。
    function readRows(indices,receive,loadRow) {
        return Promise.all(indices.map(async (index,i)=>{
            let row;
            try { row=await loadRow(index); }
            catch { return null; }
            if (row) receive?.(i,row);
            return row;
        }));
    }

    function gtaFeed(member,load,counts,hot) {
        let pending;
        async function locations() {
            if (typeof gameExamples === "undefined") await load("games/gta-vi/lexicon/game-examples.js");
            return pending ??= gameExamples.occurrences([member.recordKey,null,counts],hot)
                .catch(error=>{ pending=null; throw error; });
        }
        function position(groups,index) {
            for (const [channel,offsets] of groups.entries()) {
                if (index<offsets.length) return [offsets[index],channel];
                index-=offsets.length;
            }
            throw Error("出处数量与索引不符");
        }
        return {
            prepare:locations,
            keys:async ()=>(await locations()).flatMap(offsets=>Array.from(offsets)),
            async read(indices,receive) {
                const groups=await locations();
                return readRows(indices,receive,async index=>{
                    const [offset,channel]=position(groups,index);
                    const {id,en,zh,supplement}=await gameExamples.evidence(offset,channel);
                    return {id,en,zh,label:"游戏简中",place:["对白","界面","游戏内社交","说话人名称"][channel],
                        note:supplement && ["本站中文说明",supplement]};
                });
            }
        };
    }

    function feedFor(member,evidence,examples,metadata,load,base,dialog,signal) {
        const [,total]=metadata[member.id];
        const scenes=examples.filter(([ids,sample])=>ids.includes(member.id) && gameLibrary.inlineSource(sample));
        if (!total || scenes.length===total) {
            return {member,total:scenes.length,localGroups:()=>scenes.map(([,sample])=>
                ({groupId:dailyWords.sentenceText(sample[1]),translated:hasChinese(sample[2])})),
                read:indices=>indices.map(i=>{
                    const [,[label,en,zh,,,note,scene]]=scenes[i];
                    return {en,zh,label:label==="语言表原文" ? scene[1] : label,place:scene[0],note,scene};
                })};
        }
        const refs=evidence[member.id];
        if (member.id==="gta") return {member,total,...gtaFeed(member,load,refs,metadata.gta[2])};
        const localTranslations=new Map(), previews=[], excerpts=[];
        const samples=refs.map(([id,place,,i])=>{
            const [label,en,zh,,,note]=examples[i][1];
            const linked=Array.isArray(en);
            const clipped=linked ? !!en[3] : en.startsWith("…") || en.endsWith("…");
            const translated=linked ? en[2] : hasTranslation(label,zh) || (!!note && hasTranslation(...note));
            localTranslations.set(id,{clipped,translated});
            const row=linked ? {id,place,item:examples[i]} : {id,en,zh,place,label,note,excerpt:clipped};
            (clipped ? excerpts : previews).push(row);
            return [id,row.en,row.zh,place,null,clipped];
        });
        // 样句已带定位。只有翻到其余记录时才需要该作的完整编号表。
        const saved=previews.concat(excerpts);
        let first;
        let pending;
        async function keys() {
            if (total===saved.length) return saved.map(row=>row.id);
            return pending ??= fieldbook(member,signal,samples).catch(e=>{pending=null; throw e;});
        }
        async function original(offset) {
            let sample=saved[offset];
            if (previews[offset] && !sample.item) return sample;
            const key=sample?.id ?? first?.[offset] ?? (await keys())[offset];
            try {
                const raw=sample?.item?.[1], hash=raw?.[1][1];
                const page=await dailyWords.textPack(member.id+"-"+dailyWords.rawBucket(key,dailyWords.recordBuckets),hash);
                const example=raw && dailyWords.unpackSample(member.word,raw,page[key]);
                if (example) {
                    const [label,en,zh,,,note]=example;
                    sample={id:key,en,zh,place:sample.place,label,note};
                    if (previews[offset]) return sample;
                }
                const [en,zh,label,place,note]=page[key];
                if (!zh && !note && sample?.zh) return {id:key,en,place,zh:sample.zh,label:sample.label+"（节选）"};
                return {id:key,en,zh,label,place,note,example};
            } catch { return sample?.en ? sample : null; }
        }
        return {member,total,samples,keys,bind:part=>{first=part?.[4];},preview:offset=>saved[offset]?.en && saved[offset],
            translated(key,status) {
                const sample=localTranslations.get(key);
                if (sample && !sample.clipped) return sample.translated;
                return status ?? sample?.translated ?? false;
            },
            read:(indices,receive)=>readRows(indices,receive,original)};
    }

    const hasChinese=text=>/[\u3400-\u9fff]/u.test(text || "");
    const hasTranslation=(label,text)=>/译|简中/.test(label) && hasChinese(text);

    async function localInkFeed(member,metadata) {
        const [,total,[,start]]=metadata[member.id];
        const refs=(await dailyWords.textPack("ink-"+Math.floor(start/4096)))[start];
        if (refs?.length!==total) throw Error("原文数量不符");
        const locator=ref=>Array.isArray(ref) ? ref[0] : ref;
        return {
            member,total,
            localGroups:()=>refs.map(ref=>({
                groupId:Array.isArray(ref) ? ref[1] : ref>>>1,translated:!!(locator(ref)&1)
            })),
            read:(indices,receive)=>readRows(indices,receive,async i=>{
                const offset=locator(refs[i])>>>1;
                const page=await dailyWords.textPack(member.id+"-"+(offset>>>8));
                const [en,zh,,place,note]=page[offset&255];
                if (!hasChinese(zh) && note) return {en,zh:note[1],label:"本站译文",place};
                return {en,zh:hasChinese(zh) ? zh : "",label:"汉化补丁简中",place,note};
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
    async function groupedRecords(feeds,load,usage,plan,paged=false) {
        const total=feeds.reduce((n,feed)=>n+feed.total,0);
        const overlaps=usage && await load("shared/game-source-groups/usage.js");
        const matches=overlaps && Object.hasOwn(overlaps,usage.english) ? overlaps[usage.english] : [];
        const matchingSources=[];
        if (total>1 && plan && !matches.length) {
            if (paged && typeof sourceGroups==="function") {
                const groups=sourceGroups(feeds,plan);
                if (groups) return groups;
            }
            return plannedGroups(feeds,plan);
        }
        const sources=await Promise.all(feeds.map(async feed=>{
            if (feed.localGroups) return feed.localGroups();
            const wanted=new Set(matches.filter(([id])=>id===feed.member.id).map(([,key])=>key));
            if (total<=1 && !wanted.size) return [];
            // 例句恰好出现在原文中时只回查可能命中的作品，译文优先级仍按当前例句判断。
            const keys=plan && !wanted.size ? null : await feed.keys();
            if (keys && keys.length!==feed.total) throw Error("出处数量与索引不符");
            if (wanted.size && keys.some(key=>wanted.has(key))) usage.matched?.();
            if (total<=1) return [];
            if (plan) {
                const sources=new Array(feed.total);
                for (const translated of [true,false]) eachPlanned(feed,plan,translated,(offset,groupId)=>{
                    const source={groupId,translated};
                    sources[offset]=source;
                    if (keys && wanted.has(keys[offset])) matchingSources.push(source);
                });
                return sources;
            }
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
        const feeds=members.map(member=>feedFor(member,evidence,examples,metadata,load,base,dialog,signal))
            .filter(feed=>feed.total);
        const heading=document.createElement("h3");
        heading.textContent="游戏出处";
        const list=document.createElement("div"), top=document.createElement("nav"), bottom=document.createElement("nav");
        list.setAttribute("aria-busy","true");
        list.setAttribute("aria-label","游戏出处");
        root.replaceChildren(heading,top,list,bottom);
        let groups;
        try {
            const word=dailyWords.spelling(members[0]?.term || members[0]?.word || "");
            const remote=feeds.some(feed=>!feed.localGroups);
            const needsPlan=remote && word && (feeds.reduce((n,feed)=>n+feed.total,0)>1 || !Array.isArray(local) || local.length);
            const planData=needsPlan ? load("shared/source-pages/"+dailyWords.sourcePageBucket(word,metadata)+".js") : null;
            if (usage && remote) load("shared/game-source-groups/usage.js").catch(()=>{});
            // GTA 优先取位置分片。正文只读取当前页用到的分片。
            if (feeds[0]?.prepare) feeds[0].prepare().catch(()=>{});
            const [data,available]=await Promise.all([planData,local]);
            if (signal.aborted || !list.isConnected) return;
            feeds.push(...available);
            if (!feeds.length) {
                root.remove();
                return;
            }
            for (const feed of feeds) feed.bind?.(data?.[word]?.[feed.member.id]);
            groups=await groupedRecords(feeds,load,usage,data?.[word],true);
        }
        catch {
            if (!signal.aborted && list.isConnected) {
                const retry=document.createElement("button");
                retry.textContent="重新读取出处";
                retry.onclick=()=>pages(root,members,evidence,examples,metadata,load,base,signal,renderGroup,usage,local);
                list.removeAttribute("aria-busy");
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
            list.setAttribute("aria-busy","true");
            list.replaceChildren();
            const pending=[];
            for (const records of groups.slice(start,end)) {
                const box=document.createElement("section");
                box.className="game-quotation";
                list.append(box);
                const view={box,records,rows:new Map(),limit:records.length>size ? 1 : records.length};
                pending.push(view);
                box.setAttribute("aria-busy","true");
                if (records.some(ref=>ref.feed.preview)) paint(view,true);
            }
            // Only read visible sentences. Large groups expose additional source records in bounded batches.
            function paint(view,loading) {
                const {box,rows,records,limit}=view;
                const loaded=records.slice(0,limit).flatMap(({feed,offset},i)=>{
                    const row=rows.get(i) || (loading && feed.preview?.(offset));
                    return row ? [{id:feed.member.id,row}] : [];
                });
                renderGroup(box,loaded);
                if (loading) return;
                box.removeAttribute("aria-busy");
                function action(label,nextLimit) {
                    const button = document.createElement("button");
                    button.textContent = label;
                    button.onclick = ()=>{
                        for (const control of box.querySelectorAll(":scope > button")) control.disabled = true;
                        view.limit = nextLimit;
                        box.setAttribute("aria-busy","true");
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
                        function receive(index,row) {
                            if (ticket!==generation || signal.aborted) return;
                            const {view,i}=batch[index];
                            view.rows.set(i,row);
                            remaining.set(view,remaining.get(view)-1);
                            paint(view,remaining.get(view));
                        }
                        try { rows=await feed.read(batch.map(item=>item.offset),receive); }
                        catch { rows=[]; }
                        if (ticket!==generation || signal.aborted) return;
                        const changed=new Set();
                        batch.forEach(({view,i},j)=>{
                            if (view.rows.has(i)) return;
                            if (rows[j]) view.rows.set(i,rows[j]);
                            remaining.set(view,remaining.get(view)-1);
                            changed.add(view);
                        });
                        for (const view of changed) paint(view,remaining.get(view));
                    }
                }));
            }
            const reading=fill(pending).finally(()=>{
                if (ticket===generation && !signal.aborted) list.removeAttribute("aria-busy");
            });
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
    function eachPlanned(feed,plan,translated,visit) {
        const part=plan[feed.member.id];
        if (!part || part[0]!==feed.total) throw Error("分页索引与出处不一致");
        const ranges=part[translated?1:2], keys=part[3];
        for (let n=0;n<ranges.length;n+=2) {
            const start=ranges[n],end=ranges[n+1];
            for (let j=start;j<end;j++) visit(j,keys?.[j]??undefined);
        }
    }

    // 每个作品的两段区间已按译文状态排好。只在这里合入其他作品的站内原文。
    function plannedGroups(feeds,plan) {
        const groups=[],merged=new Map();
        function append(feed,offset,key) {
            let group=key===undefined ? null : merged.get(key);
            if (!group) {
                group=[];
                groups.push(group);
                if (key!==undefined) merged.set(key,group);
            }
            group.push({feed,offset});
        }
        const local=feeds.map(feed=>feed.localGroups?.());
        for (const tier of [0,1]) {
            feeds.forEach((feed,i)=>{
                if (local[i]) {
                    local[i].forEach(({groupId,translated},offset)=>{
                        if (translated===(tier===0)) append(feed,offset,groupId);
                    });
                    return;
                }
                eachPlanned(feed,plan,tier===0,(offset,key)=>append(feed,offset,key));
            });
        }
        return groups;
    }
    return {pages,groupedRecords,localInkFeed,feedFor,shard,plannedGroups};
})();

const sourceIdSizes={"cyberpunk-2077":4096,"disco-elysium":4096,"the-sims":8192};
"use strict";

const gameSources = (() => {
    const loads = new Map();
    function once(key, read) {
        if (!loads.has(key)) loads.set(key, read().catch(error => { loads.delete(key); throw error; }));
        return loads.get(key);
    }
    async function script(path, readRecords = false) {
        const records = await dailyWords.loadShard(new URL(path,document.baseURI));
        if (readRecords && records == null) throw Error("出处分片格式无效");
        return records;
    }
    async function ids(word,project=gameBook.id,size=gameBook.sourceIdPageSize) {
        const shard=dailyWords.rawBucket(word,256);
        const here=new URL("games/"+project+"/",dailyWords.root);
        const records=await script(new URL("evidence/"+shard+".js",here),true);
        let position = 0;
        const positions = (typeof evidencePositions==="function" && evidencePositions(records[word]))
            || records[word].map(delta => position += delta);
        const pages = [...new Set(positions.map(i=>Math.floor(i/size)))];
        const decoded = new Map(await Promise.all(pages.map(async page=>[page,await once(project+":source-id-page:"+page,async()=>{
            const pack = await script(new URL("source-packs/ids-"+page+".js",here),true);
            if (Array.isArray(pack)) return pack;
            const bytes = Uint8Array.from(atob(pack),ch=>ch.charCodeAt(0));
            return new DataView(bytes.buffer);
        })])));
        return positions.map(i=>{
            const page = decoded.get(Math.floor(i/size));
            const offset = i%size;
            if (Array.isArray(page)) return page[offset];
            const id = page.getUint32(offset*4);
            return "0x"+id.toString(16).toUpperCase().padStart(8,"0");
        });
    }
    // 构建与浏览器共用定位顺序，完整例句排在节选和其余原文前面。
    function orderedIds(ids,samples) {
        const saved = new Map(samples.map(sample=>[sample[0],sample]));
        const present=new Set(ids);
        if ([...saved.keys()].some(key=>!present.has(key))) throw Error("出处版本不匹配");
        const complete=samples.filter(row=>!row[5]).map(row=>row[0]);
        return {saved,complete:complete.length,ids:[...complete,...samples.filter(row=>row[5]).map(row=>row[0]),
            ...ids.filter(id=>!saved.has(id))]};
    }
    function translationLabel([id,,,,origin]) {
        if (id.startsWith("planner:")) return "官方配点器简中";
        if (origin === true) return "游戏简中";
        return origin === "machine" ? "本站机译" : origin === "excerpt" ? "本站节译" : "本站译文";
    }
    function translation(record,note) {
        const zh = record[2];
        const quoted = zh && /[\p{L}\p{N}]/u.test(zh) && (record[4] === true || !note);
        return {zh:quoted ? zh : "",label:translationLabel(record),note:note || null};
    }
    function translationNote(notes, record) {
        return notes[JSON.stringify([String(record[0]), record[1]])] ?? notes[record[0]];
    }
    return {ids, orderedIds, once, script, translation, translationNote, translationLabel};
})();

Object.assign(dailyWords.shardRoutes,{"games/cyberpunk-2077/source-packs/ids-":"xe8JVsakL3DDQnxlDFXmJBTolpqnbLtkITMK0aSKFWJ8HKTmiZUXgF/rantEz/Efb4IN17RsuQyC7snep8GOO2Dlf/1yOJIK9DZYeI6551P4kkRxZSSwzHOiEnsvLH2nYQ9fjtNKadWecMaE0rLPbZ7ncg/MI6N1G/o4N0IKpK2xcyKajSC+S8otWSZuC0eezGyx6PNSI17mqeCMGqptNoaJ1j0WpzPK8iRh/2lGbJq4SJyA2nPIeWM999qImX7fZ5WoSAcreECHRm7+vwTtgRNYirtj2NmJnEgJ1VgFPNwQxUnJr0r7hVH2fNeVB0XKBKIU9ACtZg8fcborkahrIvNJHhXMTnL2O1RNwgcLWA2Ed7MFuXANCkl+gu6E8s4X","games/disco-elysium/source-packs/ids-":"a0BQ/uNTmWHMWcfaE+80zf3TMK7WY347qvEsoZ2s6O57fmygmoAaffRpunkAakbHBQRvsEFMGtFnOHB6EIj9QENXmhRkaRxvLoYtfgd0vxBILRw3rzByI2YjypEduvRS/qnaf1IgnKhAk4K3xEsq/x84Ntqw8gAIecUh4x8m0Jv7EFS+z84kclAm5VQfGAxm4pUOjVjExAS47vLcghzYNBZ79KQ0Xd5kVgnyLVZPzHp6hJnxB7WtjuXknj86yh+fCbP/hPNNiSyKwPXA","games/the-sims/source-packs/ids-":"WLaE7JS6qn+WMmShE/tJJqrpeTY2gSy9di7TlQujhOX/5VTaGqPsraFI7wj/tdtLowU/kHUCXUtvtSSo4fJlG28/aA8YXu6W3Bm9aQ6xmVxRlYVk/AduNRSbVpX5kon6GrNYVoAbMvXh5Rk+TvTihBONWht/p5o/FlNrDVOiGFB1juIOInJXmISKNMBzDspdWD3PlL0ghKaco96HJPwFrb+ZqWIFp+qTYVrjnPfed21hnSZAzckNUJQc9o6hqN943wULYnHZ0mqFFYRNfmEivX+r5b2TUq9xktWk9FkQtGHJ0xmj"});
