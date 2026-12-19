// 通过位图选择第 n 个可用槽位。旧记录和首次抽样都必须实际读回词形。
function randomSlots(layout,examples) {
    let total=0;
    const tables=layout.sections.filter(([id])=>examples||id!=="examples").map(([id,count,length,encoded])=>{
        total+=count;
        const bits=encoded&&atob(encoded);
        const offsets=[];
        if (bits) {
            let n=0;
            for (let i=0;i<bits.length;i++) {
                if (i%32===0) offsets.push(n);
                for (let b=bits.charCodeAt(i);b;b&=b-1) n++;
            }
            if (n!==count) throw Error("候选数量与索引不符");
        }
        return {id,count,length,bits,offsets};
    });
    function locate(rank) {
        if (!Number.isSafeInteger(rank)||rank<0) return;
        for (const {id,count,length,bits,offsets} of tables) {
            if (rank>=count) { rank-=count; continue; }
            if (!bits) return [id,rank];
            const start=offsets.findLastIndex(n=>n<=rank);
            rank-=offsets[start];
            for (let i=start*256;i<length;i++)
                if (bits.charCodeAt(i>>>3)&(1<<(i&7)) && rank--===0) return [id,i];
            throw Error("无效候选位置");
        }
    }
    return {total,locate};
}

async function drawGlobal({scriptAt,lookupItem},examples,limit,previous,refresh,current) {
    const layout=await scriptAt("shared/lookup-random.js");
    const {total,locate}=randomSlots(layout,examples);
    const load=path=>scriptAt(path+"?v="+layout.version);
    async function row(position) {
        const [id,i]=locate(position) || [];
        if (!id) return null;
        let data;
        if (id==="games") {
            const block=Math.floor(i/layout.pageSize);
            const rows=await load("shared/game-titles/browse/games/"+block+".js");
            const [word,,,count]=rows[i%layout.pageSize];
            data=[word,count,i,count ? layout.ratings.find(([min])=>count>=min)?.[1] : null];
        } else {
            const rows=await load("shared/lookup-scopes/"+lookupScopeFiles[id]);
            data=rows[i];
        }
        return {...lookupItem(id,data,i),position};
    }
    const choices=[],seen=new Set(),used=new Set();
    if (!refresh && previous.length) {
        if (previous.some(ref=>!locate(ref?.position))) return null;
        const saved=await Promise.all(previous.map(ref=>row(ref.position)));
        for (const [i,item] of saved.entries()) {
            if (item.word!==previous[i].word || item.id!==previous[i].id) return null;
            if (!seen.has(item.key)) { seen.add(item.key); choices.push(item); }
        }
    } else if (refresh) {
        for (const ref of previous) if (typeof ref?.word==="string") used.add(dailyWords.key(ref.word));
    }
    // 稀疏 Fisher–Yates，按缺口并发读页。小词池抽尽后才补回上一轮的候选。
    const moved=new Map(),repeat=[];
    let end=total;
    while (end && choices.length<limit && current()) {
        const requests=[];
        while (end && requests.length<limit-choices.length) {
            const i=Math.floor(Math.random()*end);
            requests.push(row(moved.get(i)??i));
            end--;
            moved.set(i,moved.get(end)??end);
        }
        for (const item of await Promise.all(requests)) {
            if (seen.has(item.key)) continue;
            seen.add(item.key);
            (used.has(item.key)?repeat:choices).push(item);
        }
    }
    return choices.length>=limit ? choices : choices.concat(repeat).slice(0,limit);
}
