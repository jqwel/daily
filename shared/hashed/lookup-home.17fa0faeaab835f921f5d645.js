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

(()=>{
// 首页只绑定页眉和选区。保留原输入节点，脚本到达前的输入也交给共享查词页。
const bar=document.querySelector(".daily-bar");
const base=new URL("./",document.baseURI);
const ui=bar.lookupToolbar=lookupToolbar(bar,base,matchMedia("(pointer:coarse)").matches);
const events=new AbortController(), options={signal:events.signal};
const entry=document.currentScript.dataset.src;
let loading;
function request() {
    return loading??=new Promise(resolve=>{
        ui.form.setAttribute("aria-busy","true");
        const script=document.createElement("script");
        script.src=entry;
        script.onload=()=>resolve(true);
        script.onerror=()=>{
            script.remove();
            loading=null;
            ui.field.setCustomValidity("查词资源读取失败，请重试。");
            ui.field.reportValidity();
            ui.field.setCustomValidity("");
            resolve(false);
        };
        document.head.append(script);
    }).finally(()=>ui.form.removeAttribute("aria-busy"));
}
function enter() {
    ui.enter=true;
    request();
}
function restore() {
    if (history.state?.dailyLookupPage || history.state?.dailyRandomLookup ||
        new URLSearchParams(location.hash.slice(1)).has("lookup")) request();
}
ui.disconnect=()=>events.abort();
ui.selectionQuery=bindLookupSelection({node,base,load:request});
ui.field.addEventListener("focus",enter,options);
ui.field.addEventListener("input",enter,options);
ui.form.addEventListener("submit",event=>{event.preventDefault(); enter();},options);
ui.form.addEventListener("pointerenter",request,options);
ui.gear.addEventListener("click",()=>{ui.settings=true; request();},options);
window.addEventListener("popstate",restore,options);
restore();
})();
