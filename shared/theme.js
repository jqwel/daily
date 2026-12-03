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
// A restored lookup owns the first paint, even while its deferred scripts are downloading.
if (history.state?.dailyLookupPage || history.state?.dailyRandomLookup) {
    document.documentElement.classList.add("lookup-restoring");
    document.addEventListener("DOMContentLoaded",()=>document.documentElement.classList.remove("lookup-restoring"),{once:true});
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
