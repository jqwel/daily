"""Cross-check every published word, example and byte range against its exact spelling."""

import argparse
import base64
import csv
import json
import re
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path
from publish_shards import shard_files
from source_packs import SOURCE_CHUNKS, SOURCE_CHUNK_BYTES, read_pack as load
from word_boundaries import exact_spelling


def read_record(raw, offset, size):
    assert offset >= 0 and size > 0
    raw.seek(offset)
    payload = raw.read(size)
    assert len(payload) == size and payload.endswith(b"\n"), offset
    row, = csv.reader([payload.decode()], delimiter="\t")
    assert len(row) == 8, offset
    return row


def clean(text):
    return " ".join(re.sub(r"~[^~]+~|<[^>]+>|\\[nrt]", " ", text).split())


def bilingual(word, ref, en, zh, local, notes):
    from build_lexicon import CATEGORIES
    if len(ref) == 2:
        example, translation = ref
    else:
        rid, eo, el, zo, zl = ref[:5]
        assert (ref[5] if len(ref) > 5 else None) == notes.get(rid), (word, rid)
        a, b = read_record(en, eo, el), read_record(zh, zo, zl)
        assert a[0] == b[0] == rid and a[5] == b[5] and a[5] in CATEGORIES, word
        example, translation = clean(a[6]), clean(b[6])
        if local is not None:
            from chinese_text import simplified
            assert local[word] == [rid, example, simplified(translation)], word
        if len(ref) > 6:
            assert contains(example, word) and (re.search(r"[\u3400-\u9fff]", translation) or notes.get(rid)), word
            example, translation = ref[6]
    assert contains(example, word) and re.search(r"[\u3400-\u9fff]", translation), word


def linked_translation(record):
    """Read the optional Chinese sentence from a Tatoeba example."""
    return record[4] if len(record) > 4 else None


def check(source, chinese, data, extra, local, translations):
    from build_lexicon import CATEGORIES
    seen = set()
    stats = dict(exact=0, bilingual=0, phrases=0)
    gaps = {r[0] for r in data["rows"] if r[7] < 0 and r[0] not in data["notes"]}
    flagged = set(json.loads((Path(__file__).parent / "example-review.json").read_text("utf8")))
    missing_ids = {r[0] for r in data["examples"] if not linked_translation(r)}
    assert flagged <= missing_ids, "Stale sentence review IDs"
    candidates = {r[0] for r in data["rows"] if r[7] >= 0 and data["examples"][r[7]][0] in flagged}
    selected = json.loads((Path(__file__).parent / "example-sources.json").read_text("utf8"))
    from build_lexicon import attested_forms
    selected.update({word: form[1] for word, form in attested_forms().items() if form[1]})
    assert (gaps | selected.keys()) <= extra.keys() <= (gaps | candidates | selected.keys())
    assert all(extra[word][0] == rid for word, rid in selected.items())
    if local is not None:
        assert local.keys() == {w for w, ref in extra.items() if len(ref) > 2}
    from build_lexicon import source_notes
    notes = source_notes()
    translation_ids = {str(i) for i in missing_ids}
    licensed_ids = {str(row[0]) for row in data["examples"]}
    assert translation_ids <= translations.keys() <= licensed_ids, (
        translation_ids - translations.keys(), translations.keys() - licensed_ids)
    for sentence_id, translation in translations.items():
        assert re.search(r"[\u3400-\u9fff]", translation), sentence_id
        assert not re.search(r"<unk>|[⁇\ufffd\ue000-\uf8ff]", translation), sentence_id
    with source.open("rb") as raw, chinese.open("rb") as zh:
        for word, gloss, counts, rid, category, offset, size, ix, occurrences in data["rows"]:
            assert occurrences >= sum(counts), word
            assert word not in seen and gloss and counts[category] > 0, word
            seen.add(word)
            row = read_record(raw, offset, size)
            assert row[0] == rid and row[5] == CATEGORIES[category], (word, rid)
            original = re.sub(r"~[^~]+~|<[^>]+>|\\[nrt]", " ", row[6])
            assert contains(original, word), (word, rid, "source")
            note = data["notes"].get(word)
            if note:
                assert all(note) and contains(note[3], word), (word, "scene sentence")
                assert re.search(r"[\u3400-\u9fff]", note[4]), word
                stats["exact"] += 1
                stats["bilingual"] += 1
            elif word not in extra:
                example = data["examples"][ix]
                assert contains(example[1], word), (word, example[0])
                linked = linked_translation(example)
                for record in [example, linked]:
                    if record:
                        assert record[0] > 0 and record[1] and (record[2] or record[3]), word
                stats["exact"] += 1
                text = translations.get(str(example[0]), linked[1] if linked else None)
                assert re.search(r"[\u3400-\u9fff]", text), word
                stats["bilingual"] += 1
            else:
                bilingual(word, extra[word], raw, zh, local, notes)
                stats["exact"] += 1
                stats["bilingual"] += 1
            stats["phrases"] += int(" " in word)
    assert set(data["notes"]) <= seen
    assert stats["exact"] == len(seen)
    assert stats["bilingual"] == len(seen)
    assert not (seen & {"hola", "gracias", "bueno", "hermano", "señor", "por favor", "vamos", "tia", "mima"})
    print(len(seen), "verified terms", stats)
    print(len(extra), "new bilingual examples;", sum(len(ref) > 2 for ref in extra.values()), "from localization")


@lru_cache(maxsize=None)
def spelling_pattern(word):
    return exact_spelling(word)


def contains(text, word):
    return spelling_pattern(word).search(text.translate(str.maketrans({"’": "'", "‘": "'", "‑": "-"})))


def check_frequency_review(folder, data, english, chinese, readings, slang):
    from build_lexicon import frequency_review, rejected_spellings
    from pair_examples import SKIP, lines

    review = frequency_review()
    rows = {r[0]: r for r in data["rows"]}
    assert not (rows.keys() & rejected_spellings().keys()), "Rejected standalone spelling in published index"
    examples = load(folder / "extra-examples.js")
    proofs = defaultdict(list)
    exclusions = defaultdict(list)
    for word, item in rejected_spellings().items():
        assert item["reason"] and item["records"], word
        for rid in item["records"]:
            exclusions[rid].append(word)
    for word, entry in review.items():
        if "label" in entry:
            proofs[entry["label"]].append(word)
    labels = {}
    for (en, _, _), (zh, _, _) in zip(lines(english), lines(chinese), strict=True):
        for word in exclusions.pop(en[0], ()):
            assert en[0] == zh[0] and contains(clean(en[6]), word), (word, en[0])
        if en[0] in proofs:
            assert en[0] == zh[0]
            for word in proofs[en[0]]:
                assert contains(clean(en[6]), word), (word, "bilingual label")
                labels[word] = clean(zh[6]).strip(" \t.!?…:;，。？！、；：‘’“”\"")
    assert not exclusions, "Missing source records for rejected spellings"
    with english.open("rb") as en, chinese.open("rb") as zh:
        for word, item in review.items():
            assert rows[word][1] == item["meaning"] and re.search(r"[\u3400-\u9fff]", item["meaning"]), word
            assert data["labels"][word] == item.get("display", word), word
            assert "ipa" not in item or item["ipa"] == readings[word], word
            if "register" in item:
                assert [*item["register"], "本站"] in slang[word], word
            rid, eo, el, zo, zl, *_ = examples[word]
            if "usage" in item:
                sentence, translation = item["usage"]
                assert examples[word][6] == item["usage"] and contains(sentence, word), word
                assert re.search(r"[\u3400-\u9fff]", translation), word
            assert rid == item["example"], word
            a, b = read_record(en, eo, el), read_record(zh, zo, zl)
            assert a[0] == b[0] == rid and contains(clean(a[6]), word) and not SKIP.search(a[6]), word
            spanish = re.search(r"[（(]西班牙语[）)]", b[6])
            if "englishOpening" in item:
                opening, translation = item["englishOpening"]
                assert spanish and translation and contains(opening, word), word
                assert clean(a[6]).startswith(opening), word
                assert clean(b[6][:spanish.start()]).startswith(translation), word
            else:
                assert not spanish, word
            if "records" in item:
                allowed = set(item["records"])
                assert rid in allowed and len(allowed) == len(item["records"]) == sum(rows[word][2]), word
                assert set(item.get("additional", ())) <= allowed, word
            if "label" in item:
                assert rid != item["label"] and labels[word] and labels[word] in clean(b[6]), word
    print(len(review), "frequency-reviewed bilingual entries")


def check_evidence(folder, data, english, chinese):
    from chinese_text import simplified
    display_lines = load(folder / "simplified-lines.js")
    from build_lexicon import CATEGORIES, blocks, countable_text, record_matches, trie_for

    rows = {r[0]: r for r in data["rows"]}
    trie = trie_for(rows)
    standalone = defaultdict(list)
    for word, refs in load(folder / "standalone.js").items():
        assert word in rows and 1 <= len(refs) <= 4 and len({r[0] for r in refs}) == len(refs), word
        for offset, channel in refs:
            standalone[offset].append((word, channel))
    references = defaultdict(list)
    kinds = {}
    words = set()
    for name, path in shard_files(folder / "occurrences").items():
        for word, groups in load(path).items():
            assert word in rows and word not in words and len(groups) == len(rows[word][2])
            words.add(word)
            bucket = 0
            for letter in word:
                bucket = (31 * bucket + ord(letter)) % 256
            assert int(Path(name).stem) == bucket, word
            representative = False
            for channel, encoded in enumerate(groups):
                offset = delta = shift = count = 0
                for byte in base64.b64decode(encoded, validate=True):
                    delta |= (byte & 127) << shift
                    if byte & 128:
                        shift += 7
                        continue
                    assert delta > 0, (word, offset)
                    offset += delta
                    delta = shift = 0
                    count += 1
                    assert kinds.setdefault(offset, channel) == channel, (word, offset)
                    references[offset].append(word)
                    if (channel, offset) == (rows[word][4], rows[word][5]):
                        representative = True
                assert not shift and count == rows[word][2][channel], (word, channel)
            assert representative, word
    assert words == rows.keys()
    total_links = sum(map(len, references.values()))
    occurrences = Counter()
    record_count = len(references)
    notes = 0
    from build_lexicon import source_notes
    editorial = source_notes().copy()
    private = folder / "local-source" / SOURCE_CHUNKS
    with english.open("rb") as en, chinese.open("rb") as zh:
        for name, path in shard_files(folder / "source-index" / SOURCE_CHUNKS).items():
            meta = load(path)
            offline = load(private / name) if private.is_dir() else None
            if offline is not None:
                assert offline.keys() == meta.keys(), path.name
            for key, (rid, size, channel, zo, zs, *supplement) in meta.items():
                offset = int(key)
                assert str(offset // SOURCE_CHUNK_BYTES) == Path(name).stem and kinds.pop(offset) == channel
                a, b = read_record(en, offset, size), read_record(zh, zo, zs)
                assert rid == a[0] == b[0] and a[5] == b[5] == CATEGORIES[channel], rid
                text = countable_text(rid, a[6])
                found = record_matches(blocks(text), trie, rid, text)
                if rid == "story/0074/fb29b0e5":
                    assert found.get("coochie camper") == 1 and "money" not in found, rid
                assert set(references.pop(offset)) == found.keys(), rid
                occurrences.update(found)
                original = clean(b[6])
                display = simplified(original)
                if original != display:
                    assert display_lines.pop(rid) == display, rid
                pair = [a[0], clean(a[6]), display]
                for word, expected_channel in standalone.pop(offset, []):
                    assert channel == expected_channel and pair[1].strip(" \t.!?…:;，。？！、；：‘’“”\"").casefold() == word, (word, rid)
                    assert re.search(r"[\u3400-\u9fff]", pair[2]), (word, rid)
                assert supplement or re.search(r"[\u3400-\u9fff]", pair[2]), a[0]
                if supplement:
                    notes += 1
                    assert len(supplement) == 1 and re.search(r"[\u3400-\u9fff]", supplement[0]), a[0]
                if rid in editorial:
                    assert supplement == [editorial.pop(rid)], rid
                if offline is not None:
                    assert offline[key] == pair, a[0]
    assert not references and not kinds and not standalone and not editorial
    assert not display_lines, "Unused simplified Chinese source records"
    assert all(row[8] == occurrences[word] for word, row in rows.items())
    assert list(rows) == sorted(rows, key=lambda word: (-occurrences[word], word))
    print(record_count, "verified source pairs,", total_links, "word-record links,", notes, "Chinese supplements")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("english", type=Path)
    parser.add_argument("chinese", type=Path, nargs="?")
    args = parser.parse_args()
    folder = Path(__file__).resolve().parents[1] / "lexicon"
    offline = folder / "local-game-examples.js"
    data = load(folder / "data.js")
    readings = load(folder / "pronunciations.js")
    assert readings.keys() == {r[0] for r in data["rows"]} and all(x.strip() for x in readings.values())
    assert all(not re.search("[ɹɾɫᵻɐː]", ipa) for ipa in readings.values()), "Expected broad American IPA"
    for word, ipa in {"red": "rɛd", "river": "ˈrɪvɚ", "surfer": "ˈsɝfɚ", "market": "ˈmɑrkɪt",
                      "world": "wɝld", "record": "ˈrɛkɚd, rɪˈkɔrd"}.items():
        assert readings[word] == ipa, (word, readings[word])
    slang = load(folder / "slang.js")
    assert slang.keys() <= readings.keys() and all(senses and all(s[0] and s[1] and s[2] for s in senses) for senses in slang.values())
    glosses = {r[0]: r[1] for r in data["rows"]}
    reviewed = json.loads((folder.parent / "tools/meaning-notes.json").read_text("utf8"))
    assert all(glosses.get(word) == meaning for word, meaning in reviewed.items())
    assert all(x in glosses["kinks"] for x in ("癖好", "小问题", "奇想乐队"))
    assert not any(s[0] == "常见说法" for notes in slang.values() for s in notes)
    assert slang["bruh"][0][0] == "俚语" and "粗俗" in slang["dick"][0][0]
    assert all(s[3] != "Body" for s in slang.get("body", []) if s[2] == "维基词典")
    chinese = args.chinese or args.english.with_name("zh-game.tsv")
    check_frequency_review(folder, data, args.english, chinese, readings, slang)
    check_evidence(folder, data, args.english, chinese)
    check(args.english, chinese, data,
          load(folder / "extra-examples.js"), load(offline) if offline.exists() else None,
          load(folder / "example-translations.js"))
