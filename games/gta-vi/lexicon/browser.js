"use strict";

const byElement = id => document.getElementById(id);
const sourceTable = "https://raw.githubusercontent.com/psviethoa/gta6-text-lang/932ac7cd076d67017eab4272c4fa7429243da638/en-US.tsv";
const channels = ["对白", "界面", "游戏内社交", "说话人名称"];
const pageSize = 35;
const number = new Intl.NumberFormat("zh-CN");
const notes = new Map(Object.entries(gtaLexicon.notes));
const corpus = new Map(gtaLexicon.rows.map(row => [row[0], row]));
const frequencyRating = gameFrequencyScale(gtaLexicon.rows);
const sceneOnly = new Map();
for (const scene of gameScenes) for (const term of scene.terms) {
    const word = dailyWords.key(term.en);
    if (!corpus.has(word)) sceneOnly.set(word, term);
}
const allWords = [...corpus.keys(), ...sceneOnly.keys()];
const themes = [...new Set([...notes.values()].map(note => note[0]))];
const controls = ["lookup", "theme", "channel", "form"].map(byElement);
const [lookup, theme, channel, form] = controls;
for (const name of themes) theme.add(new Option(name, name));
const normalizeTerm = text => text.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/[‑]/g, "-");
let results = [];
let page = 1;
let lastQuestion = null;
let lastLookup = null;
let quizRequest = 0;
let opened = "";

function element(tag, text, className) {
    const item = document.createElement(tag);
    if (text !== undefined) item.textContent = text;
    if (className) item.className = className;
    return item;
}

function link(text, href) {
    const anchor = element("a", text);
    anchor.href = href;
    anchor.target = "_blank";
    anchor.rel = "noopener noreferrer";
    return anchor;
}

function attribution(record) {
    const [id, , author, publicDomain] = record;
    const line = element("span");
    line.append(link(author || "Tatoeba", "https://tatoeba.org/en/sentences/show/" + id),
        " · ", publicDomain ? link("CC0", "https://creativecommons.org/publicdomain/zero/1.0/")
            : link("CC BY 2.0 FR", "https://creativecommons.org/licenses/by/2.0/fr/"));
    return line;
}

function exampleCredit(record) {
    const credit = element("span", undefined, "source");
    credit.append("英文 ", attribution(record));
    if (record[4]) credit.append(" · 中文 ", attribution(record[4]));
    else credit.append(" · 中文由本站补译（机器辅助）");
    return credit;
}

const markedText = gameLexiconUI.markedText;

const sourceObserver = "IntersectionObserver" in window && new IntersectionObserver(entries => {
    for (const entry of entries) if (entry.isIntersecting) entry.target.read();
}, {rootMargin: "400px"});

function appendSourceNote(parent, note) {
    if (note) parent.append(element("small", "本站中文说明", "source"), element("p", note));
}

class SourceRecord extends HTMLElement {
    connectedCallback() {
        if (this.started) return;
        if (this.eager || !sourceObserver) this.read();
        else sourceObserver.observe(this);
    }
    disconnectedCallback() { if (sourceObserver) sourceObserver.unobserve(this); }

    async read() {
        if (this.started) return;
        this.started = true;
        if (sourceObserver) sourceObserver.unobserve(this);
        try {
            const {en, zh, supplement} = await gameExamples.evidence(this.offset, this.channel);
            this.replaceChildren(markedText(en, this.word));
            if (zh) this.append(element("small", "游戏简中", "source"), element("p", zh));
            appendSourceNote(this, supplement);
        } catch {
            const retry = element("button", "重新读取出处", "text-button");
            retry.onclick = () => { this.started = false; this.read(); };
            this.replaceChildren("第 " + this.position + " 条出处暂时无法读取。 ", retry, " ",
                link("英文文本表", sourceTable), " · ", link("简中文本表", sourceTable.replace("en-US.tsv", "zh-CN.tsv")));
        }
    }
}
customElements.define("gta-source-record", SourceRecord);

function sourceGroup(word, channel, offsets) {
    const group = element("section", undefined, "source-group");
    const list = element("div");
    const pageSize = 40;
    const pages = Math.ceil(offsets.length / pageSize);
    const saved = history.state?.evidence;
    const savedPage = saved?.word === word ? saved.pages[channel] : 1;
    const heading = element("h4", channels[channel] + " · " + number.format(offsets.length) + " 条");
    const top = element("div"), bottom = element("div");
    group.append(heading, top, list, bottom);

    function render(page, scroll = false) {
        const start = (page - 1) * pageSize, end = Math.min(start + pageSize, offsets.length);
        const records = document.createDocumentFragment();
        for (let i = start; i < end; i++) {
            const record = element("gta-source-record", "正在读取第 " + number.format(i + 1) + " 条出处…");
            record.word = word;
            record.channel = channel;
            record.position = i + 1;
            record.offset = offsets[i];
            record.eager = offsets.length <= 12;
            records.append(record);
        }
        list.replaceChildren(records);
        if (pages > 1) {
            for (const bar of [top, bottom]) {
                gameLexiconUI.sourcePages(bar, channels[channel], page, pages, start, end, target => render(target, true));
            }
        }
        if (scroll) {
            const previous = history.state?.evidence;
            const savedPages = previous?.word === word ? previous.pages : {};
            if (group.closest(".lex-entry")) {
                opened = word;
                writeAddress();
            }
            history.replaceState({...history.state, evidence: {word, pages: {...savedPages, [channel]: page}}}, "");
            heading.scrollIntoView({block: "start"});
        }
    }
    render(Number.isInteger(savedPage) && savedPage >= 1 && savedPage <= pages ? savedPage : 1);
    return group;
}

async function loadEvidence(row, display) {
    const [word, , counts] = row;
    display.textContent = "正在读取出处目录…";
    try {
        const groups = await gameExamples.occurrences(row);
        const contents = document.createDocumentFragment();
        const links = element("div", undefined, "source-jumps");
        const total = counts.reduce((a, b) => a + b, 0);
        contents.append(element("h3", "游戏出处 · 共 " + number.format(total) + " 条"),
            element("p", "同一条游戏文本里，词形出现多次也只计一条。", "source"));
        if (counts.filter(Boolean).length > 1 && total > 40) contents.append(links);
        groups.forEach((offsets, channel) => {
            if (!offsets.length) return;
            const group = sourceGroup(word, channel, offsets);
            if (links.parentNode) {
                const jump = element("button", channels[channel] + " " + number.format(offsets.length) + " 条", "text-button");
                jump.onclick = () => group.scrollIntoView({block: "start"});
                links.append(jump);
            }
            contents.append(group);
        });
        display.replaceChildren(contents);
    } catch {
        const retry = element("button", "重新读取出处", "text-button");
        retry.onclick = () => loadEvidence(row, display);
        display.replaceChildren("暂时无法读取出处目录。 ", retry);
    }
}

function detail(row) {
    const [word] = row;
    const note = notes.get(word);
    const box = element("div", undefined, "lex-detail");
    const shortUses = element("div");
    box.append(shortUses);
    async function showStandalone() {
        try {
            const records = await gameExamples.standalone(word);
            shortUses.replaceChildren();
            if (!records.length) return;
            shortUses.append(element("h3", "游戏里单独出现时的译法"));
            for (const {en, zh} of records) shortUses.append(element("p", en + " → " + zh));
        } catch {
            const retry = element("button", "重新读取单条译法", "text-button");
            retry.onclick = showStandalone;
            shortUses.replaceChildren(retry);
        }
    }
    showStandalone();
    if (registerSenses(word).length) box.append(registerPanel(word));
    if (note) box.append(element("p", note[0] + " · 常用搭配"), markedText(note[1], word), element("p", note[2]));
    const usage = element("div", "正在读取例句…");
    box.append(usage, dailyWords.links(word, "gta"));
    async function showExample() {
      try {
        const sample = await example(row, {includeGameLabel:true});
        const label = sample.record ? "用法例句"
            : sample.game ? "游戏双语文本" : "原创例句";
        usage.replaceChildren(element("p", label, "source"), markedText(sample.text, word));
        if (sample.translation) usage.append(element("p", sample.translation));
        appendSourceNote(usage, sample.note);
        if (sample.usage) usage.append(element("p", "原创例句", "source"),
            markedText(sample.usage[0], word), element("p", sample.usage[1]));
        if (sample.record) usage.append(exampleCredit(sample.record));
      } catch {
        const retry = element("button", "重试读取例句", "text-button");
        retry.onclick = showExample;
        usage.replaceChildren("暂时无法读取双语原文。 ", retry);
      }
    }
    showExample();
    const display = element("div", undefined, "game-source");
    box.append(display);
    loadEvidence(row, display);
    return box;
}

function entryPage(row, back) {
    byElement("catalogue").dataset.view = "entry";
    const panel = byElement("entry-panel");
    const title = element("h1", displayWord(row[0]));
    title.lang = "en";
    const params = new URLSearchParams(back);
    const returnLink = element("a", "← 返回这道题", "solid");
    const hasQuestion = corpus.has(params.get("question"));
    const allowed = ["question", "option", "answer", "page", "entry", ...controls.map(c => c.id)];
    for (const key of [...params.keys()]) if (!allowed.includes(key)) params.delete(key);
    returnLink.href = "#" + params;
    const dictionary = element("a", "返回词典", "text-button");
    dictionary.href = "#entry=" + encodeURIComponent(row[0]);
    const actions = element("nav", undefined, "actions");
    if (hasQuestion) actions.append(returnLink);
    actions.append(dictionary);
    const heading = element("div", undefined, "lex-rated-title");
    heading.append(title, dailyWords.frequencyBadge(frequencyRating(row[8]), row[8]));
    panel.replaceChildren(actions, heading, element("p", displayReading(gameReadings[row[0]]), "ipa"),
        element("p", row[1], "definition"), detail(row));
    panel.hidden = false;
    document.title = displayWord(row[0]) + " · GTA VI 词条";
    window.scrollTo(0, 0);
}

function item(row) {
    return gameLexiconUI.listEntry({key:row[0], title:displayWord(row[0]), ipa:displayReading(gameReadings[row[0]]),
        gloss:conciseMeaning(row), stars:dailyWords.frequencyBadge(frequencyRating(row[8]),row[8]),
        open:row[0] === opened, expand:() => detail(row)});
}

function filteredRows() {
    const query = normalizeTerm(lookup.value);
    const matched = gtaLexicon.rows.filter(([word, gloss, counts]) => {
        const note = notes.get(word);
        return (!theme.value || note?.[0] === theme.value)
            && (channel.value === "" || counts[Number(channel.value)] > 0)
            && (form.value !== "phrase" || word.includes(" "))
            && (form.value !== "register" || registerSenses(word).length > 0)
            && (!query || word.includes(query) || gloss.toLowerCase().includes(query)
                || note?.[1].includes(query) || note?.[2].includes(query)
                || registerSenses(word).some(([register, sense]) => (register + sense).toLowerCase().includes(query)));
    });
    return matched;
}

function paintPage(updateAddress = true) {
    const pages = Math.max(1, Math.ceil(results.length / pageSize));
    page = Math.max(1, Math.min(pages, page));
    const start = (page - 1) * pageSize;
    const list = byElement("entries");
    list.replaceChildren(...results.slice(start, start + pageSize).map(item));
    if (!results.length) list.append(element("p", "没有匹配的词条。可以缩短搜索词，或放宽筛选条件。"));
    const selected = corpus.get(opened);
    byElement("outside-results").replaceChildren(...(selected && !results.includes(selected) ? [item(selected)] : []));
    byElement("tally").textContent = number.format(results.length) + " 个词条";
    byElement("page-number").textContent = page + " / " + pages;
    byElement("previous").disabled = page <= 1;
    byElement("next").disabled = page >= pages;
    if (updateAddress) writeAddress();
}

function writeAddress() {
    const params = new URLSearchParams();
    controls.forEach(control => { if (control.value.trim()) params.set(control.id, control.value.trim()); });
    if (page > 1) params.set("page", page);
    if (opened) params.set("entry", opened);
    if (lastQuestion && !byElement("quiz-panel").hidden) params.set("question", lastQuestion[0]);
    const hash = params.toString();
    if (location.hash.slice(1) !== hash) history.replaceState(history.state, "", location.pathname + location.search + (hash ? "#" + hash : ""));
}

function refresh(fromAddress = false) {
    const params = new URLSearchParams(location.hash.slice(1));
    if (fromAddress) {
        for (const c of controls) c.value = (params.get(c.id) || "").trim();
    }
    delete byElement("catalogue").dataset.view;
    byElement("entry-panel").hidden = true;
    document.title = "游戏文本词典 · GTA VI";
    results = filteredRows();
    page = fromAddress ? parseInt(params.get("page"), 10) || 1 : 1;
    byElement("quiz-panel").hidden = true;
    lastQuestion = null;
    quizRequest++;
    opened = fromAddress ? params.get("entry") || "" : "";
    const index = opened ? results.findIndex(row => row[0] === opened) : -1;
    if (index >= 0) { page = Math.floor(index / pageSize) + 1; lastLookup = results[index]; }
    else if (!corpus.has(opened)) opened = "";
    if (opened) lastLookup = corpus.get(opened);
    const explained = fromAddress && corpus.get(params.get("explain"));
    if (explained) { entryPage(explained, params.get("back")); return; }
    paintPage(false);
    const restored = fromAddress && corpus.get(params.get("question"));
    if (restored) nextQuestion(restored, gtaQuizLinks.round(params, restored[0]));
    else if (fromAddress && params.get("action") === "lookup") randomEntry();
    else if (fromAddress && params.get("action") === "quiz") nextQuestion();
    else { writeAddress(); if (opened) scrollToEntry(); }
}

function scrollToEntry() {
    requestAnimationFrame(() => {
        const selected = document.querySelector(".lex-entry[open]");
        selected?.scrollIntoView({block: "center"});
    });
}
function draw(previous, action) {
    const word = dailyWords.pick(allWords, previous?.[0]);
    const other = sceneOnly.get(word);
    if (!other) return corpus.get(word);
    location.href = "index.html" + (action === "quiz" ? "#random/" : "#word/") + other.id;
    return null;
}

function randomEntry() {
    const row = draw(lastLookup, "lookup");
    if (!row) return;
    lastLookup = row;
    delete byElement("catalogue").dataset.view;
    byElement("entry-panel").hidden = true;
    document.title = "游戏文本词典 · GTA VI";
    quizRequest++;
    byElement("quiz-panel").hidden = true;
    opened = row[0];
    const index = results.indexOf(row);
    if (index >= 0) page = Math.floor(index / pageSize) + 1;
    paintPage();
    scrollToEntry();
}

async function nextQuestion(retryRow, snapshot) {
    const row = retryRow || draw(lastQuestion, "quiz");
    if (!row) return;
    lastQuestion = row;
    const request = ++quizRequest;
    byElement("catalogue").dataset.view = "quiz";
    byElement("entry-panel").hidden = true;
    document.title = "例句填空 · GTA VI";
    byElement("quiz-panel").hidden = false;
    writeAddress();
    const round = dailyWords.question(row[0], allWords, !!retryRow, snapshot);
    function updateExplanationLink() {
        const back = gtaQuizLinks.snapshot(new URLSearchParams(location.hash.slice(1)), round);
        byElement("quiz-explain").href = "#" + new URLSearchParams({explain: row[0], back: back.toString()});
    }
    updateExplanationLink();
    byElement("quiz-panel").scrollIntoView({block: "center"});
    byElement("question").textContent = "正在读取例句…";
    for (const id of ["hint", "feedback", "choices", "quiz-credit"]) byElement(id).replaceChildren();
    let sample;
    try { sample = await example(row); }
    catch {
        if (request === quizRequest) {
            const retry = element("button", "重试本题", "text-button");
            retry.onclick = () => nextQuestion(row);
            byElement("question").textContent = "暂时无法读取双语原文。";
            byElement("feedback").replaceChildren(retry);
        }
        return;
    }
    if (request !== quizRequest) return;
    byElement("question").textContent = sample.text.replace(termPattern(row[0]), "_____");
    byElement("hint").textContent = sample.translation;
    byElement("feedback").replaceChildren();
    const choices = byElement("choices");
    const buttons = round.choices.map(word => {
        const button = element("button", displayWord(word));
        button.lang = "en";
        button.onclick = () => {
            round.answer = word;
            dailyWords.remember(round);
            updateExplanationLink();
            for (const b of choices.children) {
                b.disabled = true;
                if (b.textContent === displayWord(row[0])) b.classList.add("right");
            }
            if (word !== row[0]) button.classList.add("wrong");
            const feedback = byElement("feedback");
            byElement("hint").textContent = "";
            feedback.append(word === row[0] ? "答对了。" : "答案是 " + displayWord(row[0]) + "。",
                markedText(sample.text, row[0]), element("p", sample.translation));
            appendSourceNote(feedback, sample.note);
            feedback.append(dailyWords.links(row[0], "gta"));
            if (registerSenses(row[0]).length) feedback.append(registerPanel(row[0]));
        };
        return button;
    });
    choices.replaceChildren(...buttons);
    if (round.choices.includes(round.answer)) buttons[round.choices.indexOf(round.answer)].click();
    byElement("quiz-credit").replaceChildren(sample.record ? exampleCredit(sample.record)
        : sample.game ? "游戏双语文本" : "本站原创例句");
    byElement("quiz-panel").hidden = false;
}

lookup.oninput = () => refresh();
lookup.onblur = () => { lookup.value = lookup.value.trim(); };
for (const select of [theme, channel, form]) select.onchange = () => refresh();
for (const [id, delta] of [["previous", -1], ["next", 1]]) {
    byElement(id).onclick = () => {
        page += delta;
        opened = "";
        paintPage();
        byElement("tally").scrollIntoView({block: "start"});
    };
}
byElement("quiz-open").onclick = () => nextQuestion();
byElement("random-entry").onclick = randomEntry;
byElement("next-question").onclick = () => nextQuestion();
byElement("quiz-close").onclick = () => {
    quizRequest++;
    byElement("quiz-panel").hidden = true;
    delete byElement("catalogue").dataset.view;
    document.title = "游戏文本词典 · GTA VI";
    writeAddress();
    byElement("quiz-open").focus();
};
window.addEventListener("hashchange", () => refresh(true));
refresh(true);
byElement("catalogue").hidden = false;
