const gameBook = {
    "id": "the-sims",
    "title": "模拟人生 4",
    "sourceScripts": ["translation-notes.js", "pack-sources.js"],
    "sourceIdPageSize": 8192,
    "sourceIdEncoding": "uint32-hex",
    "reviewedLineShards": 64,
    reviewedLineBucket(id) {
        return ((Number(id)>>>24)*this.reviewedLineShards)>>>8;
    },
    "edition": "1.128.90 英文界面、生活互动与资料片场景",
    "url": "https://github.com/BigBadBleuCheese/Sims-4-Tuning/tree/de2474f10552809be14a92b286734a73f2c8c89e",
    "raw": "https://raw.githubusercontent.com/BigBadBleuCheese/Sims-4-Tuning/de2474f10552809be14a92b286734a73f2c8c89e/S4S%20Style/Reference%20-%20All%20Strings.txt"
};
