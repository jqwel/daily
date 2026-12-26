"use strict";

(() => {
    const families = {alkali:"碱金属", earth:"碱土金属", dblock:"d 区金属", metal:"其他金属", metalloid:"类金属",
        nonmetal:"其他非金属", halogen:"卤素族", noble:"稀有气体族", lan:"镧系", act:"锕系", fiction:"虚构物质"};
    const real = chemicalElements.map(([n,symbol,en,zh,ipa,period,group,family,mass,example,cn]) =>
        ({n,symbol,en,zh,ipa,period,group,family,mass,example,cn}));
    const fiction = fictionalMaterials.map(([en,zh,ipa,origin,meaning,example,cn]) => ({en,zh,ipa,origin,meaning,example,cn,family:"fiction"}));
    const pool = [...real,...fiction], names = pool.map(x=>x.en);
    const byName = new Map(pool.map(item=>[dailyWords.key(item.en),item]));
    const $ = id=>document.getElementById(id);
    function el(tag, text, cls) {
        const item = document.createElement(tag);
        if (text !== undefined) item.textContent = text;
        if (cls) item.className = cls;
        return item;
    }
    const address = () => new URLSearchParams(location.hash.slice(1));
    if (window.parent !== window && new URLSearchParams(location.search).get("view") === "definition") {
        function renderDefinition() {
            const x = byName.get(dailyWords.key(address().get("entry") || ""));
            const content = x ? card(x) : el("p","未找到该元素词条。");
            content.setAttribute("data-lookup-view","");
            document.body.replaceChildren(content);
        }
        addEventListener("hashchange",renderDefinition);
        renderDefinition();
        return;
    }
    const reader = $("element-reader");
    const actions = document.querySelector(".random-actions");
    const inLookup = () => document.body.classList.contains("lookup-page-open");
    let opener, suspended;
    function openReader() {
        if (reader.open) return;
        if (!suspended) opener = document.activeElement;
        reader.append(actions);
        dailyWords.showModal(reader);
    }
    // Keep the open element and its reading position when following a related word.
    document.addEventListener("daily-lookup-toggle",() => {
        if (inLookup() && reader.open) {
            suspended = {scroll:reader.scrollTop,focus:document.activeElement};
            reader.close();
        } else if (!inLookup() && suspended) {
            if (address().has("entry") || address().has("quiz")) {
                openReader();
                if (reader.contains(suspended.focus)) suspended.focus.focus({preventScroll:true});
                reader.scrollTop = suspended.scroll;
            }
            suspended = null;
        }
    });
    function dismiss() {
        const state=address();
        state.delete("quiz"); state.delete("entry");
        history.replaceState(history.state, "", location.pathname + location.search + (state.size ? "#" + state : ""));
        route();
    }
    $("close-reader").onclick=dismiss;
    reader.addEventListener("cancel",event=>{event.preventDefault();dismiss();});
    reader.addEventListener("close",()=>{
        if (reader.open) return;
        document.body.append(actions);
        if (suspended) return;
        if (opener?.isConnected) opener.focus({preventScroll:true});
        opener = null;
        if (address().has("entry") || address().has("quiz")) dismiss();
    });
    function go(key, item) {
        if (key === "entry") dailyLookup.record(item.en,"elements");
        const state = address();
        state.delete("quiz"); state.delete("entry");
        state.set(key,item.en);
        history.replaceState(history.state,"","#"+state);
        route();
    }
    function place(node,col,row) {
        node.style.gridColumn = col;
        node.style.gridRow = row;
        $("grid").append(node);
    }
    const tiles = new Map();
    const preview=el("div",undefined,"table-preview");
    function inspect(x) {
        preview.className="table-preview "+x.family;
        preview.replaceChildren(el("b",x.symbol),el("span",x.en+" · "+x.zh),
            el("small","原子序数 "+x.n+"　/　"+families[x.family]));
    }
    function fillTable() {
        $("grid").append(preview);
        inspect(real[5]);
        for (let g=1;g<=18;g++) place(el("span",String(g),"axis"),g+1,1);
        for (let p=1;p<=7;p++) place(el("span",String(p),"axis"),1,p+1);
        for (const [i,label] of ["57–71","89–103"].entries()) place(el("span",label,"series"),4,7+i);
        for (const x of pool) {
            const b=el("button");
            b.type="button"; b.title=x.en+" · "+x.zh; b.setAttribute("aria-label",b.title);
            b.onclick=()=>go("entry",x);
            tiles.set(x,b);
            if (!x.n) { b.textContent=x.en+" · "+x.zh; $("fiction-list").append(b); continue; }
            b.className="cell "+x.family;
            b.onpointerenter=b.onfocus=()=>inspect(x);
            b.append(el("span",String(x.n),"z"),el("b",x.symbol),el("small",x.zh));
            place(b,x.group ? x.group+1 : x.n-(x.period===6?57:89)+4,x.group ? x.period+1 : x.period+4);
        }
        for (const [key,title] of Object.entries(families)) $("family").add(new Option(title,key));
    }
    function filter() {
        const q=dailyWords.key($("search").value), family=$("family").value;
        let count=0;
        for (const [x,b] of tiles) {
            const matches=(!family || family===x.family) && (!q || [x.en,x.zh,x.symbol||"",String(x.n||""),
                elementSpellings[x.symbol]?.[0]||""].some(v=>dailyWords.key(v).includes(q)));
            b.disabled=!matches;
            if (!x.n) b.hidden=!matches;
            if (matches) count++;
        }
        $("count").textContent=q||family ? "匹配 "+count+" 项" : "";
    }
    function card(x) {
        const a=el("article",undefined,"specimen "+x.family);
        const heading=el("header",undefined,"specimen-heading"), name=el("div");
        name.append(el("h2",x.en),el("p","/"+x.ipa+"/ · "+x.zh));
        if (elementSpellings[x.symbol]) {
            const [word,ipa]=elementSpellings[x.symbol];
            name.append(el("p","美式拼写 "+word+" /"+ipa+"/"));
        }
        name.append(dailyWords.entryActions(x.en,"elements"));
        heading.append(el("span",x.symbol||"◇","sigil"),name);
        const facts=el("div",undefined,"specimen-facts");
        if (x.n) {
            facts.append(el("p","原子序数 "+x.n+" · 第 "+x.period+" 周期"+(x.group?" · 第 "+x.group+" 族":"")+" · "+families[x.family],"meta"),
                el("p",x.mass ? "简化标准原子量 "+x.mass : "无标准原子量"));
        } else facts.append(el("p",x.origin,"meta"),el("p",x.meaning));
        const example=el("div",undefined,"specimen-example"), en=el("p",x.example);
        en.lang="en";
        example.append(en,el("p",x.cn));
        a.append(heading,facts,example,dailyWords.links(x.en,"elements",{groupByProject:true}));
        return a;
    }
    function showQuiz(x) {
        const round=dailyWords.question(x.en,names);
        const choices=el("div",undefined,"choices"),feedback=el("p");
        function answer(name) {
            feedback.textContent=name===x.en?"答对了。":"答案是 "+x.en+"。";
            for (const b of choices.children) { b.disabled=true; b.setAttribute("aria-pressed",String(b.textContent===name)); }
            $("entry").replaceChildren(card(x));
        }
        for (const name of round.choices) {
            const b=el("button",name);
            b.onclick=()=>{round.answer=name;dailyWords.remember(round);answer(name);};
            choices.append(b);
        }
        $("quiz").replaceChildren(el("h2",x.n ? "哪种元素的符号是 "+x.symbol+"？" : "「"+x.zh+"」是哪种虚构物质？"),choices,feedback);
        if (round.answer!==null) answer(round.answer);
    }
    function route() {
        const state=address(), quiz=byName.get(dailyWords.key(state.get("quiz")||""));
        const x=byName.get(dailyWords.key(state.get("entry")||"")) || real[5];
        $("search").value=state.get("q")||""; $("family").value=state.get("family")||""; filter();
        $("entry").replaceChildren(); $("quiz").hidden=!quiz;
        for (const [item,b] of tiles) b.setAttribute("aria-pressed",String(!quiz && item===x));
        if (!quiz && x.n) inspect(x);
        if (quiz) showQuiz(quiz); else $("entry").append(card(x));
        if (quiz || state.has("entry")) {
            if (inLookup()) suspended ??= {scroll:0,focus:null};
            else openReader();
            reader.scrollTop=0;
        } else if (reader.open) {
            reader.close();
            document.body.append(actions);
        }
    }
    function editFilter() {
        const state=address();
        for (const [k,v] of [["q",$("search").value.trim()],["family",$("family").value]]) v?state.set(k,v):state.delete(k);
        history.replaceState(history.state,"","#"+state); filter();
    }
    fillTable();
    $("search").oninput=()=>{$("search").value=$("search").value.trimStart();editFilter();};
    $("family").onchange=editFilter;
    for (const [id,key] of [["random-word","entry"],["random-quiz","quiz"]]) $(id).onclick=()=>{
        const previous=byName.get(dailyWords.key(address().get(key)||""));
        go(key,dailyWords.pick(pool,previous));
    };
    addEventListener("hashchange",route);
    route();
    document.documentElement.classList.remove("element-restoring");
})();
