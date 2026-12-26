// Wasm 和旧浏览器共用位图布局，构造后复用内存。禁用动态编译时走相同的 JS 匹配。
function matchTable(blocks,allowWasm=true) {
    if (allowWasm && typeof lookupBinary==="string" && typeof WebAssembly==="object" && blocks<=125000) {
        try {
            const {memory,select_rows}=lookupInstance();
            const start=memory.grow(Math.ceil(blocks*58*4/65536))*65536;
            const bits=Array.from({length:26},(_,i)=>new Uint32Array(memory.buffer,start+i*blocks*4,blocks));
            const output=new Uint32Array(memory.buffer,start+26*blocks*4,32*blocks);
            return {bits,select(rows,letters,fuzzy) {
                const mask=letters.reduce((value,i)=>value|(1<<i),0);
                const size=select_rows(start,blocks,mask,Number(fuzzy));
                if (size<0 || size>rows.length) throw Error("无效的候选数量");
                const result=new Array(size);
                for (let i=0;i<size;i++) result[i]=rows[output[i]];
                return result;
            }};
        } catch { /* 兼容阻止 Wasm 编译的宿主。 */ }
    }
    return {bits:Array.from({length:26},()=>new Uint32Array(blocks))};
}

let lookupModule, sourceWorkspace;
function lookupInstance() {
    lookupModule ??= new WebAssembly.Module(Uint8Array.from(atob(lookupBinary),c=>c.charCodeAt(0)));
    return new WebAssembly.Instance(lookupModule).exports;
}

// 出处计算同步复用工作区，返回的页表和偏移数组独立持有，后续查词扩容不影响旧页面。
function sourceMemory(words) {
    if (typeof WebAssembly!=="object" || typeof lookupBinary!=="string") return null;
    try {
        if (!sourceWorkspace) {
            const api=lookupInstance();
            sourceWorkspace={api,start:api.memory.buffer.byteLength};
        }
        const {start,api}=sourceWorkspace, missing=start+words*4-api.memory.buffer.byteLength;
        if (missing>0) api.memory.grow(Math.ceil(missing/65536));
        return {api,start,buffer:api.memory.buffer};
    } catch { return null; }
}
let routeEncoder, routeDecoder;
function lookupBucket(word,count) {
    const work=sourceMemory(Math.ceil(word.length/2));
    if (!work?.api.word_bucket) return -1;
    const {api,start,buffer}=work;
    const units=new Uint16Array(buffer,start,word.length);
    for (let i=0;i<word.length;i++) units[i]=word.charCodeAt(i);
    return api.word_bucket(start,word.length,count);
}
function routeHash(table,slot) {
    const work=sourceMemory(6);
    if (!work?.api.route_hash) return null;
    const {api,start,buffer}=work;
    const bytes=new Uint8Array(buffer,start,24);
    routeEncoder ??= new TextEncoder();
    routeDecoder ??= new TextDecoder();
    const {written}=routeEncoder.encodeInto(table.slice(slot*16,slot*16+16),bytes);
    if (written!==16 || !api.route_hash(start)) throw Error("分片寻址表无效");
    return routeDecoder.decode(bytes);
}
function evidencePositions(deltas) {
    const work=sourceMemory(deltas.length);
    if (!work?.api.expand_positions) return null;
    const {api,start,buffer}=work;
    const positions=new Uint32Array(buffer,start,deltas.length);
    positions.set(deltas);
    if (!api.expand_positions(start,deltas.length)) throw Error("出处位置越界");
    return Array.from(positions);
}
function sourceOffsets(bytes,count) {
    if (count>2000000 || !Number.isSafeInteger(count) || count<0 || bytes.length>count*5) return null;
    const prefix=Math.ceil(bytes.length/4);
    const work=sourceMemory(prefix+count);
    if (!work) return null;
    const {api,start,buffer}=work;
    const stream=new Uint8Array(buffer,start,bytes.length);
    for (let i=0;i<bytes.length;i++) stream[i]=bytes.charCodeAt(i);
    if (!api.decode_offsets(start,bytes.length,count)) throw Error("出处数量与索引不符");
    return new Uint32Array(buffer,start+prefix*4,count).slice();
}

function lookupPositions(encoded,signed) {
    if (encoded.length>10_000_000 || typeof Uint8Array.fromBase64!=="function") return null;
    const data=Uint8Array.fromBase64(encoded), prefix=Math.ceil(data.length/4);
    const work=sourceMemory(prefix+data.length);
    if (!work?.api.decode_list) return null;
    const {api,start,buffer}=work;
    new Uint8Array(buffer,start,data.length).set(data);
    const n=api.decode_list(start,data.length,signed);
    if (n<0 || n>data.length) throw Error("词典位置流无效");
    return new Int32Array(buffer,start+prefix*4,n).slice();
}
function lookupIntersection(left,right,offset) {
    const size=left.length+right.length;
    if (size>8_000_000) return null;
    const work=sourceMemory(size);
    if (!work?.api.intersect_lists) return null;
    const {api,start,buffer}=work;
    const area=new Int32Array(buffer,start,size);
    area.set(left); area.set(right,left.length);
    const n=api.intersect_lists(start,left.length,right.length,offset);
    if (n<0 || n>left.length) throw Error("词典匹配位置无效");
    return area.slice(0,n);
}

function sourceGroups(feeds,plan) {
    const n=feeds.reduce((sum,feed)=>sum+feed.total,0);
    if (n>2000000 || !n) return null;
    const ranges=[[],[]], bases=[], keys=new Map();
    let base=0;
    const work=sourceMemory(5*n);
    if (!work) return null;
    const {api,start,buffer}=work;
    const data=new Uint32Array(buffer,start,5*n);
    // 前 2n 个位置可容纳最坏情况下逐条交错的译文区间。
    const ids=data.subarray(2*n,3*n);
    ids.fill(0);
    function assign(offset,key) {
        if (key==null) return;
        if (!keys.has(key)) keys.set(key,keys.size+1);
        ids[base+offset]=keys.get(key);
    }
    for (const feed of feeds) {
        bases.push(base);
        if (feed.localGroups) {
            const rows=feed.localGroups();
            if (rows.length!==feed.total) throw Error("出处数量与索引不符");
            rows.forEach(({translated,groupId},offset)=>{
                const list=ranges[translated?0:1], index=base+offset;
                if (list.at(-1)===index) list[list.length-1]++;
                else list.push(index,index+1);
                assign(offset,groupId);
            });
        } else {
            const part=plan[feed.member.id];
            if (!part || part[0]!==feed.total) throw Error("分页索引与出处不一致");
            for (const tier of [0,1]) {
                const spans=part[1+tier];
                if (spans.length%2) throw Error("出处区间不完整");
                for (const edge of spans) {
                    if (!Number.isInteger(edge) || edge<0 || edge>feed.total) throw Error("出处区间越界");
                    ranges[tier].push(base+edge);
                }
            }
            if (Array.isArray(part[3])) {
                if (part[3].length>feed.total) throw Error("出处编号越界");
                part[3].forEach((key,index)=>assign(index,key));
            } else if (part[3]) for (const offset in part[3]) {
                const index=Number(offset);
                if (!Number.isInteger(index) || index<0 || index>=feed.total) throw Error("出处编号越界");
                assign(index,part[3][offset]);
            }
        }
        base+=feed.total;
    }
    const size=ranges[0].length+ranges[1].length;
    if (size>2*n) throw Error("出处区间重复");
    data.set(ranges[0],2*n-size);
    data.set(ranges[1],2*n-ranges[1].length);
    const length=api.group_rows(start+(2*n-size)*4,size,n,keys.size);
    if (length<1 || length>n) throw Error("分页索引与出处不一致");
    const links=ids.slice(), heads=data.slice(3*n,3*n+length);
    return {length,slice(from,to) {
        const groups=[];
        for (const head of heads.subarray(from,to)) {
            const records=[];
            for (let pos=head;pos!==0xffffffff;pos=links[pos]) {
                let index=0;
                while (index+1<bases.length && bases[index+1]<=pos) index++;
                records.push({feed:feeds[index],offset:pos-bases[index]});
            }
            groups.push(records);
        }
        return groups;
    }};
}
