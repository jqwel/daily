// 由 daily build 生成，请修改 shared/lookup/ 下的源码。
"use strict";

function lookupCrossIcon() {
    const ns = "http://www.w3.org/2000/svg";
    const icon = document.createElementNS(ns,"svg");
    icon.setAttribute("viewBox","0 0 24 24");
    icon.setAttribute("aria-hidden","true");
    const path = document.createElementNS(ns,"path");
    path.setAttribute("d","M8 8L16 16M16 8L8 16");
    path.setAttribute("stroke","currentColor");
    path.setAttribute("stroke-width","1.6");
    path.setAttribute("stroke-linecap","round");
    icon.append(path);
    return icon;
}

// Let the surface finish leaving before navigation or native dialog dismissal.
function dismissLookupSurface(surface, dismiss) {
    if (surface.classList.contains("lookup-leaving")) return;
    surface.classList.add("lookup-leaving");
    const motion = surface.getAnimations().find(animation => animation.animationName === "lookup-view-out");
    if (!motion) { dismiss(); return; }
    function finish() {
        if (surface.classList.contains("lookup-leaving")) dismiss();
    }
    motion.finished.then(finish,finish);
}

function createLookupView(page, selectionPanel) {
    const directory = document.getElementById("home-directory");
    const lookupParams = () => directory && new URLSearchParams(location.hash.slice(1));
    const routed = () => !!history.state?.dailyLookupPage || lookupParams()?.has("lookup");
    const originalTitle = document.title;
    let field, submit, exit, controls, initial, directoryScroll = window.scrollY;

    function show() {
        if (!page.hidden) return;
        if (!selectionPanel && !routed()) {
            const origin = {scroll:window.scrollY || directoryScroll, query:field.value, title:document.title, restoration:history.scrollRestoration};
            history.scrollRestoration = "manual";
            history.pushState({...history.state, dailyLookupPage:{origin}, dailyRandomLookup:null}, "", directory ? "#lookup" : location.href);
        }
        initial = (history.state?.dailyLookupPage || history.state?.homeLookup)?.origin;
        document.body.classList.add("lookup-page-open");
        page.classList.toggle("lookup-entering",!document.documentElement.classList.contains("lookup-restoring"));
        page.hidden = false;
        document.dispatchEvent(new Event("daily-lookup-toggle"));
        exit.hidden = false;
        controls.hidden = false;
        exit.disabled = false;
        document.title = "全站查词 · Daily";
        window.scrollTo(0,0);
    }
    function save(query,scope,selected) {
        if (page.hidden || selectionPanel) return;
        const country = selected?.country || selected?.href?.match(/#country\/([\w-]+)$/)?.[1];
        const entry = selected && {word:selected.word,id:selected.id,country,href:selected.href};
        history.replaceState({...history.state,dailyLookupPage:{origin:initial,query,scope,entry}}, "");
    }
    function hide() {
        if (page.hidden) return;
        page.hidden = true;
        page.classList.remove("lookup-leaving");
        document.body.classList.remove("lookup-page-open");
        exit.hidden = true;
        controls.hidden = true;
        document.title = initial?.title || originalTitle;
        page.dispatchEvent(new Event("close"));
        field.value = initial?.query || "";
        submit.focus({preventScroll:true});
        const top = initial?.scroll || 0;
        directoryScroll = top;
        window.scrollTo(0,top);
        document.dispatchEvent(new Event("daily-lookup-toggle"));
        const source = document.querySelector("body > .daily-reader-current[open]") || document.querySelector("body > main:not(#daily-lookup-page)");
        if (source && matchMedia("(prefers-reduced-motion:no-preference)").matches) {
            source.animate([{opacity:0,translate:"0 -8px"},{opacity:1,translate:"none"}],{duration:200,easing:"ease-out"});
        }
        requestAnimationFrame(() => {
            if (page.hidden) {
                window.scrollTo(0,top);
                if (initial?.restoration) history.scrollRestoration = initial.restoration;
            }
        });
    }
    function close() {
        if (page.hidden || exit.disabled) return;
        if (selectionPanel) { parent.postMessage({type:"daily-selection-close"}, "*"); return; }
        exit.disabled = true;
        dismissLookupSurface(page, () => {
            if (initial) { history.back(); return; }
            const url = new URL(location.href);
            if (lookupParams()?.has("lookup")) url.hash = "";
            history.replaceState({...history.state,homeLookup:null,dailyLookupPage:null,dailyRandomLookup:null}, "", url);
            hide();
        });
    }
    function bind(form,searchField,searchButton,enter,restore,commit) {
        field = searchField;
        submit = searchButton;
        exit = document.createElement("button");
        exit.type = "button";
        exit.className = "lookup-page-exit";
        exit.setAttribute("aria-label",directory ? "关闭全站查词，返回主题目录" : "关闭全站查词，返回原页面");
        exit.append(lookupCrossIcon());
        exit.hidden = true;
        exit.onclick = close;
        controls = document.createElement("nav");
        controls.className = "lookup-page-tools";
        controls.setAttribute("aria-label","查词历史导航");
        controls.hidden = true;
        form.after(controls,exit);
        // A browser may scroll to the sticky header before delivering the focus event.
        function rememberScroll() { if (page.hidden) directoryScroll = window.scrollY; }
        window.addEventListener("scroll",rememberScroll,{passive:true});
        field.addEventListener("focus",() => { if (page.hidden) enter(); });
        form.addEventListener("submit",event => {
            event.preventDefault();
            if (page.hidden) enter();
            else commit();
        });
        document.addEventListener("keydown",event => {
            if (!page.hidden && event.key === "Escape" && !event.isComposing && !event.defaultPrevented &&
                !document.querySelector("dialog:modal,.lookup-frame-expanded")) {
                event.preventDefault();
                close();
            }
        });
        function route() {
            if (routed()) {
                const params = lookupParams();
                if (page.hidden || params?.get("lookup")) {
                    restore(history.state?.dailyLookupPage || history.state?.homeLookup,history.state?.dailyRandomLookup,params);
                }
            } else hide();
        }
        window.addEventListener("popstate",route);
        route();
    }
    function attachHistory(menu,back,forward) { controls.append(menu,back,forward); }
    return {bind,show,save,close,attachHistory};
}

function node(tag, text) {
    const el = document.createElement(tag);
    if (text) el.textContent = text;
    return el;
}
function lookupToolbar(bar,base,browseOnOpen) {
    const form=node("form"), field=node("input"), submit=node("button","查询");
    form.className="daily-search"; form.setAttribute("role","search"); form.setAttribute("aria-label","全站词汇查询");
    form.classList.toggle("daily-search-touch",browseOnOpen);
    field.type="search"; field.maxLength=180; field.autocomplete="off";
    field.placeholder="查询全站词汇"; field.setAttribute("aria-label","查询全站词汇");
    const clearQuery = node("button");
    clearQuery.type = "button";
    clearQuery.className = "daily-search-clear";
    clearQuery.setAttribute("aria-label","清空查询");
    clearQuery.title = "清空查询";
    clearQuery.append(lookupCrossIcon());
    clearQuery.addEventListener("pointerdown",event => {
        if (browseOnOpen && document.activeElement === field) event.preventDefault();
    });
    clearQuery.onclick = () => {
        field.value = "";
        if (!browseOnOpen) field.focus({preventScroll:true});
        field.dispatchEvent(new Event("input",{bubbles:true}));
    };
    submit.type="submit";
    form.append(field,clearQuery,submit); bar.append(form);
    const gear = node("button");
    gear.type = "button";
    gear.className = "daily-lookup-settings";
    gear.setAttribute("aria-label","查词设置");
    gear.setAttribute("aria-haspopup","dialog");
    gear.title = "查词设置";
    const icon = node("img");
    icon.src = new URL("shared/lookup-settings.svg",base);
    icon.alt = "";
    icon.width = icon.height = 22;
    gear.append(icon);
    bar.append(gear);
    return {form,field,submit,gear};
}

function bindLookupSelection({node,base,selectionPanel,embedded,open,load}) {
    let selectionDialog;
    function selectionQuery(word) {
        if (typeof word !== "string" || !word.trim() || word.length > 180) return;
        if (load && typeof dailyWords==="undefined") {
            load().then(ready=>{ if (ready) selectionQuery(word); });
            return;
        }
        if (selectionPanel) {
            open(word, null, {global:true});
            return;
        }
        if (embedded) {
            parent.postMessage({type:"daily-selection-query", word}, "*");
            return;
        }
        if (selectionDialog?.open) {
            selectionDialog.querySelector("iframe").contentWindow.postMessage({type:"daily-selection-query", word}, "*");
            return;
        }
        const dialog = node("dialog");
        dialog.className = "daily-selection-dialog";
        dialog.setAttribute("aria-label","选区查词");
        const panel = node("iframe");
        panel.title = "选区查词";
        const url = new URL("shared/selection-lookup.html", base);
        url.hash = encodeURIComponent(word);
        panel.src = url.href;
        dialog.append(panel);
        document.body.append(dialog);
        selectionDialog = dialog;
        dialog.addEventListener("cancel", event => {
            event.preventDefault();
            dismissLookupSurface(dialog,() => dialog.close());
        });
        dialog.addEventListener("close", () => {
            dialog.remove();
            if (selectionDialog === dialog) selectionDialog = null;
        }, {once:true});
        dailyWords.showModal(dialog);
    }
    window.addEventListener("message", event => {
        if (selectionPanel && event.source === parent && event.data?.type === "daily-selection-query")
            selectionQuery(event.data.word);
        if (selectionDialog?.open && event.source === selectionDialog.querySelector("iframe").contentWindow &&
            event.data?.type === "daily-selection-close") {
            const dialog = selectionDialog;
            dismissLookupSurface(dialog,() => dialog.close());
        }
    });
    if (selectionPanel) selectionQuery(decodeURIComponent(location.hash.slice(1)));
    const editable = "input,textarea,[contenteditable]:not([contenteditable=false])";
    function selectedWord() {
        const selection = getSelection();
        if (!selection?.rangeCount || selection.isCollapsed || document.activeElement?.closest(editable)) return "";
        const range = selection.getRangeAt(0);
        if ([range.startContainer, range.endContainer].some(n =>
            (n.nodeType === Node.ELEMENT_NODE ? n : n.parentElement)?.closest(editable))) return "";
        const word = selection.toString().trim();
        return word.length <= 180 ? word : "";
    }
    function wordAtPointer({clientX, clientY, target}) {
        const position = document.caretPositionFromPoint?.(clientX, clientY);
        const caret = position ? null : document.caretRangeFromPoint?.(clientX, clientY);
        const text = position?.offsetNode ?? caret?.startContainer;
        if (text?.nodeType !== Node.TEXT_NODE || !target.contains(text)) return null;

        const offset = position?.offset ?? caret.startOffset;
        const range = document.createRange();
        for (const {0:word, index} of text.data.matchAll(/@?[\p{Script=Latin}\p{M}\d]+(?:['’_-][\p{Script=Latin}\p{M}\d]+)*/gu)) {
            if (index > offset) break;
            const end = index + word.length;
            if (end < offset || word.length > 180 || !/\p{Script=Latin}/u.test(word)) continue;
            range.setStart(text, index);
            range.setEnd(text, end);
            // A caret can snap to neighboring text even when the pointer is in whitespace.
            if (Array.from(range.getClientRects()).some(rect =>
                clientX >= rect.left && clientX < rect.right && clientY >= rect.top && clientY < rect.bottom)) {
                return {word, text, index};
            }
        }
        return null;
    }
    const selectionButton = node("button", "🔍");
    selectionButton.type = "button";
    selectionButton.className = "daily-selection-search";
    selectionButton.setAttribute("aria-label", "查询选中文字");
    selectionButton.title = "查询选中文字";
    let buttonWord = "", dragging = false, placement = 0;
    function hideSelectionButton() {
        cancelAnimationFrame(placement);
        placement = 0;
        buttonWord = "";
        selectionButton.remove();
    }
    function queryPageText(word) {
        hideSelectionButton();
        selectionQuery(word);
    }
    function placeSelectionButton() {
        placement = 0;
        const word = selectedWord();
        if (!word || dragging || selectionDialog?.open) return hideSelectionButton();
        const range = getSelection().getRangeAt(0);
        const point = range.commonAncestorContainer;
        const owner = (point.nodeType === Node.ELEMENT_NODE ? point : point.parentElement)?.closest("dialog[open]") || document.body;
        if (document.querySelector("dialog:modal") && !owner.matches("dialog:modal")) return hideSelectionButton();
        const viewport = window.visualViewport;
        const left = viewport?.offsetLeft || 0, top = viewport?.offsetTop || 0;
        const right = left + (viewport?.width || innerWidth), bottom = top + (viewport?.height || innerHeight);
        const lines = Array.from(range.getClientRects()).filter(r => r.width && r.height &&
            r.bottom > top && r.top < bottom && r.right > left && r.left < right);
        if (!lines.length) return hideSelectionButton();
        if (selectionButton.parentElement !== owner) owner.append(selectionButton);
        buttonWord = word;
        const gap = 6;
        const {width, height} = selectionButton.getBoundingClientRect();
        const selectionTop = Math.max(top, Math.min(...lines.map(line => line.top)));
        const selectionBottom = Math.min(bottom, Math.max(...lines.map(line => line.bottom)));
        const beside = Math.max(...lines.map(line => line.right)) + gap;
        const middle = (selectionTop + selectionBottom - height) / 2;
        const maxX = right - width - gap, maxY = bottom - height - gap;
        let x = lines.at(-1).right - width, y;
        if (beside <= maxX) {
            x = beside;
            y = middle;
        } else if (selectionBottom + gap <= maxY) {
            y = selectionBottom + gap;
        } else if (selectionTop - height - gap >= top + gap) {
            x = lines[0].right - width;
            y = selectionTop - height - gap;
        } else {
            x = Math.min(...lines.map(line => line.left)) - width - gap;
            y = middle;
        }
        selectionButton.style.left = Math.max(left + gap, Math.min(maxX, x)) + "px";
        selectionButton.style.top = Math.max(top + gap, Math.min(maxY, y)) + "px";
    }
    function queuePlacement() {
        if (!placement && !dragging) placement = requestAnimationFrame(placeSelectionButton);
    }
    selectionButton.addEventListener("pointerdown", event => event.preventDefault());
    selectionButton.addEventListener("click", () => queryPageText(buttonWord));
    document.addEventListener("selectionchange", queuePlacement);
    document.addEventListener("pointerdown", event => {
        if (event.button === 0 && event.target !== selectionButton) {
            dragging = true;
            hideSelectionButton();
        }
    }, true);
    function finishSelection() {
        dragging = false;
        queuePlacement();
    }
    window.addEventListener("pointerup", finishSelection);
    window.addEventListener("pointercancel", finishSelection);
    function reposition() { if (buttonWord) queuePlacement(); }
    document.addEventListener("scroll", reposition, {capture:true, passive:true});
    window.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("resize", reposition);
    window.visualViewport?.addEventListener("scroll", reposition);
    window.addEventListener("blur", () => { dragging = false; hideSelectionButton(); });
    document.addEventListener("contextmenu", event => {
        // A touch long-press starts selection; the reader can adjust its handles before searching.
        if (event.defaultPrevented || event.pointerType === "touch" || event.target.closest(editable)) return;
        const canReadPointer = event.button === 2 && !event.target.closest("select");
        const word = selectedWord() || (canReadPointer && wordAtPointer(event)?.word);
        if (!word) return;
        event.preventDefault();
        queryPageText(word);
    });
    const tapControls = editable + ",a,button,select,label,summary,[role=button],[role=link]";
    let touchStart, lastTap;
    function clearTaps() { touchStart = lastTap = null; }
    function tapDistance(a, b) { return Math.hypot(a.clientX - b.clientX, a.clientY - b.clientY); }
    document.addEventListener("touchstart", event => {
        if (event.defaultPrevented || event.touches.length !== 1 || event.target.closest(tapControls)) {
            clearTaps();
            return;
        }
        touchStart = {point:event.touches[0], time:event.timeStamp};
    }, {passive:true});
    document.addEventListener("touchmove", event => {
        if (touchStart && tapDistance(touchStart.point, event.touches[0]) > 12) clearTaps();
    }, {passive:true});
    document.addEventListener("touchcancel", clearTaps, {passive:true});
    document.addEventListener("touchend", event => {
        if (!touchStart) return;
        const start = touchStart;
        touchStart = null;
        const point = event.changedTouches[0], time = event.timeStamp;
        if (event.defaultPrevented || time - start.time > 300 || tapDistance(start.point, point) > 12) {
            lastTap = null;
            return;
        }
        const hit = wordAtPointer({clientX:point.clientX, clientY:point.clientY, target:event.target});
        const previous = lastTap;
        lastTap = hit && {hit, point, time};
        if (!hit || !previous || time - previous.time > 350 || tapDistance(previous.point, point) > 24 ||
            previous.hit.text !== hit.text || previous.hit.index !== hit.index) return;
        lastTap = null;
        // Suppress the browser's double-tap action only after the lookup gesture matches.
        event.preventDefault();
        queryPageText(hit.word);
    }, {passive:false});
    return selectionQuery;
}

// 由 crates/lookup 生成，运行 daily wasm 更新。
const lookupBinary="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";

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

// 按拉丁字母建立位图。保留原顺序，近似匹配允许少一个不同字母，最后仍逐词核实。
function lookupCandidates(allowWasm=true) {
    const indexes = new WeakMap();
    function mark(bits, text, row) {
        for (let i=0;i<text.length;i++) {
            const letter=text.charCodeAt(i)-97;
            if (letter>=0 && letter<26) bits[letter][row>>>5] |= 1<<(row&31);
        }
    }
    return (rows, query) => {
        if (rows.length<1024 || /\p{Script=Han}/u.test(query)) return rows;
        const letters=[...new Set(query.match(/[a-z]/g))].map(ch=>ch.charCodeAt(0)-97);
        const fuzzy=query.length>=3;
        if (letters.length<=Number(fuzzy)) return rows;
        const blocks=Math.ceil(rows.length/32);
        if (!indexes.has(rows)) {
            const table=matchTable(blocks,allowWasm);
            const {bits}=table;
            rows.forEach(({key,aliases},i)=>{
                mark(bits,key,i);
                for (const alias of aliases) mark(bits,alias,i);
            });
            indexes.set(rows,table);
        }
        const table=indexes.get(rows);
        if (table.select) return table.select(rows,letters,fuzzy);
        const columns=letters.map(i=>table.bits[i]), result=[];
        for (let i=0;i<blocks;i++) {
            let all=-1, missing=0;
            for (const col of columns) {
                missing=(missing & col[i]) | (all & ~col[i]);
                all &= col[i];
            }
            for (let value=fuzzy ? all|missing : all;value;value&=value-1)
                result.push(rows[i*32+31-Math.clz32(value & -value)]);
        }
        return result;
    };
}

// One insertion, deletion, substitution or adjacent transposition.
function nearSpelling(a, b) {
    if (a.length > b.length) return nearSpelling(b, a);
    if (b.length - a.length > 1) return false;
    let i = 0;
    while (i < a.length && a[i] === b[i]) i++;
    if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
    return a.slice(i + 1) === b.slice(i + 1)
        || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
}

function createLookupSearch(scriptAt, currentRequest) {
    let meaningReader;
    async function meaningMatches(query, current) {
        if (!meaningReader) {
            const [front]=await Promise.all([scriptAt("shared/game-titles/front/games.js"),
                scriptAt("games/fieldbook/browse-index.js")]);
            if (current!==currentRequest()) return new Map();
            meaningReader=gameBrowse.open("games",front,scriptAt);
        }
        const candidates=await meaningReader.meanings(query,()=>current===currentRequest());
        if (/^\p{Script=Han}+$/u.test(query) || current!==currentRequest()) return candidates;
        // 只向 Rust 位置索引命中的目录分片取原文，逐义项确认大小写和边界。
        const ranks = new Map();
        const paths=new Set(Array.from(candidates.keys(),dailyWords.gameCatalogueFile));
        const blocks=await Promise.all(Array.from(paths,path=>scriptAt(path)));
        if (current !== currentRequest()) return ranks;
        for (const rows of blocks) for (const [word,,senses] of rows) {
            const key=dailyWords.spelling(word);
            for (const [,sense] of senses) {
                if (sense === query) { ranks.set(key,0); break; }
                if (sense.includes(query)) ranks.set(key,3);
            }
        }
        return ranks;
    }
    const indexes = new Map();
    const candidatesFor = lookupCandidates();
    const isGame = id => Object.hasOwn(gameWordProjects,id);
    const globalId = id => isGame(id) ? "games" : id;
    const projectOrder = new Map(lookupProjectOrder.map((id,position)=>[id,position]));
    function lookupItem(id,row,order) {
        const word = row[0], spelling = dailyWords.spelling(word), key = dailyWords.keyFromSpelling(spelling);
        if (id === "games") {
            const [,count,rank,rating,...aliases] = row;
            return {id,word,spelling,key,count,order:rank,rating,aliases:aliases.map(dailyWords.key)};
        }
        const [,detail,...aliases] = row;
        const stats = typeof aliases.at(-1) === "object" ? aliases.pop() : null;
        const names = id === "gta" ? [] : aliases.map(dailyWords.key);
        if (stats?.lemma) names.push(dailyWords.key(stats.lemma));
        return {id,word,spelling,key,order,aliases:names,href:id === "gta" ? null : detail,
            count:id === "gta" ? aliases[0] : stats?.count,rating:id === "gta" ? detail : stats?.rating};
    }
    async function loadIndex(scope) {
        let groups;
        if (!scope) groups = await scriptAt("shared/lookup-global.js");
        else {
            const ids = scope === "gta" ? ["gta","missions"] : [scope];
            groups = await Promise.all(ids.filter(id=>Object.hasOwn(lookupScopeFiles,id)).map(async id=>
                [id,await scriptAt("shared/lookup-scopes/"+lookupScopeFiles[id])]));
        }
        const items = groups.flatMap(([id,rows,excluded=rows.randomExcluded])=>{
            const entries = rows.map((row,order)=>lookupItem(id,row,order));
            for (const position of excluded || []) entries[position].randomExcluded = true;
            return entries;
        });
        if (scope !== "gta") return items;
        const glossary = new Set(items.filter(item=>item.id==="gta").map(item=>item.spelling));
        return items.filter(item=>item.id!=="missions" || !glossary.has(item.spelling));
    }
    function index(scope = "") {
        const key = scope === "games" ? "" : scope;
        if (!indexes.has(key)) indexes.set(key,loadIndex(key).catch(error=>{
            indexes.delete(key);
            throw error;
        }));
        return indexes.get(key);
    }
    function inScope(item,scope) {
        if (!scope || scope===item.id) return true;
        return scope==="gta" && item.id==="missions";
    }
    // 历史往返和重复提交共用候选。范围、偏好、拼写共同决定顺序，宽泛查询不长期保留。
    const recent = new Map();
    async function matches(value, scope, preferred, current) {
        const spelling = dailyWords.spelling(value).replace(/^[“"‘，。!?（(]+|[”"’。，！？，!?）)]+$/gu, "").trim();
        const query = dailyWords.key(spelling);
        if (!query || current !== currentRequest()) return [];
        const cacheKey = JSON.stringify([scope || "",preferred || "",spelling]);
        if (recent.has(cacheKey)) return recent.get(cacheKey).slice();
        const [records, meanings] = await Promise.all([index(scope),
            /\p{Script=Han}/u.test(query) && (!scope || isGame(scope) || scope === "games") ? meaningMatches(query,current) : null]);
        if (current !== currentRequest()) return [];
        const hits = [];
        for (const item of candidatesFor(records,query)) {
            if (!inScope(item,scope)) continue;
            const {key, aliases} = item;
            const meaningRank = meanings && (isGame(item.id) || item.id === "games") ? meanings.get(item.spelling) : null;
            const rank = item.spelling === spelling || aliases.includes(query) || meaningRank === 0 ? 0 : key.startsWith(query) ? 1 :
                query.length >= 3 && nearSpelling(query,key) ? 2 : key.includes(query) || aliases.some(a=>a.includes(query))
                || meaningRank === 3 ? 3 : 4;
            if (rank < 4) hits.push({item,rank});
        }
        hits.sort((a,b) => a.rank-b.rank || (!scope && a.rank === 0 ? projectOrder.get(a.item.id)-projectOrder.get(b.item.id) : 0)
            || Number(b.item.id === preferred)-Number(a.item.id === preferred)
            || a.item.word.length-b.item.word.length || a.item.word.localeCompare(b.item.word));
        // Keep the other projects' positions while ordering equally relevant game hits by frequency.
        const gameRanks = new Map();
        for (const hit of hits) if (hit.item.rating) {
            const group = hit.item.id + "/" + hit.rank;
            if (!gameRanks.has(group)) gameRanks.set(group, []);
            gameRanks.get(group).push(hit);
        }
        for (const group of gameRanks.values()) group.sort((a,b) => b.item.order-a.item.order);
        const result = hits.map(hit => hit.item.rating ? gameRanks.get(hit.item.id + "/" + hit.rank).pop() : hit);
        if (result.length <= 256) {
            if (recent.size >= 32) recent.delete(recent.keys().next().value);
            recent.set(cacheKey,result.slice());
        }
        return result;
    }
    return {index,inScope,globalId,matches,lookupItem,scriptAt};
}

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

function createRandomSuggestions(searchIndex, currentRequest, isOpen) {
    const {index,inScope,globalId}=searchIndex;
    const randomGroups = new Map();
    function randomPreference(name, defaultValue, choices) {
        return dailyPreference("daily.lookup.random."+name,defaultValue,choices);
    }
    const examplesPreference = randomPreference("includeExamples",false);
    const ratingPreference = randomPreference("sortByRating",true);
    function randomKey(scope, examples = examplesPreference.value) {
        return "daily.lookup.random.v1." + (scope || "global") + (examples ? "" : ".without-examples");
    }
    function cachedGroup(key) {
        try {
            const saved = JSON.parse(localStorage.getItem(key));
            if (Array.isArray(saved)) return {suggestions:saved};
            if (Array.isArray(saved?.suggestions)) return saved;
        } catch { /* Keep using the in-memory group when storage is unavailable. */ }
        return randomGroups.get(key);
    }
    function currentRandomGroup(scope) {
        return cachedGroup(randomKey(scope)) || (!examplesPreference.value && cachedGroup(randomKey(scope,true)));
    }
    // Previously stored example candidates can acquire a game dictionary entry with the same spelling.
    function savedItem(rows, ref, scope, aliases = rows) {
        if (typeof ref?.word !== "string") return;
        const spelling = dailyWords.spelling(ref.word);
        const id = scope ? ref.id : globalId(ref.id);
        const key = dailyWords.keyFromSpelling(spelling);
        return rows.find(item => item.spelling === spelling && (item.id === id ||
            (!scope && id === "examples" && item.id === "games"))) ||
            aliases.find(item => item.id === id && item.aliases.includes(key));
    }
    const countPreference = randomPreference("count",12,[6,8,12,16,24]);
    async function randomSuggestions(scope, options, current) {
        const group = currentRandomGroup(scope);
        const previous = group?.suggestions || options.suggestions || [];
        const active=()=>current===currentRequest() && isOpen();
        if (!scope && (previous.length || !options.randomSelection)) {
            // 缺少新分片或旧浏览记录已换位时，仍可按完整词库和别名恢复。
            const rows=await drawGlobal(searchIndex,examplesPreference.value,countPreference.value,
                previous,options.refresh,active).catch(()=>null);
            if (!active()) return [];
            if (rows) return rows;
        }
        const pool = await index(scope);
        if (!active()) return [];
        // 一次定位整组候选，无需逐个遍历全站词池。未命中时仍按别名恢复。
        const wanted = new Set([...previous,options.randomSelection]
            .filter(ref=>typeof ref?.word === "string").map(ref=>dailyWords.spelling(ref.word)));
        const rows = [], matching = [];
        for (const item of pool) {
            if (item.randomExcluded || !inScope(item,scope) || (!examplesPreference.value && item.id === "examples")) continue;
            rows.push(item);
            if (wanted.has(item.spelling)) matching.push(item);
        }
        const restore = ref=>savedItem(matching,ref,scope,rows);
        const saved = [...new Set(previous.map(restore).filter(Boolean))];
        // Older saved searches kept just the open word. Keep it first in the new group.
        const first = options.refresh ? null : restore(options.randomSelection);
        if (options.refresh) return drawSuggestions(rows,saved,[]);
        if (!saved.length && first) saved.push(first);
        return saved.length >= countPreference.value ? saved : drawSuggestions(rows,[],saved);
    }
    function drawSuggestions(rows, previous, choices) {
        const used = new Set(previous.map(item=>item.key));
        // Draw without replacement. If the project is small, reuse words from the previous set last.
        const repeat = [];
        for (let end=rows.length; end && choices.length<countPreference.value;) {
            const at = Math.floor(Math.random()*end), item = rows[at];
            rows[at] = rows[--end];
            if (choices.some(row=>row.key===item.key)) continue;
            if (used.has(item.key)) { if (!repeat.some(row=>row.key===item.key)) repeat.push(item); }
            else choices.push(item);
        }
        return choices.concat(repeat).slice(0,countPreference.value);
    }
    function saveGroup(scope,group) {
        const key = randomKey(scope);
        randomGroups.set(key,group);
        try { localStorage.setItem(key,JSON.stringify(group)); } catch { /* Keep the selection for this page. */ }
    }
    return {examplesPreference,ratingPreference,countPreference,currentRandomGroup,savedItem,randomSuggestions,saveGroup};
}

const dailyLookup = (() => {
    const base = dailyWords.root;
    const embedded = window.parent !== window && new URLSearchParams(location.search).get("view") === "definition";
    if (embedded) document.documentElement.classList.add("lookup-embed");
    const localScope = document.body.dataset.lexiconScope || "";
    const bar = document.querySelector(".daily-bar");
    const page = !embedded && bar ? node("main") : null;
    const browseOnOpen = dailyWords.isMobileDevice() || matchMedia("(pointer:coarse)").matches;
    const selectionPanel = window !== parent && document.body.hasAttribute("data-selection-panel");
    const view = page && createLookupView(page, selectionPanel);
    if (page) {
        page.className = "daily-lookup lookup-page";
        page.id = "daily-lookup-page";
        page.setAttribute("aria-label","全站查词");
        page.hidden = true;
        document.body.append(page);
    }
    let input, candidates, frame, frameSlot, combined, searchStatus, placeholder, placeholderStatus, activeScope, previewItem, searchFrame, requestId = 0;
    let reading;
    const scriptAt = dailyWords.load;
    const currentRequest = () => requestId;
    const searchIndex = createLookupSearch(scriptAt,currentRequest);
    const {globalId,matches} = searchIndex;
    function labelCandidate(button, item) {
        button.append(node("span", item.word + " · " + wordProjects[item.id]));
        if (item.rating) button.append(dailyWords.frequencyBadge(item.rating,item.count));
    }

    function renderMatches(container, hits, makeButton, query = "") {
        container.replaceChildren();
        let section, lastGroup;
        const groups = query ? [
            ...hits.filter(hit => hit.rank === 0),
            {item:{external:true,word:query},rank:0},
            ...hits.filter(hit => hit.rank !== 0)
        ] : hits;
        for (const hit of groups) {
            const group = hit.rank === 0 ? "完全匹配" : "模糊匹配";
            if (query && group !== lastGroup) {
                section = node("div");
                section.className = "lookup-match-group";
                section.setAttribute("role","group");
                section.setAttribute("aria-label",group);
                const heading = node("span",group);
                heading.className = "lookup-match-label";
                heading.setAttribute("aria-hidden","true");
                section.append(heading);
                container.append(section);
                lastGroup = group;
            }
            (section || container).append(makeButton(hit.item));
        }
    }

    const historyKey = "daily.lookup.history.v1";
    const trailKey = "daily.lookup.trail.v1";
    const recent = new Map();
    let back, forward, historyMenu, storedHistory = null, trail = [], cursor = -1;
    function loadRecent() {
        try {
            const encoded = localStorage.getItem(historyKey);
            if (encoded === storedHistory) return;
            const entries = JSON.parse(encoded || "[]");
            if (!Array.isArray(entries)) return;
            recent.clear();
            for (const entry of entries) {
                if (typeof entry?.word === "string" && entry.word.trim() && Object.hasOwn(wordProjects, entry.id))
                    recent.set(dailyWords.spelling(entry.word), entry.scope ? entry : {...entry,id:globalId(entry.id)});
            }
            storedHistory = encoded;
        } catch { /* Retain in-memory entries when storage is unavailable. */ }
    }
    function clearTrail() {
        trail = [];
        cursor = -1;
        try { sessionStorage.removeItem(trailKey); } catch { /* Already cleared in memory. */ }
    }
    function clearLookupHistory() {
        recent.clear();
        storedHistory = null;
        clearTrail();
        try { localStorage.removeItem(historyKey); } catch { /* Already cleared in memory. */ }
        if (input) updateHistory();
    }
    function loadHistory() {
        loadRecent();
        try {
            const saved = JSON.parse(sessionStorage.getItem(trailKey));
            if (!Array.isArray(saved?.trail)) return;
            const oldKeys = new Map([...recent.keys()].map(word => [dailyWords.key(word), word]));
            const restore = word => recent.has(word) ? word : oldKeys.get(word);
            trail = [...new Set(saved.trail.map(restore).filter(Boolean))];
            cursor = trail.indexOf(restore(saved.current));
        } catch { /* History still works in memory when storage is unavailable. */ }
    }
    function saveRandom(state) {
        if (!state && !history.state?.dailyRandomLookup) return;
        history.replaceState({...history.state, dailyRandomLookup:state}, "");
    }
    function updateHistory() {
        back.disabled = historyTarget(-1) < 0;
        forward.disabled = historyTarget(1) < 0;
        historyMenu.replaceChildren(new Option("查看历史", ""));
        for (const [key, {word,id}] of Array.from(recent).reverse())
            historyMenu.add(new Option(word + " · " + wordProjects[id], key));
        historyMenu.disabled = !recent.size;
    }
    function remember(item, addStop, scope = activeScope) {
        if (!input) loadHistory();
        else loadRecent();
        const key = item.spelling || dailyWords.spelling(item.word);
        const previous = recent.get(key);
        const href = item.href || (previous?.id === item.id ? previous.href : undefined);
        const entry = {word:item.word, id:item.id, scope,href};
        const country = href?.match(/^meridian-atlas\/index\.html#country\/([\w-]+)$/);
        if (country && item.id === "atlas") entry.country = country[1];
        recent.delete(key);
        recent.set(key, entry);
        if (addStop && trail[cursor] !== key) {
            trail = trail.slice(0, cursor + 1).filter(word => word !== key);
            trail.push(key);
            cursor = trail.length - 1;
        }
        try {
            const encoded = JSON.stringify([...recent.values()]);
            localStorage.setItem(historyKey, encoded);
            storedHistory = encoded;
        } catch { /* The dropdown remains usable without persistent storage. */ }
        try {
            sessionStorage.setItem(trailKey, JSON.stringify({trail, current:trail[cursor]}));
        } catch { /* Keep the current session's in-memory history. */ }
        if (input) updateHistory();
    }
    function record(word, project, country) {
        if (typeof word !== "string" || !word.trim() || !Object.hasOwn(wordProjects,project)) return;
        if (embedded) {
            parent.postMessage({type:"daily-lookup-visit",word,project,country}, "*");
            return;
        }
        const href = project === "atlas" && typeof country === "string" && /^[\w-]+$/.test(country)
            ? "meridian-atlas/index.html#country/" + country : null;
        remember({word,id:project,href},true,project);
    }
    function recall(key, addStop) {
        const entry = recent.get(key);
        if (!entry) return;
        cancelAnimationFrame(searchFrame);
        saveRandom(null);
        activeScope = Object.hasOwn(wordProjects, entry.scope) ? entry.scope : "";
        input.value = entry.word;
        updateHistory();
        search(entry.word, {historyEntry:entry, commit:addStop});
    }
    function historyTarget(step) {
        const current = dailyWords.spelling(input.value || previewItem?.word || "");
        let index = step < 0 ? cursor : cursor + 1;
        while (index >= 0 && index < trail.length) {
            if (trail[index] !== current && recent.has(trail[index])) return index;
            index += step;
        }
        return -1;
    }
    function travel(step) {
        const next = historyTarget(step);
        if (next < 0) return;
        cursor = next;
        recall(trail[next], false);
    }
    function isOpen() { return page && !page.hidden; }
    function definitionFrame(url,hidden = !url) {
        const view = node("iframe");
        view.title = "完整词条释义";
        view.hidden = hidden;
        if (url) {
            view.setAttribute("aria-busy","true");
            view.onload = () => view.removeAttribute("aria-busy");
            view.src = url;
        }
        return view;
    }
    // A fresh frame's initial navigation leaves the host page's browser history intact.
    function replaceFrame(url,hidden) {
        expandFrame(false);
        const next = definitionFrame(url,hidden);
        frame.replaceWith(next);
        frame = next;
    }
    // Keep the original frame alive so its image, credits, map controls and close handler stay together.
    function expandFrame(expanded) {
        hideImagePreview();
        if (frame.classList.contains("lookup-frame-expanded") === expanded) return;
        if (expanded) {
            frameSlot.style.height = frame.getBoundingClientRect().height+"px";
            frameSlot.hidden = false;
            frame.classList.add("lookup-frame-expanded");
            if (frame.showPopover) {
                frame.popover = "manual";
                frame.showPopover();
            }
        } else {
            if (frame.hasAttribute("popover")) {
                frame.hidePopover();
                frame.removeAttribute("popover");
            }
            frame.classList.remove("lookup-frame-expanded");
            frameSlot.hidden = true;
        }
    }
    // Send only atlas display content. Keeping the definition iframe in place preserves the page behind the scrim.
    function presentAtlasPicture(dialog, fallback) {
        if (!embedded) return false;
        function describe(element) {
            if (element.nodeType === Node.TEXT_NODE) return element.textContent;
            const result = {tag:element.localName,cls:element.className};
            if (element.lang) result.lang = element.lang;
            if (element instanceof HTMLImageElement) Object.assign(result,{src:element.src,alt:element.alt});
            if (element instanceof HTMLAnchorElement) Object.assign(result,{href:element.href,
                project:element.dataset.lookupProject,word:element.dataset.lookupWord});
            result.children = Array.from(element.childNodes,describe);
            return result;
        }
        // Linked words are added to connected readouts in a microtask.
        document.body.append(dialog);
        queueMicrotask(() => {
            parent.postMessage({type:"daily-atlas-picture",url:location.href,title:dialog.getAttribute("aria-label"),
                children:Array.from(dialog.childNodes,describe),fallback:fallback && new URL(fallback,document.baseURI).href},"*");
            dialog.remove();
        });
        return true;
    }
    let atlasPicture;
    function showAtlasPicture(message) {
        if (!Array.isArray(message.children)) return;
        atlasPicture?.close();
        hideImagePreview();
        const dialog = atlasPicture = node("dialog");
        dialog.className = "picture-dialog daily-atlas-photo";
        dialog.setAttribute("aria-label",message.title || "地图图片");
        const tags = new Set(["div","h2","button","img","p","small","strong","span","a"]);
        const safeUrl = value => typeof value === "string" && /^(?:https?|file):/i.test(value);
        function restore(part) {
            if (typeof part === "string") return document.createTextNode(part);
            const el = node(tags.has(part.tag) ? part.tag : "span");
            if (typeof part.cls === "string") el.className = part.cls;
            if (part.lang) el.lang = part.lang;
            if (el instanceof HTMLImageElement) {
                if (safeUrl(message.fallback)) el.addEventListener("error",()=>{el.src=message.fallback;},{once:true});
                if (safeUrl(part.src)) el.src = part.src;
                el.alt = part.alt || "";
            } else if (el instanceof HTMLAnchorElement && safeUrl(part.href)) {
                el.href = part.href;
                if (part.project && part.word) {
                    el.dataset.lookupProject = part.project;
                    el.dataset.lookupWord = part.word;
                    el.addEventListener("click",()=>dialog.close());
                } else { el.target = "_blank"; el.rel = "noopener noreferrer"; }
            } else if (el instanceof HTMLButtonElement) { el.type="button"; el.onclick=()=>dialog.close(); }
            if (Array.isArray(part.children)) el.append(...part.children.map(restore));
            return el;
        }
        dialog.append(...message.children.map(restore));
        document.body.append(dialog);
        dialog.addEventListener("close",() => {
            if (atlasPicture === dialog) atlasPicture = null;
            dialog.remove();
        },{once:true});
        dailyWords.showModal(dialog);
    }
    let imagePreview;
    function hideImagePreview() {
        if (imagePreview) imagePreview.hidden = true;
    }
    // Position the same preview in the outer viewport for both standalone and embedded atlas cards.
    function previewImage(src, rect, masked = false) {
        if (embedded) {
            parent.postMessage({type:"daily-image-preview",url:location.href,src,rect,masked},"*");
            return;
        }
        if (!src || !rect) { hideImagePreview(); return; }
        if (!imagePreview) {
            imagePreview = node("div");
            imagePreview.id = "image-hover-preview";
            imagePreview.setAttribute("aria-hidden","true");
            const img = node("img");
            img.alt = "";
            imagePreview.append(img);
            document.body.append(imagePreview);
            document.addEventListener("scroll",hideImagePreview,true);
            document.addEventListener("pointerdown",hideImagePreview,true);
            document.addEventListener("keydown",hideImagePreview,true);
            window.addEventListener("resize",hideImagePreview);
            window.addEventListener("blur",hideImagePreview);
        }
        imagePreview.firstChild.src = src;
        imagePreview.classList.toggle("masked-flag",masked);
        imagePreview.hidden = false;
        const {width,height} = imagePreview.getBoundingClientRect();
        const gap = 12, right = document.documentElement.clientWidth - gap, bottom = window.innerHeight - gap;
        let x = rect.right + gap, y = rect.top;
        if (x + width > right) x = rect.left - gap - width;
        if (x < gap) {
            x = rect.left;
            y = rect.bottom + gap + height <= bottom ? rect.bottom + gap : rect.top - gap - height;
        }
        imagePreview.style.left = Math.max(gap,Math.min(x,right-width)) + "px";
        imagePreview.style.top = Math.max(gap,Math.min(y,bottom-height)) + "px";
    }
    function submitQuery() {
        cancelAnimationFrame(searchFrame);
        input.value = input.value.trim();
        if (!input.value) {
            if (!previewItem) search("");
            return;
        }
        saveRandom(null);
        search(input.value, {commit:true, first:true, selected:previewItem});
    }
    function setPlaceholder(state, message) {
        placeholder.dataset.state = state;
        placeholderStatus.textContent = message;
    }
    function bindCandidatePanel(sidebar) {
        const mobile = matchMedia("(max-width:780px)");
        const expanded = dailyPreference("daily.lookup.candidatesExpanded",true);
        const toggle = node("button","候选");
        toggle.type = "button";
        toggle.className = "lookup-candidate-toggle";
        sidebar.id = "lookup-candidate-panel";
        toggle.setAttribute("aria-controls",sidebar.id);
        bar.append(toggle);

        function sync() {
            const collapsed = mobile.matches && !expanded.value;
            if (collapsed && sidebar.contains(document.activeElement)) toggle.focus({preventScroll:true});
            sidebar.inert = collapsed;
            page.classList.toggle("candidates-collapsed",collapsed);
            toggle.setAttribute("aria-expanded",String(!collapsed));
            toggle.setAttribute("aria-label",collapsed ? "展开候选栏" : "收起候选栏");
        }
        toggle.onclick = () => expanded.set(!expanded.value);
        expanded.onChange(sync);
        mobile.addEventListener("change",sync);
        sync();

        // Leave vertical scrolling and pinch zoom to the browser.
        let start;
        page.addEventListener("touchstart",event => {
            start = null;
            if (!mobile.matches || event.touches.length !== 1) return;
            const {clientX,clientY} = event.touches[0];
            const atEdge = clientX >= page.getBoundingClientRect().right - 44;
            if (expanded.value ? sidebar.contains(event.target) : atEdge) start = {clientX,clientY};
        },{passive:true});
        page.addEventListener("touchcancel",() => { start = null; });
        page.addEventListener("touchend",event => {
            if (!start) return;
            const {clientX,clientY} = event.changedTouches[0];
            const dx = clientX - start.clientX, dy = clientY - start.clientY;
            start = null;
            if (Math.abs(dx) < 36 || Math.abs(dx) < Math.abs(dy) * 1.5 || expanded.value !== (dx > 0)) return;
            if (event.cancelable) event.preventDefault();
            expanded.set(dx < 0);
        },{passive:false});
    }
    function buildLookup() {
        input = bar.querySelector(".daily-search input");
        historyMenu = node("select");
        historyMenu.setAttribute("aria-label","查看历史");
        historyMenu.onchange = () => recall(historyMenu.value, true);
        loadHistory();
        window.addEventListener("pageshow", event => {
            if (event.persisted) { loadHistory(); updateHistory(); }
        });
        back = node("button","后退"); forward = node("button","前进");
        back.onclick = () => travel(-1); forward.onclick = () => travel(1);
        view.attachHistory(historyMenu,back,forward);
        searchStatus = node("p");
        searchStatus.setAttribute("role","status");
        candidates = node("div");
        candidates.className = "lookup-candidates";
        frame = definitionFrame();
        frameSlot = node("div");
        frameSlot.className = "lookup-frame-slot";
        frameSlot.setAttribute("aria-hidden","true");
        frameSlot.hidden = true;
        combined = node("article");
        combined.className = "merged-game-word";
        combined.hidden = true;
        const sidebar = node("aside");
        sidebar.className = "lookup-page-candidates";
        sidebar.setAttribute("aria-label","查词候选");
        sidebar.append(searchStatus,candidates);
        bindCandidatePanel(sidebar);
        placeholder = node("div");
        placeholder.className = "lookup-placeholder";
        placeholderStatus = node("p");
        placeholderStatus.setAttribute("role","status");
        const bars = node("div");
        bars.setAttribute("aria-hidden","true");
        for (let i=0;i<7;i++) bars.append(node("span"));
        placeholder.append(placeholderStatus,bars);
        page.append(placeholder,combined,frameSlot,frame,sidebar);
        if (!selectionPanel) {
            for (const side of ["left","right"]) {
                const gutter = node("div");
                gutter.className = "lookup-gutter lookup-gutter-" + side;
                gutter.setAttribute("aria-hidden","true");
                gutter.title = "退出全站查词";
                gutter.onclick = view.close;
                page.append(gutter);
            }
        }
        input.addEventListener("input", () => {
            expandFrame(false);
            saveRandom(null);
            ++requestId;
            previewItem = null;
            reading?.abort(); candidates.replaceChildren(); frame.hidden = true; combined.hidden = true;
            setPlaceholder("loading","正在查询…");
            searchStatus.textContent = "正在查询…";
            input.value = input.value.trimStart();
            activeScope = "";
            view.save(input.value.trim(),activeScope);
            updateHistory();
            cancelAnimationFrame(searchFrame);
            searchFrame = requestAnimationFrame(() => search(input.value.trim()));
        });
        input.addEventListener("keydown", event => {
            if (event.key !== "Enter" || event.isComposing) return;
            event.preventDefault();
            submitQuery();
        });
        page.addEventListener("close", () => {
            if (isOpen()) return;
            atlasPicture?.close();
            saveRandom(null);
            ++requestId; cancelAnimationFrame(searchFrame);
            replaceFrame();
            reading?.abort(); combined.hidden = true; combined.replaceChildren();
        });
        window.addEventListener("message", event => {
            if (!isOpen() || (frame.hidden || event.source !== frame.contentWindow)) return;
            const msg = event.data;
            if (msg?.type === "daily-lookup-visit") record(msg.word,msg.project,msg.country);
            if (msg?.type === "daily-close") view.close();
            if (msg?.type === "daily-selection-query") selectionQuery(msg.word);
            if (msg?.type === "daily-atlas-picture" && msg.url === frame.src) showAtlasPicture(msg);
            if (msg?.type === "daily-image-preview" && msg.url === frame.src) {
                if (!msg.src || frame.classList.contains("lookup-frame-expanded")) hideImagePreview();
                else if (typeof msg.src === "string" && /^(?:file|https?):/i.test(msg.src) && msg.rect) {
                    const box = frame.getBoundingClientRect(), {left,right,top,bottom} = msg.rect;
                    previewImage(msg.src,{left:box.left+frame.clientLeft+left,right:box.left+frame.clientLeft+right,
                        top:box.top+frame.clientTop+top,bottom:box.top+frame.clientTop+bottom},msg.masked === true);
                }
            }
            if (msg?.type === "daily-definition-dialog" && msg.url === frame.src)
                expandFrame(msg.open === true);
            if (msg?.type === "daily-definition-height" && msg.url === frame.src && !frame.classList.contains("lookup-frame-expanded") && Number.isFinite(msg.height) && msg.height > 0)
                frame.style.height = Math.ceil(msg.height)+"px";
            if (msg?.type === "daily-lookup" && typeof msg.word === "string") open(msg.word, msg.project,{global:msg.global === true});
            if (msg?.type === "daily-country" && typeof msg.word === "string" && /^[\w-]+$/.test(msg.id)) {
                const country = {id:"atlas",word:msg.word,href:"meridian-atlas/index.html#country/" + msg.id};
                open(msg.word,"atlas",{selected:country});
            }
        });
    }
    function combinedDetail(item) {
        return item.id === "games" || item.id === "examples";
    }
    function preloadDetail(item) {
        const files = ["shared/game-library.js",
            dailyWords.gameCatalogueFile(item.word)];
        if (item.id === "games") {
            files.push(dailyWords.gameDefinitionFile(item.word));
            dailyWords.prepareSources?.(item.word);
        }
        else files.push("shared/example-word.js",...dailyWords.exampleWordFiles(item.word));
        return Promise.all(files.map(scriptAt));
    }
    function detailURL(item) {
        const url = new URL(item.href || "games/gta-vi/index.html", base);
        if (item.id === "gta") url.hash = "entry=" + encodeURIComponent(item.word);
        url.searchParams.set("view","definition");
        url.searchParams.set("layout","page");
        return url;
    }
    function savedCountryDetail(saved) {
        if (saved?.id === "atlas" && typeof saved.country === "string" && /^[\w-]+$/.test(saved.country))
            return {id:"atlas",word:saved.word,href:"meridian-atlas/index.html#country/"+saved.country};
    }
    function prepareKnownDetail(item) {
        if (!item || typeof item.word !== "string") return;
        if (combinedDetail(item)) {
            preloadDetail(item).catch(()=>{ /* Retry when presenting the selected word. */ });
        } else if (item.id === "gta" || typeof item.href === "string") {
            let url;
            try { url = detailURL(item); } catch { return; }
            if (url.protocol === base.protocol && url.origin === base.origin && url.pathname.startsWith(base.pathname) &&
                frame.src !== url.href) replaceFrame(url.href,true);
        }
    }
    function detail(item) {
        expandFrame(false);
        reading?.abort();
        setPlaceholder("loading","正在加载词条…");
        view.save(input.value.trim(),activeScope,item);
        combined.hidden = !combinedDetail(item);
        frame.hidden = !combined.hidden;
        if (!combined.hidden) {
            const examples = item.id === "examples";
            const surface = node("div");
            combined.replaceChildren(surface);
            combined.setAttribute("aria-busy","true");
            const controller = reading = new AbortController();
            preloadDetail(item)
                .then(()=>{
                    if (controller.signal.aborted) return;
                    return examples ? exampleWord.render(surface,item,base,controller.signal) :
                        mergedGameWord.render(surface,item,scriptAt,base,controller.signal);
                })
                .catch(()=>{ if (!controller.signal.aborted) {
                    const retry = node("button","重新读取词条");
                    retry.onclick=()=>detail(item); surface.replaceChildren(retry);
                }}).finally(()=>{ if (!controller.signal.aborted) combined.removeAttribute("aria-busy"); });
        } else {
            const url = detailURL(item);
            if (frame.src !== url.href) {
                replaceFrame(url.href);
            }
            frame.dataset.project = item.id;
            frame.hidden = false;
        }
        for (const button of candidates.querySelectorAll("button[data-id]"))
            button.setAttribute("aria-pressed", String(button.dataset.id === item.id && button.dataset.word === item.word));
    }
    function openResult(item, addStop = true) {
        window.scrollTo({top:0,behavior:"instant"});
        detail(item);
        remember(item, addStop);
    }
    const {examplesPreference,ratingPreference,countPreference,currentRandomGroup,savedItem,randomSuggestions,saveGroup} =
        createRandomSuggestions(searchIndex,currentRequest,isOpen);
    async function search(value, options = {}) {
        expandFrame(false);
        const current = ++requestId;
        view.save(value,activeScope,options.historyEntry || options.selected);
        previewItem = null;
        reading?.abort(); candidates.replaceChildren(); frame.hidden = true; combined.hidden = true;
        setPlaceholder("loading","正在查询…");
        searchStatus.textContent = "正在查询…";
        try {
            const saved = options.historyEntry;
            const country = savedCountryDetail(saved);
            const indexSearch = value ? matches(value,activeScope,options.selected?.id || saved?.id || options.preferred,current)
                : randomSuggestions(activeScope,options,current);
            prepareKnownDetail(options.selected || country || saved || options.randomSelection);
            let indexFailed = false;
            const hits = value ? await indexSearch
                    .catch(() => { indexFailed = true; return []; })
                : (await indexSearch).map(item=>({item,rank:0}));
            if (current !== requestId || !isOpen()) return;
            // Persist the draw order even when the visible list is sorted by frequency.
            const suggestions = value ? [] : hits.map(({item:{id,word,position}})=>({id,word,position}));
            if (!value) hits.splice(countPreference.value);
            if (!value && ratingPreference.value) hits.sort((a,b)=>(b.item.rating || 0) - (a.item.rating || 0));
            searchStatus.textContent = indexFailed ? "本地索引读取失败。" : !value ? "随机候选 · " + hits.length + " 个词" : hits.length ? (hits.length > 24 ? "显示最接近的 24 个候选" : hits.length + " 个候选")
                : (activeScope === "gta" ? "GTA VI 文本词典没有匹配的词条。" : "没有匹配的词条。");
            if (!value) {
                const refresh = node("button","刷新");
                refresh.type = "button";
                refresh.setAttribute("aria-label","刷新随机候选");
                refresh.onclick = () => {
                    candidates.parentElement.scrollTo({top:0,behavior:"instant"});
                    search("", {refresh:true});
                };
                searchStatus.append(" ",refresh);
            }
            function showRandom(item, restored) {
                previewItem = item;
                const group = {selected:{id:item.id,word:item.word,href:item.href},suggestions};
                saveGroup(activeScope,group);
                saveRandom({scope:activeScope,...group});
                if (restored) { detail(item); updateHistory(); }
                else openResult(item);
            }
            renderMatches(candidates,hits.slice(0,24),item => {
                if (item.external) return dailyWords.translationLink(item.word);
                const btn = node("button");
                labelCandidate(btn,item);
                btn.dataset.id = item.id; btn.dataset.word = item.word;
                if (combinedDetail(item)) {
                    btn.addEventListener("pointerdown",event=>{
                        if (event.button === 0) preloadDetail(item).catch(()=>{ /* Retry on selection. */ });
                    });
                }
                btn.onclick = () => {
                    if (!value) { showRandom(item, false); return; }
                    previewItem = item;
                    openResult(item);
                };
                return btn;
            },value);
            if (!value) {
                const previous = !options.refresh && (currentRandomGroup(activeScope)?.selected || options.randomSelection);
                const item = savedItem(hits.map(hit=>hit.item),previous,activeScope) || hits[0]?.item;
                if (item) showRandom(item, options.restored);
                else setPlaceholder("empty","当前范围没有可展示的词条。");
                return;
            }
            let selected = options.selected;
            if (saved) {
                selected = country || savedItem(hits.map(hit=>hit.item),saved,activeScope);
                if (!selected && !indexFailed) searchStatus.textContent = "词库中已找不到这条词条。";
            } else if (!selected && value && options.commit && hits.length && (options.first || !hits[0].rank)) {
                selected = hits[0].item;
            }
            if (selected) {
                previewItem = selected;
                if (options.recorded || options.restored) detail(selected);
                else openResult(selected, !saved || options.commit === true);
            } else {
                if (indexFailed) setPlaceholder("error","本地索引读取失败。");
                else if (hits.length) setPlaceholder("select","请选择候选词条查看释义。");
                else setPlaceholder("empty","没有匹配的词条。");
            }
        } catch {
            if (current !== requestId) return;
            searchStatus.textContent = "索引读取失败，请重新输入查询。";
            setPlaceholder("error",searchStatus.textContent);
        }
    }
    function open(value, project, {global = false, selected, keepQuery = false, restored = false, suggestions, randomSelection, historyEntry} = {}) {
        document.querySelector("dialog.daily-atlas-photo:modal")?.close();
        if (embedded) { parent.postMessage({type:"daily-lookup", word:value, project, global}, "*"); return; }
        if (!restored) saveRandom(null);
        if (!input) buildLookup();
        cancelAnimationFrame(searchFrame);
        if (!isOpen()) view.show();
        activeScope = global || project === "games" ? "" : project && Object.hasOwn(wordProjects, project) ? project : localScope;
        input.value = value.trim().slice(0,180);
        if (selected && !restored) remember(selected,true);
        else updateHistory();
        search(input.value, {commit:!keepQuery, first:!!project, preferred:project,
            selected, recorded:!!selected, suggestions, randomSelection, restored, historyEntry});
        if (!browseOnOpen) {
            input.focus({preventScroll:true});
            input.select();
        }
    }

    if (page) {
        const {form,field,submit,gear}=bar.lookupToolbar || lookupToolbar(bar,base,browseOnOpen);
        form.classList.toggle("daily-search-touch",browseOnOpen);
        const saved = history.state?.dailyRandomLookup;
        function enter() { open(field.value.trim(),null,{global:true,keepQuery:true}); }
        function restore(state,random,params) {
            const word = params?.get("lookup")?.trim();
            if (!state && word) {
                const id = params.get("project");
                open(word,null,{global:true,historyEntry:Object.hasOwn(wordProjects,id) ? {id,word} : undefined});
                return;
            }
            const scope = state?.scope || random?.scope;
            open(state?.query || "",scope,{global:!scope,keepQuery:true,restored:true,historyEntry:state?.entry,
                suggestions:random?.suggestions,randomSelection:random?.selected});
        }
        const settings = node("dialog");
        settings.className = "lookup-settings-dialog";
        const heading = node("h2","查词设置");
        heading.id = "lookup-settings-title";
        settings.setAttribute("aria-labelledby",heading.id);
        const close = node("button","×");
        close.type = "button";
        close.setAttribute("aria-label","关闭查词设置");
        close.onclick = () => settings.close();
        const clear = node("button","清空查词历史");
        clear.type = "button";
        clear.className = "lookup-clear-history";
        clear.onclick = () => {
            clearLookupHistory();
            clear.disabled = true;
            clear.textContent = "查词历史已清空";
        };
        gear.onclick = () => {
            loadRecent();
            clear.disabled = !recent.size;
            clear.textContent = "清空查词历史";
            dailyWords.showModal(settings);
        };
        window.addEventListener("storage",event => {
            if (event.key !== historyKey && event.key !== null) return;
            if (event.newValue === null) clearTrail();
            loadRecent();
            clear.disabled = !recent.size;
            clear.textContent = "清空查词历史";
            if (input) updateHistory();
        });
        settings.append(heading,close);
        function addPreference(text, preference, onChange) {
            const label = node("label");
            const control = node(preference.choices ? "select" : "input");
            if (preference.choices) {
                for (const count of preference.choices) control.add(new Option(count + " 个",String(count)));
                label.append(text,control);
            } else {
                control.type = "checkbox";
                if (preference === dailyDarkMode) control.setAttribute("role","switch");
                label.append(control,text);
            }
            settings.append(label);
            function display(value) {
                if (preference.choices) control.value = String(value);
                else control.checked = value;
            }
            display(preference.value);
            control.onchange = () => preference.set(preference.choices ? control.value : control.checked);
            preference.onChange(value => {
                display(value);
                onChange?.();
            });
        }
        function refreshRandom() {
            if (isOpen() && input && !input.value.trim()) search("", {restored:true});
        }
        addPreference("暗黑模式",dailyDarkMode);
        addPreference("随机候选数量",countPreference,refreshRandom);
        addPreference("随机候选按星数降序排列",ratingPreference,refreshRandom);
        addPreference("随机候选包含例句用词",examplesPreference,refreshRandom);
        settings.append(clear);
        document.body.append(settings);
        bar.lookupToolbar?.disconnect();
        view.bind(form,field,submit,enter,restore,submitQuery);
        if (saved && page.hidden) restore(null,saved);
        if (page.hidden && bar.lookupToolbar?.enter) enter();
        if (bar.lookupToolbar?.settings) gear.click();
    }
    if (embedded && new URLSearchParams(location.search).get("layout") === "page") {
        const url = location.href;
        let expanded = false;
        new MutationObserver(() => {
            const open = !!document.querySelector("dialog:modal");
            if (open === expanded) return;
            expanded = open;
            parent.postMessage({type:"daily-definition-dialog",url,open},"*");
        }).observe(document.body,{subtree:true,attributes:true,attributeFilter:["open"]});
        new ResizeObserver(() => {
            parent.postMessage({type:"daily-definition-height",url,height:document.body.getBoundingClientRect().height},"*");
        }).observe(document.body);
    }
    if (embedded) document.addEventListener("click",event=>{
        const link=event.target.closest("a[data-lookup-country]");
        if (!link) return;
        event.preventDefault();
        parent.postMessage({type:"daily-country",id:link.dataset.lookupCountry,word:link.dataset.lookupWord},"*");
    });
    const selectionQuery = bar?.lookupToolbar?.selectionQuery || bindLookupSelection({node,base,selectionPanel,embedded,open});
    document.addEventListener("click", event => {
        const anchor = event.target.closest("a[data-lookup-project], a[data-word][data-meaning]");
        if (!anchor) return;
        event.preventDefault();
        const word = anchor.dataset.lookupWord || anchor.dataset.word;
        const spelling = dailyWords.spelling(word);
        const links = Object.hasOwn(inlineWordLinks,spelling) ? inlineWordLinks[spelling] : [];
        const project = anchor.dataset.lookupProject || links.find(([,href]) => new URL(href,base).href === anchor.href)?.[0];
        open(word,project);
    });
    if (embedded) document.addEventListener("keydown", event => {
        if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog:modal")) {
            event.preventDefault(); parent.postMessage({type:"daily-close"}, "*");
        }
    });
    return {record,previewImage,presentAtlasPicture};
})();
