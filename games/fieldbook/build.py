"""Build offline fieldbooks from pinned game resources and licensed dictionaries."""
import argparse
import bz2
import csv
import hashlib
import html
import io
import json
import re
import sqlite3
import sys
import tarfile
from collections import Counter, defaultdict
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "gta-vi" / "tools"))
from build_lexicon import (EN_HOMOGRAPHS, FORMS, PUNCT, SPANISH, SPANISH_CAPTION, blocks, chinese,
                           frequency, inflected_gloss, matching_terms, translations, trie_for)
from chinese_text import simplified
from atomic_text import atomic_text
from build_readings import load_dictionary
import planner
import sims_strings
import fasttext
from cyberpunk_subtitles import subtitle_text
from sims_cast import name_sense, names_by_word
from spelling_keys import spelling_key
from word_boundaries import exact_spelling

SOURCES = {
    "cyberpunk-2077": ("cp-subtitles.json", "59658d908fd66530257daeb1c60092aab8fd5966439b10dac8d1e598a9b78f02"),
    "the-sims": sims_strings.SOURCE,
    "disco-elysium": ("fayde.db", "97df94a311ee164d21f288d23d2806a4250583b9a5d1036d69830c1598b1d437"),
}
CJK = re.compile(r"[\u3400-\u9fff]")
MASK = re.compile(r"<[^>]*>|\{[^}]*\}|\\[nrt]|\[[^\]]*\]")
DEBUG = re.compile(r"\[db_db\]|\b(?:debug|placeholder|locstring|todo)\b", re.I)


def display_text(original):
    """Decode the visible English used by fieldbook records and sentence grouping."""
    return html.unescape(re.sub(r"<[^>]*>", "", original))


def matching_text(project, text):
    """Expose visible game text for matching while retaining the original source."""
    if project == "the-sims":
        # Keep each selectable word, without joining mutually exclusive variants into a phrase.
        text = sims_strings.VISIBLE_VARIANT.sub(r";\1;", text)
        # Object descriptions can include a mock editorial note as visible prose.
        text = re.sub(r"\[Note: ([^\[\]\n]+)\]", r";\1;", text)
    if project == "cyberpunk-2077":
        # A visible action prompt can precede the spoken line.
        text = re.sub(r"^\[([A-Z][a-z]+ [^\[\]\n]+)\](?=\s+\S)", r";\1;", text)
        # Standalone bracketed actions are visible choices, unlike locale/control tags.
        action = re.fullmatch(r"\[([A-Z][a-z]+(?: [A-Za-z]+)*)\]", text)
        if action:
            return action[1]
    if project == "disco-elysium":
        # A single-quoted phrase may begin or end with one of the indexed words.
        text = re.sub(r"(?<![\w'])[‘']([A-Z][\w-]*(?: [A-Z][\w-]*)+)[’'](?!\w)", r"\1", text)
        # A trailing apostrophe before another word may mark clipped speech (e.g. tryna').
        text = re.sub(r"(?<![\w'])[‘']([\w-]+(?: [\w-]+)+)(?:([,.!?:;])[’'](?!\w)|[’'](?=[,.!?:;]|$))", r"\1\2", text)
        return re.sub(r"(?<![\w*])\*([^*\s](?:[^*\n]*?[^*\s])?)\*(?![\w*])", r"\1", text)
    return text


def records(project, path, *, encoded_subtitles=False):
    if project == "cyberpunk-2077":
        for key, (word, zh) in planner.labels(path.parent).items():
            yield "planner:" + key, word, zh, "官方配点器 · 2.0 专长体系"
        for key, variants in json.loads(path.read_bytes()).items():
            location = variants.get("_path", "")
            if not location or re.search(r"debug|chicken_test", location, re.I):
                continue
            unique = set()
            for gender in ("female", "male"):
                text = variants.get(gender, {}).get("text", "").strip()
                if text and text not in unique and not DEBUG.search(text):
                    unique.add(text)
                    english = text if encoded_subtitles else subtitle_text(text)
                    if english:
                        yield key + ":" + gender, english, "", location
    elif project == "the-sims":
        packs = json.loads((HERE.parent / project / "pack-sources.js").read_text(encoding="utf8").partition(" = ")[2].strip().removesuffix(";"))
        for key, text in sims_strings.records(path.read_bytes()):
            if not DEBUG.search(text):
                related = {packs["files"][i].split("/")[0] for i in packs["keys"].get(key, [])}
                if key in packs["contexts"]:
                    related.add(packs["contexts"][key])
                location = "The Sims 4 · 1.128.90" + "".join(" · " + packs["packs"][p] for p in sorted(related))
                yield key, text, "", location
    else:
        with sqlite3.connect(path.as_uri() + "?mode=ro", uri=True) as db:
            for conv, line, text, zh, title, actor in db.execute("""
                SELECT d.conversation_id,d.incid,d.dialoguetext,t.string,c.title,a.name
                FROM dialogues d JOIN dialogue_translations t ON t.dialogue_id=d.id AND t.language='ZH-sg'
                JOIN conversations c ON c.id=d.conversation_id JOIN actors a ON a.id=d.actor_id
                WHERE d.dialoguetext <> '' AND t.string <> '' ORDER BY d.id"""):
                yield f"{conv}/{line}", text, simplified(zh), title + " · " + actor
            speakers = {row[0] for row in db.execute("SELECT DISTINCT actor_id FROM dialogues WHERE dialoguetext <> ''")}
            for aid, name, zh in db.execute("""SELECT a.id,a.name,t.string FROM actors a
                JOIN actor_translations t ON a.id=t.actor_id AND t.language='ZH-sg' ORDER BY a.id"""):
                location = "说话人及技能" if aid in speakers else "未关联对白的资源标签"
                yield "actor/" + str(aid), name, simplified(zh), location


def dictionary(path, ipa, en, es):
    meanings = {}
    exchanges = {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            word = "i" if row["word"] == "I" else row["word"]
            if not re.fullmatch(r"[a-z]+(?:['-][a-z]+)*(?: [a-z]+(?:['-][a-z]+)*){0,4}", word):
                continue
            parts = word.split()
            if any(p not in ipa or p not in en or (p not in EN_HOMOGRAPHS and
                   (p in SPANISH or en[p] + 12 >= es.get(p, 999))) for p in parts):
                continue
            gloss = chinese(row["translation"])
            if gloss and not re.search(r"缩写|\[网络\]", gloss):
                meanings[word] = gloss
                exchanges[word] = dict(part.split(":", 1) for part in row["exchange"].split("/") if ":" in part)
                if word not in ipa:
                    ipa[word] = [" ".join(ipa[p][0] for p in parts)]
    original = meanings.copy()
    for word, forms in exchanges.items():
        base = forms.get("0")
        if base not in original or base == word:
            continue
        codes = [c for c in FORMS if c in forms.get("1", "") and exchanges[base].get(c) == word]
        if codes:
            meanings[word] = inflected_gloss(original[word], base, codes, original[base])
    meanings.update({
        "i":"第一人称单数主格，我。", "a":"不定冠词，表示一个、一种，或某个未特指的人或事物。",
        "the":"定冠词，指出双方知道、已经提过或在语境中可以确定的事物。",
        "an":"不定冠词，用在以元音音素开头的词前，表示一个或一种。",
        "and":"和、与；连接动作或分句时也可表示然后、而且。", "is":"be 的第三人称单数现在式，表示身份或状态，也可构成进行时和被动语态。",
        "will":"将、会；愿意；作名词也指意志、意愿或遗嘱。",
    })
    return meanings


def bilingual_examples(folder, meanings):
    # Prefer examples whose directly linked Chinese translation also contains a dictionary gloss.
    with tarfile.open(folder / "tatoeba.tar.bz2") as archive:
        with io.TextIOWrapper(archive.extractfile("sentences_CC0.csv"), encoding="utf8") as file:
            cc0 = {line.split("\t", 1)[0] for line in file if "\teng\t" in line or "\tcmn\t" in line}
    paired = translations(folder, cc0)
    # Previously published site translations are keyed by Tatoeba sentence ID, independent of any game.
    published = (HERE.parent / "gta-vi/lexicon/example-translations.js").read_text(encoding="utf8")
    site = json.loads(published.partition(" = ")[2].strip().removesuffix(";"))
    corrections = json.loads((HERE / "example-translations.json").read_text(encoding="utf8"))
    anchors = {word: set(re.findall(r"[\u3400-\u9fff]{2,}", gloss)) for word, gloss in meanings.items()}
    trie = trie_for(anchors)
    best = {}
    with bz2.open(folder / "examples.tsv.bz2", "rt", encoding="utf8") as source:
        for line in source:
            sid, lang, text, author, *_ = line.rstrip("\n").split("\t")
            zh = paired.get(sid)
            if lang != "eng" or not 3 <= len(text.split()) <= 20 or not text.endswith((".", "!", "?")):
                continue
            if any(c in text for c in "<>{}[]=*/@") or len(text) > 150:
                continue
            translation = corrections.get(sid) or (zh[1] if zh else site.get(sid, ""))
            if sid not in cc0 and author in ("", "\\N"):
                continue
            for word in set(matching_terms(blocks(text), trie)):
                overlap = any(a in translation for a in anchors[word])
                priority = (not bool(zh), not bool(translation), not overlap, sid not in cc0, abs(len(text.split()) - 8), int(sid))
                if word not in best or priority < best[word][0]:
                    credit = [int(sid), author, int(sid in cc0), *((zh[0], zh[2], zh[3]) if zh and sid not in corrections else (None, "", 0))]
                    best[word] = (priority, [text, translation, credit])
    return {w: v[1] for w, v in best.items()}


def write_data(path, name, rows):
    compact = lambda v: json.dumps(v, ensure_ascii=False, separators=(",", ":"))
    content = "const " + name + " = [\n" + ",\n".join(map(compact, rows)) + "\n];\n"
    with atomic_text(path) as output:
        output.write(content)

def excerpt(text, word):
    if len(text) <= 250:
        return text
    punctuation = str.maketrans({"’": "'", "‘": "'", "‐": "-", "‑": "-"})
    # Keep indices aligned with the original while distinguishing potter from potter’s.
    match = exact_spelling(word).search(text.translate(punctuation))
    if not match:
        return ""
    start = max(0, match.start() - 48)
    end = min(len(text), match.end() + 54)
    # Keep the boundary words intact; clipped strings otherwise create fake headwords.
    punctuation = "'’‘-‐‑"
    while start and (text[start - 1].isalnum() or text[start - 1] in punctuation):
        start -= 1
    while end < len(text) and (text[end].isalnum() or text[end] in punctuation):
        end += 1
    # A template field is displayed as one unit, including adjacent gender variants.
    for field in re.finditer(r"(?:\{[^{}]*\})+", text):
        if field.start() < start < field.end():
            start = field.start()
        if field.start() < end < field.end():
            end = field.end()
    return ("…" if start else "") + text[start:end].strip() + ("…" if end < len(text) else "")


def reviewed_translations(notes):
    translations = {}
    for item in notes:
        for rid, translation in item["refs"].items():
            if translation and translations.setdefault(rid, translation) != translation:
                raise ValueError(f"Conflicting translations for {rid}: {item['word']}")
    return translations


def build(project, source, language, meanings, examples, ipa):
    folder = HERE.parent / project
    notes = json.loads((folder / "reviewed.json").read_text(encoding="utf8"))
    notes_file = folder / "translation-notes.js"
    translations_by_source = json.loads(notes_file.read_text(encoding="utf8").partition(" = ")[2].strip().removesuffix(";")) if notes_file.exists() else {}
    derived = json.loads((folder / "corpus-forms.json").read_text(encoding="utf8"))
    reviewed = {}
    name_only = set()
    for word, (display, reading, gloss, rid, *translation) in derived.items():
        metadata = translation.pop() if translation and isinstance(translation[-1], dict) else {}
        if metadata.get("onlyRefs"):
            name_only.add(word)
        reviewed[word] = {"word": display, "ipa": reading, "meaning": gloss,
                          "refs": metadata.get("refs", {rid: translation[0] if translation else ""}),
                          "scene": metadata.get("scene", ""), "example": metadata.get("usage"),
                          "excerptRefs": set(metadata.get("excerptRefs", [])),
                          "origin": metadata.get("origin", translation[1] if len(translation) > 1 else False)}
    reviewed.update({spelling_key(n["word"]): n for n in notes})
    name_only.difference_update(spelling_key(n["word"]) for n in notes)
    if project == "cyberpunk-2077":
        for word, item in planner.entries(source.parent, ipa, meanings).items():
            if word in reviewed:
                reviewed[word]["refs"].update(item["refs"])
                reviewed[word]["meaning"] += " " + item["meaning"]
            else:
                reviewed[word] = item
    candidates = meanings.keys() | reviewed.keys()
    name_rows = {}
    name_evidence = defaultdict(list)
    name_uses = {}
    if project == "the-sims":
        for word, witnesses in names_by_word().items():
            if word in candidates:
                entry = name_sense(witnesses)
                name_uses[word] = entry
                for rid, label in entry[-1]["refs"].items():
                    name_rows[rid] = (word, label)
    trie = trie_for(candidates)
    punctuated = defaultdict(list)
    pinned_by_source = defaultdict(list)
    for word in reviewed:
        for rid in reviewed[word]["refs"]:
            pinned_by_source[rid].append(word)
        if blocks(word) != [word.split()]:
            pattern = exact_spelling(word)
            anchor = re.search(r"\w+", word)
            punctuated[anchor[0].casefold() if anchor else ""].append((word, pattern))
    counts, evidence, best = Counter(), {}, {}
    scenes = defaultdict(list)
    ids = []
    links = defaultdict(list)
    channels = Counter()
    supplemental = {}
    site_labels = reviewed_translations(notes)
    for rid, original, zh, location in records(project, source):
        # "Trailblazer description [PH]" is a placeholder for missing copy.
        if project == "the-sims" and rid == "0x185CB333":
            continue
        if rid.startswith("planner:"):
            supplemental[rid] = [rid, original, zh or site_labels.get(rid,""), location, bool(zh)]
        if SPANISH_CAPTION.search(original):
            continue
        original = display_text(original)
        # An interpolated Sim name can split two words that never form a phrase on screen.
        line = MASK.sub(";", matching_text(project, original)).strip()
        groups = blocks(line)
        matches = Counter(matching_terms(groups, trie))
        name_field = name_rows.get(rid)
        if name_field:
            name, label = name_field
            if spelling_key(original) != name:
                raise ValueError(f"{rid}: character field disagrees with its English string: {original}")
            matches[name] = 1
            site_labels.setdefault(rid, label)
        # All four Disco records say "black body bag". The adjective modifies "body bag".
        if project == "disco-elysium" and rid in {"627/187", "627/242", "627/263", "627/348"}:
            matches.pop("black body", None)
        # In these noun phrases the colour or clarity modifies the following noun.
        if project == "disco-elysium" and rid == "982/2":
            matches.pop("in the clear", None)
        if (project, rid) in {("disco-elysium", "360/64"), ("the-sims", "0x0639D19B")}:
            matches.pop("in the red", None)
        literal_line = line.translate(PUNCT)
        # A reviewed spelling can be quoted as dialogue, including punctuation inside
        # the quotes. Check those witnesses directly without changing the displayed line.
        for word in pinned_by_source.get(rid, ()):
            if word not in matches:
                hits = len(exact_spelling(word).findall(literal_line))
                if not hits and project == "disco-elysium":
                    # The reviewed word may begin a longer quotation whose closing
                    # quote is followed by more prose, e.g. 'mucilaginous allies' in…
                    quoted = rf"(?<![\w'])'{re.escape(word)}(?= [\w-]+(?: [\w-]+)*'(?!\w))"
                    hits = len(re.findall(quoted, literal_line, re.I))
                if hits:
                    matches[word] = hits
        for token in {t.casefold() for t in re.findall(r"\w+", literal_line)} | {""}:
            for word, pattern in punctuated.get(token, ()):
                hits = len(pattern.findall(literal_line))
                if hits:
                    matches[word] = hits
        for word in name_only.intersection(matches):
            if rid not in reviewed[word]["refs"]:
                del matches[word]
        if not matches:
            continue
        pinned = [w for w in matches if rid in reviewed.get(w, {}).get("refs", {})]
        if name_field:
            pinned.append(name_field[0])
        plain = " ".join(line.split())
        if not plain:
            continue
        if language.predict(plain)[0][0] != "__label__en":
            # Short menu labels and speaker names are reliable when explicitly reviewed.
            matches = {w: matches[w] for w in pinned}
        if not matches:
            continue
        source_index = len(ids)
        ids.append(rid)
        if name_field:
            name_evidence[name_field[0]].append([rid, original, site_labels[rid], location, False])
        for word, n in matches.items():
            channels[word] |= 2 if rid.startswith(("planner:", "actor/")) or (project == "the-sims" and location.count(" · ") > 1) else 1
            links[word].append(source_index)
            counts[word] += n
            if word in reviewed and rid in reviewed[word]["refs"]:
                reviewed_line = site_labels.get(rid) or reviewed[word]["refs"][rid]
                origin = True if zh else False if site_labels.get(rid) else reviewed[word].get("origin", False)
                if not zh and not site_labels.get(rid) and rid in reviewed[word].get("excerptRefs", ()):
                    origin = "excerpt"
                scenes[word].append([rid, original, zh or reviewed_line, location, origin])
            if word in reviewed:
                continue
            if name_field and name_field[0] == word:
                continue
            score = (not (3 <= len(plain.split()) <= 20 and plain.endswith((".", "!", "?"))),
                     bool(zh) and not CJK.search(zh),
                     not bool(zh and any(s in zh for s in re.findall(r"[\u3400-\u9fff]{2,}", meanings[word]))),
                     len(plain) > 140, abs(len(plain.split()) - 8), rid)
            if word not in best or score < best[word]:
                best[word] = score
                evidence[word] = [rid, original, zh or site_labels.get(rid, ""), location, bool(zh)]
    rows = []
    for word, count in sorted(counts.items(), key=lambda pair: (-pair[1], pair[0])):
        if word in reviewed:
            item = reviewed[word]
            missing = item["refs"].keys() - {row[0] for row in scenes[word]}
            if missing:
                raise ValueError(f"{project}: {word}: missing source {missing}")
            sample = scenes[word][0]
            example = item["example"] or [sample[1], sample[2], "source"]
            if not item["example"] and sample[0].startswith("actor/") and spelling_key(sample[1]) == word:
                example = [f'The dialogue label reads “{sample[1]}”.', f"这段对白的标签是「{sample[2]}」。", None]
            rows.append([item["word"], item["ipa"], item["meaning"], example, count, item["scene"], scenes[word]])
        elif word in name_evidence and word not in evidence:
            display, meaning, _, _, _, metadata = name_uses[word]
            rows.append([display, ", ".join(ipa[word]), meaning, metadata["usage"], count,
                         metadata["scene"], name_evidence[word].copy()])
        else:
            # Keep corpus excerpts short. The source locator provides the surrounding context.
            sample = evidence[word]
            example = examples.get(word)
            if not example:
                # Labels and sentence fragments alone cannot serve as full examples.
                if best[word][0] or len(sample[1]) > 150 or any(c in sample[1] for c in "<>{}[]"):
                    continue
                translated = translations_by_source.get(sample[0])
                example = [sample[1], translated[1] if translated else sample[2], "source"]
            # A full-record translation must stay paired with its complete English source.
            if not sample[2]:
                sample[1] = excerpt(sample[1], word)
            if not sample[1]:
                continue
            rows.append(["I" if word == "i" else word, ", ".join(ipa[word]), meanings[word], example, count, "", [sample]])
    if reviewed.keys() - counts.keys():
        raise ValueError(str(reviewed.keys() - counts.keys()))
    for row in rows:
        word = spelling_key(row[0])
        if word in name_evidence and word not in name_only:
            meaning = name_uses[word][1]
            if meaning not in row[2]:
                row[2] += " " + meaning
            included = {ref[0] for ref in row[6]}
            row[6].extend(ref for ref in name_evidence[word] if ref[0] not in included)
        row.append(channels[word])
    write_data(folder / "data.js", "gameEntries", rows)
    write_data(folder / "source-ids.js", "gameSourceIds", ids)
    if supplemental:
        (folder / "supplement.js").write_text("const gameSupplement = " +
            json.dumps(supplemental, ensure_ascii=False, separators=(",", ":")) + ";\n", encoding="utf8", newline="\n")
    shards = defaultdict(dict)
    for index, row in enumerate(rows):
        locators = links[spelling_key(row[0])]
        shards[index // 128][row[0]] = [n - prev for n, prev in zip(locators, [0] + locators)]
    out = folder / "evidence"
    out.mkdir(exist_ok=True)
    for shard, entries in shards.items():
        body = ",\n".join(json.dumps(word, ensure_ascii=False) + ":" + json.dumps(deltas, separators=(",", ":"))
                           for word, deltas in entries.items())
        with atomic_text(out / f"{shard}.js") as output:
            output.write(f"gameEvidence[{shard}] = {{\n{body}\n}};\n")
    for old in out.glob("*.js"):
        if old.stem.isdecimal() and int(old.stem) not in shards:
            old.unlink()
    print(project, len(rows), "terms,", len(ids), "matching source records,", len(reviewed), "editorial entries", flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", type=Path)
    parser.add_argument("dictionaries", type=Path)
    parser.add_argument("--project", choices=tuple(SOURCES))
    args = parser.parse_args()
    paths = {}
    for project, (name, digest) in SOURCES.items():
        if args.project and project != args.project:
            continue
        path = (args.sources / name).resolve()
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError("Wrong snapshot: " + name)
        paths[project] = path
    en, es = (frequency(args.dictionaries / (lang + ".msgpack.gz")) for lang in ("english", "spanish"))
    ipa = load_dictionary(args.dictionaries / "en_US.txt")
    meanings = dictionary(args.dictionaries / "ecdict.csv", ipa, en, es)
    examples = bilingual_examples(args.dictionaries, meanings)
    language = fasttext.load_model(str(args.dictionaries / "lid.176.ftz"))
    for project, path in paths.items():
        build(project, path, language, meanings, examples, ipa)


if __name__ == "__main__":
    main()
