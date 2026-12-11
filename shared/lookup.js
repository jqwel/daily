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

const dailyLookup = (() => {
    const base = new URL("../", document.currentScript.src);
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
    async function meaningMatches(query, current) {
        const ranks = new Map();
        const rows = await scriptAt("shared/lookup-meanings.js");
        if (current !== requestId) return ranks;
        for (const row of rows) {
            for (let i=1;i<row.length;i++) {
                if (row[i] === query) { ranks.set(row[0],0); break; }
                if (row[i].includes(query)) ranks.set(row[0],3);
            }
        }
        return ranks;
    }
    function node(tag, text) {
        const el = document.createElement(tag);
        if (text) el.textContent = text;
        return el;
    }
    // One insertion, deletion, substitution or adjacent transposition.
    function near(a, b) {
        if (a.length > b.length) return near(b, a);
        if (b.length - a.length > 1) return false;
        let i = 0;
        while (i < a.length && a[i] === b[i]) i++;
        if (a.length !== b.length) return a.slice(i) === b.slice(i + 1);
        return a.slice(i + 1) === b.slice(i + 1)
            || (a[i] === b[i + 1] && a[i + 1] === b[i] && a.slice(i + 2) === b.slice(i + 2));
    }
    const indexes = new Map();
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
        const items = groups.flatMap(([id,rows])=>{
            const entries = rows.map((row,order)=>lookupItem(id,row,order));
            for (const position of rows.randomExcluded || []) entries[position].randomExcluded = true;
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
    async function matches(value, scope, preferred, current) {
        const spelling = dailyWords.spelling(value).replace(/^[“"‘，。!?（(]+|[”"’。，！？，!?）)]+$/gu, "").trim();
        const query = dailyWords.key(spelling);
        if (!query) return [];
        const [records, meanings] = await Promise.all([index(scope),
            /\p{Script=Han}/u.test(query) && (!scope || isGame(scope) || scope === "games") ? meaningMatches(query,current) : null]);
        if (current !== requestId) return [];
        const hits = [];
        for (const item of records) {
            if (!inScope(item,scope)) continue;
            const {key, aliases} = item;
            const meaningRank = meanings && (isGame(item.id) || item.id === "games") ? meanings.get(item.spelling) : null;
            const rank = item.spelling === spelling || aliases.includes(query) || meaningRank === 0 ? 0 : key.startsWith(query) ? 1 :
                query.length >= 3 && near(query,key) ? 2 : key.includes(query) || aliases.some(a=>a.includes(query))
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
        return hits.map(hit => hit.item.rating ? gameRanks.get(hit.item.id + "/" + hit.rank).pop() : hit);
    }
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
        const files = ["shared/game-library.js","shared/game-word.js","games/fieldbook/lexicon-ui.js",
            dailyWords.gameCatalogueFile(item.word)];
        if (item.id === "games") files.push(dailyWords.gameDefinitionFile(item.word));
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
    function savedItem(rows, ref, scope) {
        if (typeof ref?.word !== "string") return;
        const spelling = dailyWords.spelling(ref.word);
        const id = scope ? ref.id : globalId(ref.id);
        return rows.find(item => item.spelling === spelling && (item.id === id ||
            (!scope && id === "examples" && item.id === "games"))) ||
            rows.find(item => item.id === id && item.aliases.includes(dailyWords.key(ref.word)));
    }
    const countPreference = randomPreference("count",12,[6,8,12,16,24]);
    async function randomSuggestions(scope, options, current) {
        const rows = (await index(scope)).filter(item => !item.randomExcluded && inScope(item,scope)
            && (examplesPreference.value || item.id !== "examples"));
        if (current !== requestId || !isOpen()) return [];
        const group = currentRandomGroup(scope);
        const previous = group?.suggestions || options.suggestions || [];
        const saved = [...new Set(previous.map(ref => savedItem(rows,ref,scope)).filter(Boolean))];
        // Older saved searches kept just the open word. Keep it first in the new group.
        const first = options.refresh ? null : savedItem(rows,options.randomSelection,scope);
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
            const suggestions = value ? [] : hits.map(({item:{id,word}})=>({id,word}));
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
                const key = randomKey(activeScope);
                randomGroups.set(key,group);
                try { localStorage.setItem(key,JSON.stringify(group)); } catch { /* Keep the selection for this page. */ }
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
        const saved = history.state?.dailyRandomLookup;
        function enter() { open(field.value,null,{global:true,keepQuery:true}); }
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
        bar.append(gear);
        view.bind(form,field,submit,enter,restore,submitQuery);
        if (saved && page.hidden) restore(null,saved);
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
    let selectionDialog;
    function selectionQuery(word) {
        if (typeof word !== "string" || !word.trim() || word.length > 180) return;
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
