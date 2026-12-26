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
