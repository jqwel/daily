"use strict";

const gameBrowse = (() => {
    function unpack(value) {
        const bytes = atob(value), positions = [];
        let total=0, delta=0, place=1;
        for (let i=0;i<bytes.length;i++) {
            const byte=bytes.charCodeAt(i);
            delta+=(byte%128)*place;
            if (byte>=128) place*=128;
            else { total+=delta; positions.push(total); delta=0; place=1; }
        }
        return positions;
    }
    function intersect(left,right,offset=0) {
        const matches=[];
        let i=0,j=0;
        while (i<left.length && j<right.length) {
            const difference=left[i]+offset-right[j];
            if (difference<0) i++;
            else if (difference>0) j++;
            else { matches.push(left[i]); i++; j++; }
        }
        return matches;
    }
    // Limit parallel shard requests and stop scheduling more when a newer interaction wins.
    async function readGroups(groups,read,current) {
        let next=0,failed=false;
        async function worker() {
            try {
                while (!failed && current() && next<groups.length) await read(groups[next++]);
            } catch (error) { failed=true; throw error; }
        }
        await Promise.all(Array.from({length:Math.min(6,groups.length)},worker));
    }

    function open(scope,front,load) {
        const decoded = new Map();
        let lastKey,lastRanks;
        function posting(gram) {
            if (!decoded.has(gram)) {
                const data=load("shared/game-titles/text/"+dailyWords.gameBucket(gram)+".js")
                    .then(bucket=>Object.hasOwn(bucket,gram) ? unpack(bucket[gram]) : [])
                    .catch(error=>{decoded.delete(gram);throw error;});
                decoded.set(gram,data);
            }
            return decoded.get(gram);
        }
        async function textRanks(query,current) {
            let ranks;
            if (query.length===1) ranks=await posting(query);
            else {
                const grams=[];
                for (let i=0;i+1<query.length;i+=2) grams.push([query.slice(i,i+2),i]);
                if (query.length%2) grams.push([query.slice(-2),query.length-2]);
                // Align pairs at the same substring start. Stop a long query as soon as it cannot match.
                let starts=null;
                for (let i=0;i<grams.length;i+=6) {
                    if (!current()) return [];
                    const batch=await Promise.all(grams.slice(i,i+6).map(async ([gram,at])=>[await posting(gram),at]));
                    for (const [list,at] of batch.sort((a,b)=>a[0].length-b[0].length)) {
                        starts=starts===null ? list.map(n=>n-at) : intersect(starts,list,at);
                        if (!starts.length) return [];
                    }
                }
                ranks=[];
                for (const n of starts) {
                    const rank=Math.floor(n/front.stride);
                    if (ranks.at(-1)!==rank) ranks.push(rank);
                }
            }
            if (scope==="games" || !ranks.length || !current()) return ranks;
            const order=await load(front.dir+"ranks.js");
            const wanted=new Set(ranks),local=[];
            order.forEach((global,i)=>{if (wanted.has(global)) local.push(i);});
            return local;
        }
        async function matches(state,current) {
            const query=dailyWords.key(state.query);
            const key=JSON.stringify([query,state.scene,state.channel,state.type]);
            if (key===lastKey) return lastRanks;
            const filters=["scene","channel","type"].filter(axis=>state[axis]);
            const lists=await Promise.all(filters.map(async axis=>{
                const data=await load(front.dir+axis+".js");
                return Object.hasOwn(data,state[axis]) ? unpack(data[state[axis]]) : [];
            }));
            let ranks=null;
            for (const list of lists.sort((a,b)=>a.length-b.length))
                ranks=ranks===null ? list : intersect(ranks,list);
            if (query && current() && (!ranks || ranks.length)) {
                const hits=await textRanks(query,current);
                ranks=ranks===null ? hits : intersect(ranks,hits);
            }
            if (current()) {lastKey=key; lastRanks=ranks;}
            return ranks;
        }
        async function page(state,current=()=>true) {
            const ranks=await matches(state,current);
            if (!current()) return;
            const length=ranks===null ? front.total : ranks.length;
            const page=Math.min(state.page,Math.max(0,Math.ceil(length/state.pageSize)-1));
            const start=page*state.pageSize,end=Math.min(length,start+state.pageSize);
            const rows=new Array(end-start),groups=new Map();
            for (let i=start;i<end;i++) {
                const rank=ranks===null ? i : ranks[i],block=Math.floor(rank/front.pageSize);
                if (!block) rows[i-start]=front.rows[rank];
                else {
                    if (!groups.has(block)) groups.set(block,[]);
                    groups.get(block).push([i-start,rank%front.pageSize]);
                }
            }
            await readGroups([...groups],async ([block,slots])=>{
                const data=await load(front.dir+block+".js");
                for (const [slot,index] of slots) rows[slot]=data[index];
            },current);
            if (current()) return {rows,length,page,start,end};
        }
        return {page};
    }
    return {open};
})();
