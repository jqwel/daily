export default function gameCollection(evaluate) {
    const {id, title} = evaluate("book.js", "gameBook");
    const rows = evaluate("data.js", "gameEntries");
    const registers = evaluate("../fieldbook/lexicon-ui.js","gameLexiconUI.editorialRegisters");
    const [translate,translationNote,evidenceBucket] = evaluate("../fieldbook/evidence.js",
        "[gameSources.translation,gameSources.translationNote,fieldbookEvidenceBucket]");
    const notes = evaluate("translation-notes.js", "gameTranslationNotes", {});
    const reviewed = Object.fromEntries(rows.flatMap(row=>row[6])
        .filter(sample=>sample[2] && (sample[4] === false || sample[4] === "excerpt")).map(sample=>[sample[0],sample]));
    const postings = new Map();
    return {id, title, game:title, reviewed, words:rows.map(([word,ipa,meaning,example,count,scene,samples,mask]) => {
        const shard = evidenceBucket(word);
        if (!postings.has(shard))
            postings.set(shard,evaluate("evidence/"+shard+".js","gameEvidence["+shard+"]",undefined,{gameEvidence:{}}));
        const [en,zh,credit] = example;
        const translations = samples.map(row=>translate(row,translationNote(notes,row)));
        const quotes = samples.map((row,i) => {
            const {zh,label,note} = translations[i];
            const chinese = zh || note?.[1];
            const quote = ["游戏原文 · " + (zh ? label : note[0]),row[1],chinese];
            if (zh && note?.[1] && note[1] !== chinese) quote.push(null,null,note);
            return quote;
        });
        let primary = -1;
        if (credit === "source") {
            // An editorial translation can change the quote while the saved example still carries its original text.
            primary = samples.findIndex(row=>row[1]===en && row[2]===zh);
            if (primary < 0) primary = quotes.findIndex(q=>q[1]===en && (q[2]===zh || q[5]?.[1]===zh));
        }
        if (primary < 0) {
            primary = 0;
            const excerpt = credit === "source" && quotes.find(q=>q[1].includes(en) && q[2].includes(zh));
            const type = excerpt ? excerpt[0] : credit === "source" ? "游戏原句"
                : Array.isArray(credit) ? "用法例句" : "本站例句";
            quotes.unshift([type,en,zh,...(Array.isArray(credit) ? [credit] : [])]);
        }
        // Text already lives in the merged examples. Keep only its position and source locator.
        const evidence = samples.map(([rid,,,place,origin],i)=>
            [rid,place,translations[i].zh ? origin : null,quotes.length-samples.length+i]);
        const channels = mask ?? samples.reduce((v,s)=>v | (/^(planner:|actor\/)/.test(s[0]) ? 2 : 1),0);
        return {word, count, scene, channels, href:"index.html#entry=" + encodeURIComponent(word),
            definition:{ipa,meaning,examples:quotes,evidence,primary,sourceCount:postings.get(shard)[word].length,registers:registers(meaning)}};
    })};
}
