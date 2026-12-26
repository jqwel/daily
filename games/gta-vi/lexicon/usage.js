"use strict";

function displayReading(ipa) {
    return ipa.split(", ").map(reading => "/" + reading + "/").join(" · ");
}

function registerSenses(word) {
    return Object.hasOwn(gameSlang, word) ? gameSlang[word] : [];
}

function conciseMeaning(row) {
    const first = registerSenses(row[0])[0];
    if (!first || first[2] !== "本站" || row[1].includes(first[1]) || row[1].includes("（" + first[0] + "）") || row[0] === "bruh") return row[1];
    return row[1] + " · " + first[0] + "：" + first[1];
}

function registerPanel(word) { return gameLexiconUI.registerPanel(registerSenses(word)); }

async function example(row, {includeGameLabel = false} = {}) {
    const note = gtaLexicon.notes[row[0]];
    if (note) return {text: note[3], translation: note[4]};
    if (Object.hasOwn(extraExamples, row[0])) {
        const extra = extraExamples[row[0]];
        if (extra.length === 2) return {text: extra[0], translation: extra[1]};
        if (extra[6] && !includeGameLabel) return {text:extra[6][0], translation:extra[6][1]};
        const [text, translation] = await gameExamples.pair(row[0], extra);
        if (!termPattern(row[0]).test(text) || !translation) throw Error("例句与词条不匹配");
        return {text, translation, game: true, note: extra[5], usage:extra[6]};
    }
    const record = gtaLexicon.examples[row[7]];
    if (!record) return null;
    const translation = exampleTranslations[record[0]];
    return {text: record[1], translation: translation ?? record[4]?.[1],
        reviewedTranslation: Boolean(translation && record[4]), record: translation ? record.slice(0,4) : record};
}

function termPattern(word) { return gameLexiconUI.pattern(word); }

const gameNames = {megamundo:"Megamundo", snapmatic:"Snapmatic", waink:"WAiNK", buckme:"BuckMe", jason:"Jason",
        lucia:"Lucia", lu:"Lu", leonida:"Leonida", vcpd:"VCPD", dwnply:"DWNPLY", dacitycoin:"DacityCoin", peekhole:"PeekHole",
        gellhorn:"Gellhorn", cellerica:"Cellerica", duval:"Duval", yasmani:"Yasmani", mattia:"Mattia", sprunk:"Sprunk",
        vc:"VC", ai:"AI", tv:"TV", dna:"DNA", atm:"ATM", vip:"VIP", dm:"DM", fyi:"FYI",
        nate:"Nate", marv:"Marv", bea:"Bea", clair:"Clair", dru:"Dru", theo:"Theo", eloise:"Eloise",
        trav:"Trav", ye:"Ye", madd:"Madd", jer:"Jer", rog:"Rog", hermes:"Hermes", petri:"Petri",
        vips:"VIPs", tvs:"TVs", djs:"DJs", ndas:"NDAs", ieds:"IEDs", nfts:"NFTs", stis:"STIs",
        emps:"EMPs", faqs:"FAQs", rvs:"RVs", hwy:"Hwy", oct:"Oct", feb:"Feb", thur:"Thur"};

function displayWord(word) {
    if (Object.hasOwn(gtaLexicon.labels, word)) return gtaLexicon.labels[word];
    return Object.hasOwn(gameNames,word) ? gameNames[word] : word.replace(/\bi\b/g, "I");
}

function gameFrequencyScale(rows) {
    return dailyWords.frequencyScale(rows.map(row => row[8]));
}
