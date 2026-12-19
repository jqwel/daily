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
