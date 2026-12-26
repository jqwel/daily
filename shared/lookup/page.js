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
