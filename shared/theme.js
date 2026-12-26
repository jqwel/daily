"use strict";

// Settings are shared by tabs and definition frames on the same site.
function dailyPreference(key, defaultValue, choices) {
    function parse(raw) {
        if (choices) return choices.includes(Number(raw)) ? Number(raw) : defaultValue;
        return raw === "true" ? true : raw === "false" ? false : defaultValue;
    }
    let value = defaultValue;
    try { value = parse(localStorage.getItem(key)); } catch { /* Storage is optional. */ }
    const listeners = new Set();
    function apply(next) {
        if (next === value) return;
        value = next;
        for (const listener of listeners) listener(value);
    }
    window.addEventListener("storage",event=>{
        if (event.key === key || event.key === null) apply(parse(event.newValue));
    });
    return {
        choices, get value() { return value; },
        set(next) {
            const normalized = parse(String(next));
            try { localStorage.setItem(key,String(normalized)); } catch { /* Keep the in-page setting. */ }
            apply(normalized);
        },
        onChange(listener) { listeners.add(listener); }
    };
}

const dailyDarkMode = dailyPreference("daily.darkMode",false);
function dailyHoldFirstPaint(className) {
    document.documentElement.classList.add(className);
    document.addEventListener("DOMContentLoaded",()=>document.documentElement.classList.remove(className),{once:true});
}
const dailyPage = document.currentScript.dataset.dailyPage;
const dailyInitialRoute = new URLSearchParams(location.hash.slice(1));
const dailyRestoringLookup = history.state?.dailyLookupPage || history.state?.dailyRandomLookup ||
    (dailyPage === "directory" && dailyInitialRoute.has("lookup"));
if (dailyRestoringLookup) dailyHoldFirstPaint("lookup-restoring");
if (dailyPage === "elements" && (dailyInitialRoute.has("entry") || dailyInitialRoute.has("quiz")))
    dailyHoldFirstPaint("element-restoring");
if (dailyPage === "game-book" && (dailyInitialRoute.has("entry") || dailyInitialRoute.has("quiz") ||
    ["quiz","lookup"].includes(dailyInitialRoute.get("action")) ||
    dailyInitialRoute.has("explain") || dailyInitialRoute.has("question") ||
    /^#(?:word|random)\//.test(location.hash)))
    dailyHoldFirstPaint("game-book-restoring");
if (dailyPage === "topic" && (dailyInitialRoute.has("entry") || dailyInitialRoute.has("question") ||
    ["quiz","lookup"].includes(dailyInitialRoute.get("action")))) {
    dailyHoldFirstPaint("topic-restoring");
    if (!dailyRestoringLookup) {
        // Position the result before revealing it, without replaying the browser's scroll.
        const restoration = history.scrollRestoration;
        history.scrollRestoration = "manual";
        window.addEventListener("pageshow",()=>requestAnimationFrame(()=>{
            if (!document.body.classList.contains("lookup-page-open")) history.scrollRestoration = restoration;
        }),{once:true});
    }
}
(() => {
    let meta = document.querySelector('meta[name="theme-color"]');
    if (!meta) {
        meta = document.createElement("meta");
        meta.name = "theme-color";
        document.head.append(meta);
    }
    const lightColor = meta.content || "#faf9f5";
    function apply(dark) {
        document.documentElement.toggleAttribute("data-dark",dark);
        meta.content = dark ? "#0c0c0d" : lightColor;
    }
    apply(dailyDarkMode.value);
    dailyDarkMode.onChange(apply);
})();

// Release feedback also covers keyboard activation and controls inserted after page load.
document.addEventListener("click",event => {
    if (event.button !== 0 || !matchMedia("(prefers-reduced-motion:no-preference)").matches) return;
    const control = event.target.closest?.('a[href],button,summary,[role="button"],[role="link"],input:is([type="button"],[type="submit"],[type="reset"],[type="image"])');
    if (control && !control.matches(':disabled,[aria-disabled="true"]')) {
        control.animate([{opacity:"var(--daily-press-opacity)"},{}],{duration:180,easing:"ease-out"});
    }
},{capture:true});
