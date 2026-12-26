"""Select complete bilingual usages from the same localized record in the pinned Xbox build."""

import argparse
import csv
import hashlib
import json
import re
from functools import lru_cache
from pathlib import Path

from verify_lexicon import contains

ROOT = Path(__file__).resolve().parents[1]
HASHES = ["4df9364d92aa2e985c2a0ff3a209f8a2854d62120246441fd6faeb958e93803c",
          "66e3a35adf6576aa93fe923c6f1b203aed62d0a14779666b76b949437cf024ff"]
MARKUP = re.compile(r"~[^~]+\~|<[^>]+>|\\[nrt]")
TOKEN = re.compile(r"[a-z]+(?:['-][a-z]+)*")
PUNCT = str.maketrans({"’": "'", "‘": "'", "‑": "-"})
VERB = re.compile(r"^(?:go|turn|look|open|find|visit|take|buy|wait|select|press|use|hold|"
                  r"drive|meet|collect|read|follow|choose|talk|check|stop|leave|you|he|she|i|"
                  r"they|we|there|it's|where|when|what|don't|get|return|reach|bring|travel)\b", re.I)
SKIP = re.compile(r"[♪♫{}]|~(?:INPUT|PAD)_|unknown language\s*:|\bin (?:spanish|creole|french|portuguese|russian)\s*:|\bspanish\s*[\])]|"
                  r"\b(?:speaks?|speaking) spanish\b|¿|¡|\b(?:hola|gracias|hermano|vamos|abuela)\b", re.I)
ACTION = re.compile(r"\b(?:aim|headshot|ammo|firearms?|gun(?:s|fire|point)?|rifles?|pistols?|bullets?|"
                    r"machineguns?|grenades?|getaway|detonat\w*|explosives?|bomb(?:s|ing|er)?|"
                    r"shoot(?:ing)?|stab(?:bing)?|shooters?|shotguns?|silencers?|suppressors?|"
                    r"kill(?:s|ing)?|knives|smuggl\w*|evade|avoid detection|bypass security|"
                    r"chokehold|snipers?|ambush|crosshairs|molotov|hack into|ransomware)\b", re.I)


def lines(path):
    with path.open("rb") as file:
        file.readline()
        for raw in file:
            row, = csv.reader([raw.decode()], delimiter="\t")
            yield row, file.tell() - len(raw), len(raw)


def clean(text):
    return " ".join(MARKUP.sub(" ", text).split())


def candidate(en, zh, kind, extended=False):
    if SKIP.search(en) or SKIP.search(zh) or ACTION.search(en) or not re.search(r"[\u3400-\u9fff]", zh):
        return None
    size = len(en.split())
    compact = size <= 55 and len(en) <= 330 and len(zh) <= 185
    if size < 2 or len(zh) < 2 or not compact and (not extended or size > 450 or len(zh) > 1100):
        return None
    if not (VERB.search(en) or (kind != "ui" and re.search(r"\b(?:i|you|we|he|she|they|my|your|i'm|it|is|got|gonna)\b|[a-z].*[.!?…]['\"]?$", en, re.I))
            or (en.endswith((".", "?", "!")) and re.search(r"\b(?:is|are|was|can|will|has|with|to)\b", en, re.I))):
        return None
    return (compact, not re.search(r"\b(fuck\w*|shit\w*|kill\w*|shoot\w*|bitch\w*)\b", en, re.I),
            not en.isupper(), -abs(8 - size), -len(en))


def build(inputs, review, private):
    import fasttext
    model = fasttext.load_model(str(inputs / "lid.176.ftz"))
    @lru_cache(maxsize=65536)
    def english(text):
        labels, scores = model.predict(text)
        return labels[0] == "__label__en" and scores[0] >= .55
    paths = [inputs / "en.tsv", inputs / "zh-game.tsv"]
    for path, digest in zip(paths, HASHES):
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Unexpected version of {path.name}")
    data = json.loads((ROOT / "lexicon/data.js").read_text(encoding="utf8")[19:-2])
    missing = {r[0]: r for r in data["rows"] if r[7] < 0 and r[0] not in data["notes"]}
    # These machine-translated sentences were flagged during bilingual review.
    # Use a compact intact game record when available, otherwise keep the existing example.
    flagged = set(json.loads((ROOT / "tools/example-review.json").read_text("utf8")))
    replacements = {r[0]: r for r in data["rows"] if r[7] >= 0 and data["examples"][r[7]][0] in flagged}
    selected = json.loads((ROOT / "tools/example-sources.json").read_text("utf8"))
    from build_lexicon import CATEGORIES, attested_forms, frequency_review, source_notes
    notes = source_notes()
    selected.update({word: form[1] for word, form in attested_forms().items() if form[1]})
    selected_rows = {r[0]: r for r in data["rows"] if r[0] in selected and r[0] not in data["notes"]}
    if selected.keys() != selected_rows.keys():
        unavailable = sorted(selected.keys() - selected_rows.keys())
        raise ValueError(f"Selected game examples lack published non-scene headwords: {unavailable}")
    targets = missing | replacements | selected_rows
    authored = {}
    for line in (ROOT / "tools/editorial.pairs").read_text(encoding="utf8").splitlines():
        if not line.strip():
            continue
        sentence, translation = line.split(" | ")
        for word in missing:
            if contains(sentence, word):
                authored.setdefault(word, [sentence, translation])
    best, scores, labels = {}, {}, {}
    first = {}
    for word in targets:
        node = first
        for token in word.split():
            node = node.setdefault(token, {})
        node[None] = word
    pinned = {}
    for word, rid in selected.items():
        pinned.setdefault(rid, []).append(word)
    for (en, eo, el), (zh, zo, zl) in zip(lines(paths[0]), lines(paths[1]), strict=True):
        if en[0] != zh[0] or en[5] != zh[5]:
            raise ValueError("Localization rows do not align: " + en[0])
        if en[5] not in CATEGORIES or SKIP.search(en[6]):
            continue
        a, b = clean(en[6]), clean(zh[6])
        tokens = TOKEN.findall(a.translate(PUNCT).lower())
        possible = set(pinned.get(en[0], ()))
        for i, token in enumerate(tokens):
            node = first.get(token)
            j = i + 1
            while node:
                if None in node:
                    possible.add(node[None])
                if j == len(tokens):
                    break
                node = node.get(tokens[j])
                j += 1
        if not possible:
            continue
        # Punctuation and sentence order can differ between localizations.
        # Only the complete pair sharing a record ID is aligned automatically.
        rank = candidate(a, b, en[5], extended=True)
        for word in possible:
            if not contains(a, word):
                continue
            if word in selected:
                # Credits may keep the English name in both locales. Only pair these
                # with an explicit Chinese annotation and a separate bilingual usage.
                annotated_label = en[0] in notes and frequency_review().get(word, {}).get("usage")
                if selected[word] == en[0] and (re.search(r"[\u3400-\u9fff]", b) or annotated_label):
                    best[word] = ([en[0], eo, el, zo, zl], [a, b])
                continue
            eligible = rank and (rank[0] or word not in replacements and word not in authored)
            if eligible and (word not in scores or rank > scores[word]) and english(a):
                scores[word] = rank
                best[word] = ([en[0], eo, el, zo, zl], [a, b])
            if en[0] == targets[word][3] or word not in labels:
                labels[word] = [word, a, b, en[4], en[5]]
    if selected.keys() - best.keys():
        raise ValueError("Selected bilingual examples not found: " + str(sorted(selected.keys() - best.keys())))
    gaps = sorted(missing.keys() - best.keys() - authored.keys())
    if review:
        review.write_text(json.dumps([labels.get(w, [w]) for w in gaps], ensure_ascii=False), encoding="utf8")
        print("Remaining for editorial examples:", len(gaps))
        return
    if gaps:
        raise ValueError(f"Missing {len(gaps)} examples, beginning with {gaps[:8]}")
    if authored.keys() - missing.keys():
        raise ValueError("Stale editorial entries: " + str(authored.keys() - missing.keys()))
    for word, (sentence, translation) in authored.items():
        if not contains(sentence, word) or not re.search(r"[\u3400-\u9fff]", translation):
            raise ValueError("Invalid editorial example: " + word)
    def assign(path, name, records):
        pairs = [json.dumps(k, ensure_ascii=False) + ":" + json.dumps(v, ensure_ascii=False, separators=(",", ":"))
                 for k, v in sorted(records.items())]
        path.write_text("const " + name + " = {\n" + ",\n".join(pairs) + "\n};\n", encoding="utf8", newline="\n")
    for word, (ref, _) in best.items():
        note = notes.get(ref[0])
        usage = frequency_review().get(word, {}).get("usage")
        if note or usage:
            ref.append(note)
        if usage:
            if not contains(usage[0], word) or not re.search(r"[\u3400-\u9fff]", usage[1]):
                raise ValueError("Invalid contextual example for game label: " + word)
            ref.append(usage)
    assign(ROOT / "lexicon/extra-examples.js", "extraExamples",
           {**authored, **{k: v[0] for k, v in best.items()}})
    if private:
        from chinese_text import simplified
        assign(private, "localGameExamples", {k: [ref[0], en, simplified(zh)] for k, (ref, (en, zh)) in best.items()})
    print(len(best), "localized examples;", len(authored.keys() - best.keys()), "editorial examples;",
          len(replacements.keys() & best.keys()), "replaced sentence-bank translations")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("--review", type=Path)
    parser.add_argument("--local-copy", type=Path)
    args = parser.parse_args()
    build(args.inputs, args.review, args.local_copy)
