"use strict";

const gameLexiconUI = (() => {
    const el = (tag, cls, text) => {
        const node = document.createElement(tag);
        if (cls) node.className = cls;
        if (text !== undefined) node.textContent = text;
        return node;
    };
    const part = String.raw`(?:n|v|vt|vi|a|adj|ad|adv|pron|prep|conj|art|det|num|interj|int|aux|modal|abbr|pl|vbl|phr|pref|suf|exclam|comb|na|un|ph)\.`;
    const form = "(?:过去式|过去分词|现在分词|第三人称单数|复数形式|复数|比较级|最高级)";
    const lemma = String.raw`[a-zA-Z][a-zA-Z'’-]*(?: +[a-zA-Z][a-zA-Z'’-]*)* *的 *`;
    const grammar = "(?:" + part + "|" + lemma + form + ")";
    const separator = new RegExp(String.raw`[ \t]+/[ \t]+(?=${grammar})|(?<=[。；;）)]) *(?=${grammar})`,"gu");
    const parentheticForm = new RegExp("[（(] *("+lemma+form+"(?:[、和与及或]"+form+")*) *[）)](?=$|[。；;，,\\n])","gu");
    const inlinePart = new RegExp("(?<=[\\p{Script=Han}]) +(?="+part+")","gu");
    const pairedForms = new RegExp("("+lemma+")("+form+") *(、|和|与|及|或|, *) *("+form+")","gu");
    const pairedParts = new RegExp("^("+part+") *(?:& *|和 *)?("+part+") *(.*)$","u");
    function formatMeaning(text) {
        // Only grammatical boundaries start a line. A slash inside a gloss or an English phrase stays intact.
        const lines = text.replaceAll("　","\n").replace(separator,"\n").replace(inlinePart,"\n")
            .replace(parentheticForm,(_,description)=>"\n"+description)
            .replace(pairedForms,(phrase,base,first,join,second)=>{
                if ((first==="过去式" && second==="过去分词") || (first==="过去分词" && second==="过去式")) return phrase;
                return base+first+"\n"+(join==="或" ? "或 " : "")+base+second;
            });
        return lines.split("\n").map(line=>line.trim()).filter(Boolean).map(line=>{
            const pair=line.match(pairedParts);
            return pair ? pair[1]+" "+pair[3]+"\n"+pair[2]+" "+pair[3] : line;
        }).join("\n");
    }
    function listEntry({key, title, ipa, gloss, stars, open, expand, toggle, select}) {
        const row = el("details","lex-entry"), summary = el("summary");
        row.dataset.word = key;
        const head = el("div","lex-headword"), word = el("strong","", title);
        word.lang = "en";
        head.append(word,el("small","ipa",ipa));
        summary.append(head,stars,el("span","lex-gloss",formatMeaning(gloss)));
        row.append(summary);
        row.open = open;
        if (select) summary.addEventListener("click", () => { if (!row.open) select(); });
        row.ontoggle = () => {
            if (row.open && row.childElementCount === 1) row.append(expand());
            toggle?.(row.open);
        };
        return row;
    }
    function pattern(word) {
        const literal = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        const numberBoundary = /^\d/.test(word) ? "(?<!\\d[,.])" : "";
        const escaped = numberBoundary + literal.replaceAll("'", "['’‘]").replaceAll("-", "[-‐‑]").replaceAll(" ", "(?:\\*(?!\\*))?[ \\t]+(?:\\*(?!\\*))?");
        const letter = "[\\p{L}\\p{N}_'’‘]", dash = "[-‐‑]";
        const ordinary = "(?<!" + letter + ")(?:(?<!" + dash + ")|(?<=" + dash + "{2}))"
            + escaped + "(?!" + letter + "|" + dash + "(?!" + dash + "))";
        const quoted = "(?<=['‘])(?<!" + letter + "['‘])" + escaped + "(?=[.!?,:;…]*['’](?![\\p{L}\\p{N}_]))";
        const titleWord = "[\\p{L}\\p{N}_-]+";
        const titleStart = "(?<=['‘])(?<!" + letter + "['‘])" + escaped
            + "(?=(?: " + titleWord + ")+[.!?,:;…]*['’](?![\\p{L}\\p{N}_]))";
        const titleEnd = "(?<=(?<!" + letter + ")['‘](?:" + titleWord + " )+)" + escaped
            + "(?=['’](?![\\p{L}\\p{N}_]))";
        return new RegExp([ordinary, quoted, titleStart, titleEnd].join("|"), "giu");
    }
    function markedText(text, word) {
        const line = el("p", "example");
        line.lang = "en";
        let start = 0;
        for (const hit of text.matchAll(pattern(word))) {
            line.append(text.slice(start, hit.index), el("strong", "", hit[0]));
            start = hit.index + hit[0].length;
        }
        line.append(text.slice(start));
        return line;
    }
    function sourcePages(bar, groupName, page, pages, start, end, change) {
        const number = new Intl.NumberFormat("zh-CN");
        bar.className = "source-pages";
        const range = el("span", "", "第 " + number.format(start + 1) + "–" + number.format(end) + " 条");
        bar.replaceChildren(range);
        appendPageControls(bar, groupName + "出处", page, pages, change);
    }
    function appendPageControls(bar, name, page, pages, change) {
        for (const [label, target] of [["首页", 1], ["上一页", page - 1], ["下一页", page + 1], ["末页", pages]]) {
            const button = el("button", "text-button", label);
            button.type = "button";
            button.disabled = target === page || target < 1 || target > pages;
            button.setAttribute("aria-label", name + label);
            button.onclick = () => change(target);
            bar.append(button);
        }
        if (pages > 2) {
            const form = el("form", "source-jump-page");
            const field = el("input");
            field.type = "number";
            field.min = "1";
            field.max = pages;
            field.required = true;
            field.value = page;
            field.inputMode = "numeric";
            field.setAttribute("aria-label", name + "页码");
            const go = el("button", "text-button", "跳页");
            form.append(field, el("span", "", "/ " + pages.toLocaleString("zh-CN") + " 页"), go);
            form.onsubmit = event => {
                event.preventDefault();
                if (field.checkValidity()) change(field.valueAsNumber);
            };
            bar.append(form);
        } else {
            bar.append(el("span", "", "第 " + page + " / " + pages + " 页"));
        }
    }
    function editorialRegisters(meaning) {
        const senses = [];
        const leading = meaning.match(/^（([^）]*(?:俚语|口语|粗俗|委婉语)[^）]*)）([^。]+。?)/);
        if (leading) senses.push([leading[1],leading[2],"本站"]);
        else if (/^[\p{L}'’-]+ 的口语(?:省音|弱读|拼写|写法)[。，]/u.test(meaning)) {
            senses.push(["口语写法",meaning,"本站"]);
        }
        const irony = meaning.split("。").find(sentence=>/语气带反讽|也能反讽/.test(sentence));
        if (irony) senses.push(["反讽",irony+"。","本站"]);
        return senses;
    }
    function registerPanel(senses) {
        const panel = document.createElement("section");
        if (!senses.length) return panel;
        panel.className = "register-senses";
        const title = document.createElement("h3");
        title.textContent = "义项与语域";
        panel.append(title);
        const wiki = new Set();
        for (const [register, gloss, source, head, games] of senses) {
            const p = document.createElement("p");
            const label = document.createElement("strong");
            label.textContent = register + "　";
            p.append(label, gloss);
            if (games) p.append(el("small","game-credit",games));
            panel.append(p);
            if (source === "维基词典") wiki.add(head);
        }
        const credit = document.createElement("small");
        credit.append("释义来源 · " + [...new Set(senses.map(s => s[2]))].join("、"));
        for (const head of wiki) {
            const a = document.createElement("a");
            a.href = "https://zh.wiktionary.org/wiki/" + encodeURIComponent(head) + "#%E8%8B%B1%E8%AA%9E";
            a.textContent = head;
            credit.append(" · ", a);
        }
        if (wiki.size) {
            const license = document.createElement("a");
            license.href = "https://creativecommons.org/licenses/by-sa/4.0/";
            license.textContent = "CC BY-SA 4.0";
            credit.append(" · ", license);
        }
        panel.append(credit);
        return panel;
    }
    return {listEntry, formatMeaning, pattern, markedText, sourcePages, appendPageControls, registerPanel, editorialRegisters};
})();
