"use strict";

(() => {
    const catalogue = document.querySelector("#catalogue"), shelf = document.querySelector("#shelf");
    const reader = document.querySelector("#entry-panel"), quizPanel = document.querySelector("#quiz-panel");
    const scope = document.body.dataset.lexiconScope;
    const frontScript = document.getElementById("book-front");
    const sourceReadingKey = "daily.gameSourceReading:"+location.pathname;
    let savedSourceReading;
    if (!document.documentElement.classList.contains("lookup-restoring") &&
        performance.getEntriesByType("navigation")[0]?.type === "reload") {
        try { savedSourceReading = JSON.parse(sessionStorage.getItem(sourceReadingKey)); }
        catch { /* Reading position is optional. */ }
    }
    window.addEventListener("pagehide",()=>{
        if (reader.hidden || document.body.classList.contains("lookup-page-open")) return;
        const sources = reader.querySelector(".game-sources");
        const reading = window.scrollY > 0 && sources?.querySelector(".game-quotation") &&
            sources.getBoundingClientRect().top < window.innerHeight;
        try {
            sessionStorage.setItem(sourceReadingKey,JSON.stringify(reading ? {hash:location.hash,top:window.scrollY} : null));
        } catch { /* Reading position is optional. */ }
    });
    if (document.documentElement.classList.contains("game-book-restoring"))
        catalogue.dataset.routePending = "";
    let front,book,browseIndex;
    let operation = 0;
    const notice = el("p",null,"book-load-status");
    notice.setAttribute("role","status");
    notice.hidden = true;
    catalogue.prepend(notice);
    function showLoading() {
        notice.textContent = "正在加载词条…";
        notice.hidden = false;
    }
    function afterLoad(read,action) {
        const current = ++operation;
        notice.hidden = true;
        if (!read) { action(); return; }
        showLoading();
        read(()=>operation===current).then(result=>{
            if (operation !== current) return;
            notice.hidden = true;
            action(result);
        },()=>{
            if (operation === current) notice.replaceChildren(button("重新加载词条",()=>afterLoad(read,action)));
        });
    }
    const channels = {
        gta:["对白","界面","游戏内社交","说话人名称"],"cyberpunk-2077":["游戏字幕","官方配点器"],
        "the-sims":["其他四代文本","资料片关联文本"],"disco-elysium":["游戏对白","说话人及技能"],
        "date-everything":["对白与叙述","玩家选项"]
    };
    let view = new AbortController();
    const pageSizes = [10, 20, 35, 50, 100];
    const reading = ipa => ipa.split(", ").map(v => "/" + v + "/").join(" · ");
    function el(tag, text, cls) {
        const node = document.createElement(tag);
        if (text != null) node.textContent = text;
        if (cls) node.className = cls;
        return node;
    }
    function button(text, click) {
        const result = el("button", text);
        result.type = "button";
        result.className = "text-button";
        result.addEventListener("click", click);
        return result;
    }
    function anchor(text, href) {
        const result = el("a", text);
        result.href = href;
        if (/^https?:/.test(href)) {
            result.target = "_blank";
            result.rel = "noopener noreferrer";
        }
        return result;
    }
    function overlayLink(word, text, project = scope) {
        const a = anchor(text, "#entry=" + encodeURIComponent(word));
        a.dataset.lookupWord = word;
        a.dataset.lookupProject = project;
        return a;
    }
    function recordEntry(item) {
        dailyLookup.record(item.word, scope === "games" ? scope : item.members[0].id);
    }
    function save(patch) {
        history.replaceState({...history.state, ...patch}, "");
    }
    function go(key, word, replace = false) {
        const hash = key ? "#" + key + "=" + encodeURIComponent(word) : "#";
        if (location.hash !== hash) {
            const state = {...history.state,dailyQuestion:null};
            if (replace) history.replaceState(state,"",hash);
            else history.pushState(state,"",hash);
        }
        render();
        window.scrollTo(0, 0);
    }
    function browse() {
        const toolbar = el("div",null,"filters lex-filters"), label = el("label","搜索"), input = el("input");
        input.type = "search"; input.placeholder = "英文、中文或搭配"; input.autocomplete = "off";
        const state = {query:"",scene:"",type:"",channel:"",page:0,...history.state?.bookFilters};
        if (!pageSizes.includes(state.pageSize)) state.pageSize = 35;
        if (!Number.isSafeInteger(state.page) || state.page < 0) state.page = 0;
        if (location.hash === "#scenes" && !state.scene) state.scene = "场景选录";
        if (state.scene === "全部词条") state.scene = "";
        const status = el("p"), bar = el("div",null,"lex-bar"), list = el("div");
        status.setAttribute("role","status"); bar.append(status);
        const top = el("nav",null,"lex-pages"), bottom = el("nav",null,"lex-pages");
        top.setAttribute("aria-label","词条列表顶部分页");
        bottom.setAttribute("aria-label","词条列表底部分页");
        top.tabIndex = -1;
        bar.append(top);
        let timer;
        view.signal.addEventListener("abort",()=>clearTimeout(timer),{once:true});
        input.value = state.query; label.append(input); toolbar.append(label);
        if (location.hash.startsWith("#scene/")) {
            const sceneRoute = location.hash.slice(7);
            state.scene = Object.hasOwn(front.sceneRoutes,sceneRoute) ? front.sceneRoutes[sceneRoute] : "";
        }
        function filter(caption, field, options) {
            const label = el("label",caption), select = el("select");
            select.setAttribute("aria-label",caption);
            for (const [value,name] of options) select.add(new Option(name,value));
            select.value = state[field];
            select.onchange = () => {
                if (field==="scene" && (location.hash.startsWith("#scene/") || location.hash==="#scenes"))
                    history.replaceState(history.state,"",location.pathname+location.search);
                state[field]=select.value; state.page=0; update();
            };
            label.append(select); toolbar.append(label);
        }
        filter("场景","scene",[["","全部场景"],["场景选录","场景选录"],...book.scenes.map(name=>[name,name])]);
        if (scope === "games") {
            const titles = gameLibrary.titles;
            filter("作品","channel",[["","全部游戏"],...titles.map(id=>[id,gameWordProjects[id]])]);
        } else if (channels[scope]) filter("出处","channel",[["","所有文本"],...channels[scope].map((name,i)=>[String(1<<i),name])]);
        filter("词条","type",[["","全部类型"],["phrase","多词表达"],["register","含语域标记"]]);
        shelf.append(toolbar,bar,list,bottom);
        function update() {
            clearTimeout(timer);
            save({bookFilters:state});
            const snapshot = {...state};
            afterLoad(current=>browseIndex.page(snapshot,current),renderPage);
        }
        function renderPage({rows,length,page,start,end}) {
            const pageSize = state.pageSize, pages = Math.max(1,Math.ceil(length/pageSize));
            if (page !== state.page) { state.page = page; save({bookFilters:state}); }
            status.textContent = length ? "第 " + (start+1).toLocaleString("zh-CN") + "–" + end.toLocaleString("zh-CN")
                + " 条，共 " + length.toLocaleString("zh-CN") + " 个词条" : "0 个词条";
            list.replaceChildren();
            for (const raw of rows) {
                const row = book.listed(raw);
                const {word,ipa,gloss,count}=row;
                list.append(gameLexiconUI.listEntry({key:word,title:word,ipa:reading(ipa),gloss,
                    stars:row.rating ? dailyWords.frequencyBadge(row.rating,count) : el("span"),open:history.state?.expandedTerm===word,
                    select:()=>recordEntry(row),expand:()=>details(row),toggle:open=>{
                        if (open) save({expandedTerm:word});
                        else if (history.state?.expandedTerm===word) save({expandedTerm:null});
                    }}));
            }
            if (!rows.length) {
                list.append(el("p","没有匹配的词条。可以缩短搜索词，或放宽筛选条件。"));
                if (state.query) list.append(overlayLink(state.query,"在例句中查询「"+state.query+"」","examples"));
            }
            bottom.hidden = pages < 2;
            for (const nav of [top,bottom]) {
                nav.replaceChildren();
                if (nav.hidden) continue;
                const label = el("label","每页条数"), size = el("select");
                size.setAttribute("aria-label","每页条数");
                for (const n of pageSizes) size.add(new Option(n + " 条",n));
                size.value = pageSize;
                size.onchange = () => changePage(Math.floor(start / Number(size.value)), Number(size.value));
                label.append(size); nav.append(label);
                if (rows.length) gameLexiconUI.appendPageControls(nav,"",state.page+1,pages,page=>changePage(page-1,pageSize));
            }
        }
        function changePage(page, size) {
            state.page = page;
            state.pageSize = size;
            update();
            top.focus({preventScroll:true});
            bar.scrollIntoView({block:"start"});
        }
        function editQuery(event) {
            clearTimeout(timer);
            const current=++operation;
            notice.hidden = true;
            state.query=input.value.trim(); state.page=0; save({bookFilters:state});
            if (event.isComposing) return;
            if (state.query) timer=setTimeout(()=>{if (operation===current) update();},140);
            else update();
        }
        input.addEventListener("input",editQuery);
        input.addEventListener("compositionend",editQuery);
        input.addEventListener("change",()=>{input.value=state.query;});
        update();
    }

    function details(item,ready,restoreSources) {
        const section = el("div",null,"merged-game-word book-definition");
        const signal = view.signal;
        function load() {
            const request = mergedGameWord.render(section,item,dailyWords.load,dailyWords.root,signal,{restoreSources}).catch(()=>{
                if (!signal.aborted) section.replaceChildren(button("重新读取词条",load));
            });
            if (ready) request.then(ready);
        }
        load();
        return section;
    }
    function definition(item,ready,restoreSources) {
        const nav=el("nav",null,"actions");
        nav.append(button("返回词典",()=>go("","")));
        reader.append(nav,details(item,ready,restoreSources));
    }
    async function quiz(item) {
        const {word} = item, signal = view.signal;
        let sample,words;
        try {
            [sample,words] = await Promise.all([mergedGameWord.quizExample(item),book.wordPool()]);
        } catch {
            if (!signal.aborted) quizPanel.replaceChildren(button("重新读取例句",()=>quiz(item)));
            return;
        }
        if (signal.aborted) return;
        const [english,chinese,credit] = sample;
        const state = dailyWords.question(word,words);
        const prompt = el("p",english.replace(gameLexiconUI.pattern(word),"_____")); prompt.id="question";
        const hint = el("p",chinese);
        const opts=el("div",null,"answers"),feedback=el("div"),actions=el("nav",null,"actions");
        feedback.setAttribute("role","status");
        const explain=overlayLink(word,"查看本题词汇解释"); explain.className="text-button";
        actions.append(explain,button("下一题",()=>random("quiz")),button("返回词典",()=>go("","")));
        quizPanel.append(el("p","例句填空","category"),prompt,hint,el("p",credit,"source"),opts,feedback,actions);
        function show() {
            opts.replaceChildren(); feedback.replaceChildren();
            for (const choice of state.choices) {
                const b = button(choice,()=>{state.answer=choice;dailyWords.remember(state);show();});
                b.className=""; b.lang="en"; b.disabled=state.answer!==null;
                if (b.disabled && choice===word) b.className="right";
                else if (choice===state.answer) b.className="wrong";
                opts.append(b);
            }
            hint.hidden = state.answer!==null;
            if (state.answer!==null) feedback.append(state.answer===word?"答对了。":"答案是 "+word+"。",
                gameLexiconUI.markedText(english,word),el("p",chinese),dailyWords.links(word,scope));
        }
        show();
    }
    function render() {
        const params=new URLSearchParams(location.hash.slice(1)),mode=params.has("quiz")?"quiz":"entry";
        view.abort(); view = new AbortController();
        const key = dailyWords.spelling(params.get(mode)||"");
        if (key) afterLoad(()=>book.find(key,{preloadDefinition:true}),row=>show(mode,row));
        else afterLoad(null,()=>show(mode));
    }
    function show(mode,row) {
        shelf.replaceChildren();reader.replaceChildren();quizPanel.replaceChildren();
        shelf.hidden=!!row;reader.hidden=true;quizPanel.hidden=true;
        delete catalogue.dataset.routePending;
        if (!row) {delete catalogue.dataset.view;browse();return;}
        catalogue.dataset.view=mode;
        showLoading();
        const {signal} = view, current = operation;
        const restoreTop = mode==="entry" && savedSourceReading?.hash===location.hash ? savedSourceReading.top : null;
        savedSourceReading = null;
        const restoreSources = Number.isFinite(restoreTop);
        function ready(panel) {
            if (signal.aborted) return;
            if (current===operation) notice.hidden = true;
            panel.hidden = false;
            if (restoreSources) window.scrollTo({top:restoreTop,behavior:"instant"});
        }
        if (mode==="quiz") quiz(row).then(()=>ready(quizPanel));
        else definition(row,()=>ready(reader),restoreSources);
    }
    function random(mode, replace = false) {
        const previous = history.state?.["last_" + mode] || new URLSearchParams(location.hash.slice(1)).get(mode);
        afterLoad(async()=>{
            const word = dailyWords.pick(await book.wordPool(),previous);
            return word && book.find(dailyWords.spelling(word));
        },item=>{
            if (!item) return;
            if (mode === "entry") recordEntry(item);
            save({["last_" + mode]:item.word});
            go(mode,item.word,replace);
        });
    }
    // Keep existing bookmarks in the unified catalogue, including the bank scene and old question links.
    function restoreGtaBookmark(pool) {
        const params = new URLSearchParams(location.hash.slice(1));
        let mode = "entry", word = params.get("explain");
        if (params.has("question")) { mode="quiz"; word=params.get("question"); }
        const old = location.hash.match(/^#(word|random)\/(.+)$/);
        if (old) {
            mode=old[1]==="random" ? "quiz" : "entry";
            const key=decodeURIComponent(old[2]);
            word=Object.hasOwn(front.oldWords,key) ? front.oldWords[key] : null;
        }
        if (word) {
            const saved = {...history.state};
            if (mode==="quiz" && params.has("option")) {
                const names = new Map(pool.map(word=>[dailyWords.spelling(word),word]));
                const title = value=>{
                    const key=dailyWords.spelling(value || "");
                    return names.get(key) || (Object.hasOwn(front.aliases,key) ? front.aliases[key] : value);
                };
                saved.dailyQuestion={id:title(word),choices:params.getAll("option").map(title),answer:title(params.get("answer"))};
            }
            history.replaceState(saved,"","#"+mode+"="+encodeURIComponent(word));
        }
    }
    function start(data) {
        front=data;
        book=gameLibrary.openBook(scope,front);
        browseIndex=gameBrowse.open(scope,front,dailyWords.load);
        document.querySelector("#next-entry").addEventListener("click",()=>random("entry"));
        document.querySelector("#next-quiz").addEventListener("click",()=>random("quiz"));
        window.addEventListener("hashchange",render);
        const params=new URLSearchParams(location.hash.slice(1));
        const legacy=scope==="gta" && (/^#(?:word|random)\//.test(location.hash) || params.has("explain") || params.has("question"));
        afterLoad(legacy && params.has("option") ? book.wordPool : null,pool=>{
            if (legacy) restoreGtaBookmark(pool);
            const action=params.get("action");
            if (action==="quiz" || action==="lookup" || (scope==="gta" && action!==null)) random(action==="quiz" ? "quiz" : "entry",true);
            else render();
        });
    }
    if (frontScript.records?.dir) start(frontScript.records);
    else {
        const url=new URL(frontScript.src);
        // An earlier cached front page contains display rows but no browse index.
        if (frontScript.records) url.searchParams.set("browse","2");
        frontScript.remove();
        afterLoad(()=>dailyWords.load(url.href),start);
    }
})();
