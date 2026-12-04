"use strict";

const dailyWords = (() => {
    const root = typeof document === "undefined" ? null : new URL("../", document.currentScript.src);
    const resources = new Map();
    function load(path) {
        if (!resources.has(path)) {
            const url = new URL(path,root).href;
            const existing = [...document.scripts].find(s=>s.src===url);
            if (existing) return Promise.resolve(existing.records);
            resources.set(path,new Promise((resolve,reject)=>{
                const script = document.createElement("script");
                script.src = url;
                script.onload = ()=>{ resolve(script.records); script.remove(); };
                script.onerror = ()=>{ resources.delete(path); script.remove(); reject(Error("数据读取失败")); };
                document.head.append(script);
            }));
        }
        return resources.get(path);
    }
    function isMobileDevice() {
        // iPadOS 请求桌面网站时会使用 Mac 标识，触点数可区分 iPad 与 Mac。
        const desktopIPad = navigator.maxTouchPoints > 1 && (navigator.platform === "MacIntel" || /Macintosh/.test(navigator.userAgent));
        return desktopIPad || navigator.userAgentData?.mobile || navigator.userAgentData?.platform === "Android"
            || /Mobi|Tablet|Android|iPhone|iPad|iPod/i.test(navigator.userAgent);
    }
    function translationLink(query) {
        const encoded = encodeURIComponent(query.trim()).replaceAll("'", "%27");
        const link = document.createElement("a");
        link.textContent = "百度翻译 ↗";
        link.className = "lookup-translation";
        link.href = isMobileDevice()
            ? "https://fanyi.baidu.com/m/trans?from=en&to=zh&query=" + encoded
            : "https://fanyi.baidu.com/mtpe-individual/transText?query=" + encoded + "&lang=en2zh";
        link.target = "dailyBaiduTranslation";
        link.referrerPolicy = "no-referrer";
        link.setAttribute("aria-label","在百度翻译标签页查询 " + query);
        return link;
    }
    function entryActions(word,project) {
        const actions = document.createElement("span");
        actions.className = "word-actions";
        actions.append(translationLink(word));
        review(actions,word,project);
        return actions;
    }
    const localReview = typeof document !== "undefined" && document.querySelector('meta[name="daily-local-review"][content="enabled"]');
    // 本地待校对清单接口，见 ../README.md#本地词条校对
    const reviewPath = "/api/word-revisions";
    let pendingReviewList;
    const reviewUpdates = localReview && typeof BroadcastChannel === "function" ? new BroadcastChannel("daily.word-revisions") : null;
    function refreshReviewWord(key) {
        pendingReviewList = null;
        for (const button of document.querySelectorAll("button[data-review-word]")) {
            if (button.dataset.reviewWord === key) button.dispatchEvent(new Event("reviewchange"));
        }
    }
    reviewUpdates?.addEventListener("message",event=>refreshReviewWord(event.data));
    function reviewList() {
        // Entries rendered together share a read. Reopening an entry reads the file again.
        if (pendingReviewList) return pendingReviewList;
        const read = fetch(reviewPath)
            .then(response=>{
                if (!response.ok) throw Error("读取清单失败");
                return response.json();
            })
            .then(({words})=>new Set(words))
            .finally(()=>{ if (pendingReviewList === read) pendingReviewList = null; });
        pendingReviewList = read;
        return read;
    }
    function review(container,word,project) {
        if (!localReview) {
            const lookup = new URL("https://jqwel.github.io/daily/");
            const params = new URLSearchParams({lookup:word});
            if (project) params.set("project",project);
            lookup.hash = params.toString();
            const url = new URL("https://github.com/jqwel/daily/issues/new");
            url.searchParams.set("title","词条校对 · "+word);
            url.searchParams.set("body","待校对词条：`"+word+"`\n来源页面："+document.title+"\n\n[在全站查词中查看]("+lookup.href+")\n\n补充说明：\n");
            const link = document.createElement("a");
            link.className = "word-review-button";
            link.textContent = "提 Issue ↗";
            link.title = "在 GitHub 新标签页反馈词条 "+word;
            link.href = url.href;
            link.target = "_blank";
            link.rel = "noopener noreferrer";
            container.append(link);
            return;
        }
        const button = document.createElement("button");
        button.type = "button";
        button.className = "word-review-button";
        button.dataset.reviewWord = spelling(word);
        let latestRead, saving = false;
        async function checkStatus() {
            if (saving) return;
            button.disabled = true;
            const read = latestRead = reviewList();
            try {
                const listed = (await read).has(button.dataset.reviewWord);
                if (read !== latestRead) return;
                button.textContent = listed ? "取消待校对" : "加入待校对";
                button.title = listed ? "将 "+word+" 移出本地待校对清单" : "将 "+word+" 加入本地待校对清单";
                button.disabled = false;
                button.onclick = ()=>submit(!listed);
            } catch {
                if (read !== latestRead) return;
                button.textContent = "重试读取清单";
                button.removeAttribute("title");
                button.disabled = false;
                button.onclick = checkStatus;
            }
        }
        async function submit(adding) {
            saving = true;
            button.disabled = true;
            button.textContent = adding ? "正在加入…" : "正在取消…";
            try {
                const response = await fetch(reviewPath,{
                    method:adding ? "POST" : "DELETE",headers:{"Content-Type":"application/json"},body:JSON.stringify({word})
                });
                if (!response.ok) throw Error("保存失败");
                const result = await response.json();
                if (!result.saved) throw Error("保存失败");
            } catch {
                button.disabled = false;
                button.textContent = adding ? "重试加入待校对" : "重试取消待校对";
                return;
            } finally {
                saving = false;
            }
            refreshReviewWord(button.dataset.reviewWord);
            reviewUpdates?.postMessage(button.dataset.reviewWord);
        }
        button.addEventListener("reviewchange",checkStatus);
        container.append(button);
        checkStatus();
    }
    function spelling(text) {
        if (/^[a-z]+$/.test(text)) return text;
        return text.normalize("NFKC").toLowerCase()
            .replace(/[’‘]/g, "'").replace(/[‐‑]/g, "-").trim().replace(/\s+/g, " ");
    }
    function keyFromSpelling(normalized) {
        return /[^\x00-\x7f]/.test(normalized) ? normalized.normalize("NFKD").replace(/\p{M}/gu, "") : normalized;
    }
    function key(text) { return keyFromSpelling(spelling(text)); }
    function sentenceText(text) { return text.normalize("NFC").trim().replace(/\s+/gu," "); }
    function gameBucket(word) {
        let bucket = 0;
        for (const ch of spelling(word)) bucket = (31 * bucket + ch.codePointAt(0)) % 256;
        return bucket;
    }
    function catalogueBucket(word) { return gameBucket(word) % 32; }
    function gameOwner(id) { return id === "missions" ? "gta" : id; }
    function destinations({exact,patterns,prefixes},normalized) {
        if (!Object.hasOwn(exact,normalized)) return [];
        const value = exact[normalized];
        const pattern = typeof value === "number" ? patterns[value] : value;
        const suffix = encodeURIComponent(normalized);
        return pattern.map(owner=>Array.isArray(owner) ? owner : [owner,prefixes[owner]+suffix]);
    }
    function links(word, project, {groupByProject = false} = {}) {
        const nav = document.createElement("span");
        nav.hidden = true;
        function populate() {
            load("shared/word-links.js").then(data=>{
                nav.replaceChildren();
                fillLinks(nav,word,project,groupByProject,data);
                if (!nav.childElementCount) { nav.remove(); return; }
                nav.className = "same-words";
                nav.hidden = false;
            },()=>{
                const retry = document.createElement("button");
                retry.type = "button";
                retry.textContent = "重试加载关联词条";
                retry.onclick = populate;
                nav.replaceChildren(retry);
                nav.hidden = false;
            });
        }
        populate();
        return nav;
    }
    function fillLinks(nav,word,project,groupByProject,data) {
        const normalized = spelling(word);
        function link(id,target,href,label) {
            const a = document.createElement("a");
            a.href = new URL(href,root).href;
            a.dataset.lookupProject = id;
            a.dataset.lookupWord = target;
            a.textContent = label;
            return a;
        }
        const exact = new Map();
        for (const [owner,href] of destinations(data,normalized)) {
            const id = !Object.hasOwn(gameWordProjects,project) && Object.hasOwn(gameWordProjects,owner) ? "games" : owner;
            if (id!==project && !exact.has(id)) exact.set(id,link(id,word,href,wordProjects[id]));
        }
        function group(label,links) {
            if (!links.length) return;
            const line = document.createElement("span");
            line.className = "word-link-group";
            if (groupByProject) {
                const heading = document.createElement("span");
                heading.className = "word-link-label";
                heading.textContent = label;
                line.append(heading,...links);
            } else {
                line.append(label+" · ");
                for (const [i,a] of links.entries()) { if (i) line.append(" / "); line.append(a); }
            }
            nav.append(line);
        }
        group("同词速查",[...exact.values()]);
        const game = project==="games" || Object.hasOwn(gameWordProjects,project);
        const parts = Object.hasOwn(data.phrases,normalized) ? data.phrases[normalized] : [];
        const related = parts.filter(([id])=>game ? id!=="games" : id==="games");
        if (groupByProject) {
            const owners = new Map();
            for (const [id,target,href] of related) {
                if (!owners.has(id)) owners.set(id,[]);
                owners.get(id).push(link(id,target,href,target));
            }
            for (const [id,anchors] of owners) group("关联词条 · "+wordProjects[id],anchors);
        } else group("关联词条",related.map(([id,target,href])=>link(id,target,href,target+" · "+wordProjects[id])));
    }
    function pick(rows, previous) {
        if (rows.length < 2) return rows[0];
        const index = rows.indexOf(previous);
        const slot = Math.floor(Math.random() * (rows.length - Number(index >= 0)));
        return rows[index >= 0 && slot >= index ? slot + 1 : slot];
    }
    function question(id, pool, restore = true, snapshot = history.state?.dailyQuestion) {
        const saved = restore && snapshot;
        if (saved?.id === id && Array.isArray(saved.choices) && saved.choices.includes(id)
            && saved.choices.length === Math.min(4, pool.length) && new Set(saved.choices).size === saved.choices.length
            && (saved.answer === null || saved.choices.includes(saved.answer))
            && saved.choices.every(w => pool.includes(w))) { remember(saved); return saved; }
        const others = pool.filter(w => w !== id);
        const choices = [id];
        while (choices.length < 4 && others.length) choices.push(others.splice(Math.floor(Math.random() * others.length), 1)[0]);
        for (let i = choices.length - 1; i > 0; --i) {
            const j = Math.floor(Math.random() * (i + 1));
            [choices[i], choices[j]] = [choices[j], choices[i]];
        }
        const state = {id, choices, answer: null};
        remember(state);
        return state;
    }
    function remember(state) {
        history.replaceState({...history.state, dailyQuestion: state}, "");
    }
    const backdropListeners = new WeakSet();
    const readers = [];
    // A project can open one entry from another. Keep both pages mounted for the return trip.
    function showReader(panel) {
        const previous = readers.at(-1);
        const origin = {panel,focus:document.activeElement,scroll:window.scrollY};
        if (previous) previous.panel.classList.remove("daily-reader-current");
        readers.push(origin);
        panel.classList.add("daily-reader-page","daily-reader-current");
        panel.show();
        window.scrollTo(0,0);
        const escape = event => {
            if (event.key !== "Escape" || event.isComposing || readers.at(-1) !== origin ||
                document.body.classList.contains("lookup-page-open") || document.querySelector("dialog:modal")) return;
            event.preventDefault();
            if (panel.dispatchEvent(new Event("cancel",{cancelable:true}))) panel.close();
        };
        document.addEventListener("keydown",escape);
        panel.addEventListener("close",() => {
            document.removeEventListener("keydown",escape);
            const top = readers.at(-1) === origin;
            readers.splice(readers.indexOf(origin),1);
            panel.classList.remove("daily-reader-current");
            if (!top) return;
            readers.at(-1)?.panel.classList.add("daily-reader-current");
            if (origin.focus?.isConnected) origin.focus.focus({preventScroll:true});
            window.scrollTo(0,origin.scroll);
        },{once:true});
    }
    function showModal(dialog) {
        if (dialog.classList.contains("daily-atlas-photo")) {
            const style = document.body.style;
            style.setProperty("--daily-photo-page-width",document.body.getBoundingClientRect().width+"px");
            dialog.addEventListener("close",() => {
                if (!document.querySelector(".daily-atlas-photo:modal")) style.removeProperty("--daily-photo-page-width");
            },{once:true});
        }
        dialog.setAttribute("closedby", "any");
        if (!("closedBy" in dialog) && !backdropListeners.has(dialog)) {
            backdropListeners.add(dialog);
            let pressed = false;
            function outside(event) {
                if (event.target !== dialog) return false;
                const box = dialog.getBoundingClientRect();
                return event.clientX < box.left || event.clientX >= box.right ||
                    event.clientY < box.top || event.clientY >= box.bottom;
            }
            dialog.addEventListener("pointerdown", e => { pressed = e.button === 0 && outside(e); });
            dialog.addEventListener("pointercancel", () => { pressed = false; });
            dialog.addEventListener("click", e => {
                if (pressed && outside(e) && dialog.dispatchEvent(new Event("cancel", {cancelable:true}))) dialog.close();
                pressed = false;
            });
        }
        dialog.showModal();
    }
    // Tie equal occurrence counts at their midrank before scaling to tenths of a star.
    function frequencyScale(counts) {
        const histogram = new Map();
        for (const count of counts) {
            histogram.set(count, (histogram.get(count) || 0) + 1);
        }
        const ranks = new Map();
        let offset = 0;
        for (const count of [...histogram.keys()].sort((a,b) => a-b)) {
            const size = histogram.get(count);
            ranks.set(count, offset + (size - 1) / 2);
            offset += size;
        }
        const values = [...ranks.values()], low = values[0], high = values.at(-1);
        return count => {
            const rank = ranks.get(count);
            return high === low ? 50 : 1 + Math.round(49 * (rank - low) / (high - low));
        };
    }
    function frequencyBadge(tenths, occurrences) {
        const el = document.createElement("span");
        el.className = "daily-frequency";
        const rating = (tenths / 10).toFixed(1);
        el.title = "游戏文本出现频率 " + rating + " / 5，出现 " + occurrences.toLocaleString("zh-CN") + " 次";
        el.setAttribute("aria-label", el.title);
        el.setAttribute("role","img");
        for (let star = 0; star < 5; star++) {
            const shape = document.createElement("i");
            shape.setAttribute("aria-hidden","true");
            shape.style.setProperty("--star-fill", Math.max(0, Math.min(10, tenths - star * 10)) * 10 + "%");
            el.append(shape);
        }
        return el;
    }
    return {root,load,isMobileDevice,translationLink,entryActions,key,keyFromSpelling, spelling, sentenceText, gameBucket, catalogueBucket, gameOwner, destinations, links, pick, question, remember, frequencyScale, frequencyBadge, showModal,showReader};
})();

if (typeof module !== "undefined" && module.exports) {
    module.exports.spelling = dailyWords.spelling;
    module.exports.sentenceText = dailyWords.sentenceText;
}
