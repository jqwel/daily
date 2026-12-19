// Read the same records as the interactive table, including the fictional annex.
export default function elementCollection(evaluate) {
    const [elements, fictional, spellings] = evaluate("data.js", "[chemicalElements, fictionalMaterials, elementSpellings]");
    const entries = elements.map(([number,symbol,word,zh,ipa]) => ({
        word, ipa, reviewId:"element-" + number, aliases:[symbol, zh, ...(spellings[symbol]?.slice(0,1) || [])],
    }));
    entries.push(...fictional.map(([word,zh,ipa,,,,,reviewId]) => ({word, ipa, reviewId, aliases:[zh]})));
    return {
        id: "elements",
        title: "元素周期表",
        definitions: [...elements.map(row=>[row[2],row[4],row[3]]),...fictional.map(row=>[row[0],row[2],row[1]])],
        examples: [...elements.map(row=>[row[9],row[10],"index.html#entry="+encodeURIComponent(row[2]),"element-" + row[0]]),
            ...fictional.map(row=>[row[5],row[6],"index.html#entry="+encodeURIComponent(row[0]),row[7]])],
        words: entries.map(entry => ({...entry, href:"index.html#entry=" + encodeURIComponent(entry.word)}))
    };
}
