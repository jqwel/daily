// Shared source for the map's random actions and the cross-project word index.
function atlasWordCatalogue(edition, places, supplements, media) {
  const byId = new Map(places.map(p => [p.id, p]));
  const owners = new Map(edition.places.map(p => [p.gameId, p.id]));
  const words = new Map();
  function add(en, zh, ipa, id, kind) {
    if (!en || !zh || !id) return;
    const key = dailyWords.key(en);
    if (!words.has(key)) words.set(key, {en, zh, ipa, id, kind, owners: new Set()});
    if (id !== "core") words.get(key).owners.add(id);
  }
  for (const p of [...edition.places, ...places]) {
    const reference = edition.names[p.id];
    const geo = byId.get(p.id);
    add(p.name, reference?.zh, p.gameIpa || geo?.ipa, p.id, "place");
    if (p.capital) {
      const capitals = p.capital.split(" · ");
      const translations = (p.capitalReading?.[1] || reference?.capitalZh || "").split(/\s*[·／]\s*/);
      const ipa = (p.capitalReading?.[0] || geo?.capitalIpa || "").split(" · ");
      capitals.forEach((c, i) => add(c, translations[i] || translations[0], ipa[i], p.id, "capital"));
    }
    for (const clue of p.clues || []) {
      const w = edition.vocabulary.glossary[clue];
      if (w) add(w.en, w.zh, w.ipa, p.id, "clue");
    }
  }
  for (const p of edition.pins) {
    const info = edition.landmarks[p.key];
    if (info) add(p.target, info.zh, info.ipa, p.placeId, "sight");
  }
  for (const w of [...Object.values(edition.vocabulary.core), {en:"region", zh:"地区", ipa:"/ˈridʒən/"}])
    add(w.en, w.zh, w.ipa, "core", "core");
  for (const s of edition.souvenirs) add(s.english, s.chinese, s.ipa, owners.get(s.placeId), "souvenir");
  for (const [id, groups] of Object.entries(supplements))
    for (const [group, entries] of Object.entries(groups))
      for (const [en, zh, url] of entries) add(en, zh, media[url]?.ipa, id, group === "cities" ? "place" : "sight");
  return words;
}
