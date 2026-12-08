"use strict";

const deckScripts = new Map();
function deckScript(name) {
    if (!deckScripts.has(name)) {
        deckScripts.set(name, new Promise((resolve, reject) => {
            const script = document.createElement("script");
            script.src = "lexicon/" + name + ".js";
            script.onload = resolve;
            script.onerror = () => { deckScripts.delete(name); reject(Error(name)); };
            document.head.append(script);
        }));
    }
    return deckScripts.get(name);
}

let deckWords;
async function renderDeckWords(section, scene, deck) {
    try {
        await Promise.all(["data", "pronunciations"].map(deckScript));
        if (!section.isConnected) return;
        if (!deckWords) {
            deckWords = new Map(gtaLexicon.rows.map(row => [row[0], {row}]));
            for (const word of terms) if (!deckWords.has(word.en)) deckWords.set(word.en, {word});
        }
        if (!deck.words?.every(k => deckWords.has(k)) || !deckWords.has(deck.question)) {
            const keys = [...deckWords.keys()];
            const drawn = [];
            while (drawn.length < 4) {
                const word = dailyWords.pick(keys);
                if (!drawn.includes(word)) drawn.push(word);
            }
            deck.words = drawn.slice(0, 3);
            deck.question = drawn[3];
            history.replaceState({...history.state, sceneDeck: deck}, "");
        }
        const list = section.querySelector(".word-grid");
        for (const key of deck.words) {
            const {row, word} = deckWords.get(key);
            const a = document.createElement("a");
            a.className = "word-tile";
            if (row) { a.dataset.lookupProject = "gta"; a.dataset.lookupWord = key; }
            a.href = row ? "lexicon.html#explain=" + encodeURIComponent(key) : "#word/" + word.id;
            for (const [tag, text, cls] of [["span", displayWord(key), ""], ["small", displayReading(row ? gameReadings[key] : word.ipa), ""],
                ["span", row ? conciseMeaning(row) : word.zh, "tile-gloss"]]) {
                const el = document.createElement(tag);
                if (tag === "span" && !cls) el.lang = "en";
                el.className = cls;
                el.textContent = text;
                a.append(el);
            }
            list.append(a);
        }
        const {row, word} = deckWords.get(deck.question);
        const link = section.querySelector(".open-question");
        link.href = row ? "lexicon.html#question=" + encodeURIComponent(row[0]) : "#random/" + word.id;
        const prompt = section.querySelector(".deck-prompt");
        prompt.textContent = row ? conciseMeaning(row) : word.zh;
        if (row) {
            await Promise.all(["example-translations", "extra-examples"].map(deckScript));
            const usage = await example(row);
            prompt.textContent = usage.text.replace(termPattern(row[0]), "_____");
        } else prompt.textContent = word.example.replace(/\[.*?\]/, "_____");
        prompt.lang = "en";
    } catch {
        if (!section.isConnected) return;
        const retry = document.createElement("button");
        retry.className = "text-button";
        retry.textContent = "重新载入本组";
        retry.onclick = () => renderGameScene(scene);
        section.querySelector(".deck-status").replaceChildren(retry);
    }
}

function renderGameScene(scene) {
    const previous = history.state?.sceneDeck;
    const deck = previous?.scene === scene.id && scene.terms.some(w => w.id === previous.feature)
        ? previous : {scene: scene.id, feature: dailyWords.pick(scene.terms).id};
    history.replaceState({...history.state, sceneDeck: deck}, "");
    const word = scene.terms.find(w => w.id === deck.feature);
    guide.innerHTML = '<article class="scene-deck"></article>';
    const section = guide.firstElementChild;
    section.innerHTML = `<header class="deck-header"><div><a class="crumb" href="../index.html">← 游戏图鉴</a><h1>GTA <em>VI</em></h1></div>
        <button type="button" class="solid change-deck">换一组 ↻</button></header>
        <div class="deck-spread"><section class="field-note"><p class="category">${scene.zh}</p><h2 lang="en">${scene.en}</h2>
        <p class="passage" lang="en">${scene.intro}</p>${meaning(scene.translation)}${source(scene)}</section>
        <aside class="deck-evidence"><h3>现场原文</h3>${evidence(word)}<a class="text-button" href="#word/${word.id}">查看词汇解释</a></aside></div>
        <div class="section-head"><h2 class="section-title">词条速览</h2>${lexiconLink()}</div><div class="word-grid"></div>
        <section class="deck-exercise"><h2>例句填空</h2><p class="deck-prompt"></p><a class="solid open-question">进入本题 →</a></section>
        <div class="deck-status" role="status"></div><div class="actions deck-practice">${practiceLinks(scene)}</div>`;
    section.querySelector(".change-deck").onclick = () => { location.hash = sceneLink(dailyWords.pick(scenes, scene)); };
    renderDeckWords(section, scene, deck);
}
