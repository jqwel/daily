export default function dateEverythingCollection(evaluate) {
    const title = "Date Everything!";
    const [entries,blockSize] = evaluate("data.js","[dateEverythingEntries,dateEverythingLocationBlockSize]");
    return {id:"date-everything",title,game:title,words:entries.map(
        ([word,ipa,meaning,en,zh,count,channels,start,sourceCount,credit])=>({
            word,count,channels,href:"index.html#entry="+encodeURIComponent(word),
            definition:{ipa,meaning,examples:[credit ? ["用法例句",en,zh,credit] : ["本站例句",en,zh]],
                sourceLocations:["games/date-everything/locations",start,blockSize],sourceCount}
        })
    )};
}
