"use strict";

(() => {
    const desk = document.querySelector("[data-word-project]");
    if (!desk) return;
    const entries = [...document.querySelectorAll("a[data-word][data-meaning]")];
    const project = Object.keys(wordProjects).find(id => wordProjects[id] === desk.dataset.wordProject);
    const result = document.createElement("div");
    result.className = "topic-result";
    result.setAttribute("data-lookup-view", "");
    result.setAttribute("aria-live", "polite");
    let lastCard, lastQuestion;
    function button(text, action) {
        const b = document.createElement("button");
        b.type = "button";
        b.textContent = text;
        b.onclick = action;
        return b;
    }
    function showCard(entry) {
        if (!entry) return;
        lastCard = entry;
        const title = document.createElement("strong");
        title.lang = "en";
        title.textContent = entry.dataset.word;
        const usage = document.createElement("p");
        usage.lang = "en";
        usage.textContent = entry.parentElement.textContent;
        result.replaceChildren(title, " /" + entry.dataset.ipa + "/ · " + entry.dataset.meaning, usage,
            entry.parentElement.nextElementSibling?.textContent || "", dailyWords.links(entry.dataset.word, project));
        result.append(dailyWords.entryActions(entry.dataset.word,project));
    }
    function question(restored) {
        if (entries.length < 2) return;
        const entry = restored || dailyWords.pick(entries, lastQuestion);
        lastQuestion = entry;
        history.replaceState(history.state, "", "#question=" + encodeURIComponent(entry.dataset.word));
        const round = dailyWords.question(entry.dataset.word, entries.map(e => e.dataset.word), !!restored);
        const prompt = document.createElement("strong");
        prompt.textContent = entry.dataset.meaning + " 对应哪个英文表达？";
        const options = document.createElement("div");
        const feedback = document.createElement("p");
        function answer(word) {
            for (const b of options.children) { b.disabled = true; b.setAttribute("aria-pressed", b.textContent === word); }
            feedback.replaceChildren(word === entry.dataset.word ? "答对了。 " : "答案是 " + entry.dataset.word + "。 ",
                dailyWords.links(entry.dataset.word, project));
        }
        for (const choice of round.choices) options.append(button(choice, () => {
            round.answer = choice;
            dailyWords.remember(round);
            answer(choice);
        }));
        if (round.answer !== null) answer(round.answer);
        result.replaceChildren(prompt, options, feedback);
        result.scrollIntoView({block: "center"});
    }
    function openEntry(entry) {
        if (!entry) return;
        dailyLookup.record(entry.dataset.word, project);
        const hash = "#entry=" + encodeURIComponent(entry.dataset.word);
        if (location.hash !== hash) history.replaceState(null, "", hash);
        showCard(entry);
        desk.scrollIntoView({block: "center"});
    }
    function route() {
        const params = new URLSearchParams(location.hash.slice(1));
        const entry = entries.find(e => dailyWords.key(e.dataset.word) === dailyWords.key(params.get("entry") || ""));
        const current = entries.find(e => e.dataset.word === params.get("question"));
        if (entry) { showCard(entry); desk.scrollIntoView({block: "center"}); }
        else if (current) question(current);
        else if (params.get("action") === "quiz") question();
        else if (params.get("action") === "lookup") openEntry(dailyWords.pick(entries, lastCard));
    }
    const quiz = button("随机下一题", () => question());
    const lookup = button("随机速查", () => openEntry(dailyWords.pick(entries, lastCard)));
    quiz.disabled = entries.length < 2;
    lookup.disabled = entries.length === 0;
    const dock = document.createElement("nav");
    dock.className = "random-actions";
    dock.setAttribute("aria-label", "专题随机入口");
    dock.append(quiz, lookup);
    document.body.append(dock);
    const list = document.createElement("ul");
    list.className = "topic-words";
    for (const entry of entries) {
        const row = document.createElement("li");
        const anchor = document.createElement("a");
        anchor.href = "#entry=" + encodeURIComponent(entry.dataset.word);
        anchor.lang = "en";
        anchor.textContent = entry.dataset.word;
        anchor.addEventListener("click", () => dailyLookup.record(entry.dataset.word, project));
        row.append(anchor, " /" + entry.dataset.ipa + "/ · " + entry.dataset.meaning);
        list.append(row);
    }
    desk.append(list, result);
    window.addEventListener("hashchange", route);
    route();
})();
