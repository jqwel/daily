"""Index every counted occurrence and align both locales of each distinct record."""
import argparse
import base64
import hashlib
import json
import re
from array import array
from collections import Counter, defaultdict
from pathlib import Path

import fasttext
from chinese_text import simplified
from build_lexicon import CATEGORIES, corpus_forms, dictionary, frequency, frequency_review, matched_records, restricted_records, source_notes
from pair_examples import HASHES, ROOT, lines
from publish_shards import publish_shards, retain_shards
from source_packs import SOURCE_CHUNKS, SOURCE_CHUNK_BYTES, write_pack
from verify_lexicon import clean, load


SHARED_LABELS = {"atm": "自动取款机。", "vip": "贵宾。", "snapmatic": "游戏中的照片分享平台 Snapmatic。",
                 "u": "字母 U。", "am": "AM 可表示上午；简中保留原标记。",
                 "gellhorn": "地名盖尔霍恩。", "ai": "人工智能。", "app": "应用程序。"}

def standalone_key(text):
    return text.strip(" \t.!?…:;，。？！、；：‘’“”\"").casefold()


def word_bucket(word):
    bucket = 0
    for letter in word:
        bucket = (bucket * 31 + ord(letter)) % 256
    return bucket


def encode_offsets(offsets):
    """Ascending offsets per word and channel, delta-coded as unsigned varints."""
    packed = bytearray()
    last = 0
    for offset in offsets:
        delta, last = offset - last, offset
        while delta >= 128:
            packed.append((delta & 127) | 128)
            delta >>= 7
        packed.append(delta)
    return base64.b64encode(packed).decode("ascii")


def occurrences(inputs, data):
    notes = json.loads((ROOT / "tools/scene-notes.json").read_text("utf8"))
    en, es = (frequency(inputs / name) for name in ("english.msgpack.gz", "spanish.msgpack.gz"))
    terms, fallback_words = dictionary(inputs / "ecdict.csv", en, es, notes)
    model = fasttext.load_model(str(inputs / "lid.176.ftz"))
    postings = {row[0]: [array("I") for _ in row[2]] for row in data["rows"]}
    totals, accepted = Counter(), Counter()
    wanted = set()
    for _, category, _, offset, _, _, found in matched_records(inputs / "en.tsv", terms, fallback_words, en, es, model, totals, accepted):
        for word in found:
            postings[word][category].append(offset)
        if found:
            wanted.add(offset)
    if totals != data["totals"] or accepted != data["accepted"]:
        raise ValueError("Record selection changed; rebuild the lexicon first")
    for word, _, counts, _, channel, representative, *_ in data["rows"]:
        groups = postings[word]
        if list(map(len, groups)) != counts or representative not in groups[channel]:
            raise ValueError(f"Occurrence list differs from the published counts for {word}")
    return postings, wanted


def build(inputs, offline):
    folder = ROOT / "lexicon"
    paths = [inputs / "en.tsv", inputs / "zh-game.tsv"]
    for path, digest in zip(paths, HASHES):
        if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError(f"Unexpected version of {path.name}")
    data = load(folder / "data.js")
    postings, wanted = occurrences(inputs, data)
    buckets = defaultdict(dict)
    for word, groups in postings.items():
        buckets[word_bucket(word)][word] = [encode_offsets(group) for group in groups]
    for bucket, records in buckets.items():
        write_pack(folder / "occurrences", bucket, records)

    supplements = source_notes()
    scopes = restricted_records()
    used = set()
    labels = defaultdict(dict)
    bucket = None
    index, copies, simplified_lines = {}, {}, {}

    def flush():
        if index:
            write_pack(folder / "source-index" / SOURCE_CHUNKS, bucket, index)
            if offline:
                write_pack(folder / "local-source" / SOURCE_CHUNKS, bucket, copies)
            index.clear()
            copies.clear()

    for (en, offset, size), (zh, zo, zs) in zip(lines(paths[0]), lines(paths[1]), strict=True):
        if offset not in wanted:
            continue
        if en[0] != zh[0] or en[5] != zh[5]:
            raise ValueError(f"Unaligned source record at byte {offset}")
        next_bucket = offset // SOURCE_CHUNK_BYTES
        if next_bucket != bucket:
            flush()
            bucket = next_bucket
        rid = en[0]
        english, chinese = clean(en[6]), clean(zh[6])
        display = simplified(chinese)
        if display != chinese:
            simplified_lines[rid] = display
        meta = [rid, size, CATEGORIES.index(en[5]), zo, zs]
        word, translation = standalone_key(english), standalone_key(display)
        if (word in postings and (word not in scopes or rid in scopes[word])
                and len(translation) <= 32 and re.search(r"[\u3400-\u9fff]", translation)):
            sense = labels[word].setdefault(translation, [0, offset, meta[2]])
            sense[0] += 1
        if rid in supplements:
            meta.append(supplements[rid])
            used.add(rid)
        elif rid.startswith("core/0677/") and re.fullmatch(r"[A-Z]{3}", english) and chinese == english:
            meta.append(f"界面代号 {english}，简中保留这三个字母。")
        elif rid.startswith("core/1111/") and english.isupper() and chinese == english:
            meta.append("电台曲目表中的名称，游戏简中沿用原拼写。")
        elif english == chinese and word in SHARED_LABELS:
            meta.append(SHARED_LABELS[word])
        elif english == chinese and word in frequency_review() and (word not in scopes or rid in scopes[word]):
            meta.append("游戏简中保留原拼写。" + frequency_review()[word]["meaning"])
        elif english == chinese and word in corpus_forms():
            meta.append("游戏简中保留原拼写。"+corpus_forms()[word][2])
        elif not re.search(r"[\u3400-\u9fff]", chinese):
            raise ValueError(f"Missing Chinese note for {rid}")
        index[offset] = meta
        if offline:
            copies[offset] = [rid, english, display]
    flush()
    if used != supplements.keys():
        raise ValueError("Translation list contains unused record IDs")
    selected = {w: [[offset, kind] for _, offset, kind in sorted(senses.values(), key=lambda s: (-s[0], s[1]))[:4]]
                for w, senses in sorted(labels.items())}
    write_pack(folder, "standalone", selected)
    write_pack(folder, "simplified-lines", simplified_lines)
    retain_shards(folder / "occurrences", (f"{n}.js" for n in buckets))
    chunks = {offset // SOURCE_CHUNK_BYTES for offset in wanted}
    retain_shards(folder / "source-index" / SOURCE_CHUNKS, (f"{n}.js" for n in chunks))
    publish_shards("games/gta-vi/lexicon")
    print(len(postings), "words,", len(wanted), "distinct records,",
          sum(sum(row[2]) for row in data["rows"]), "word-record links")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("--local-copy", action="store_true")
    args = parser.parse_args()
    build(args.inputs, args.local_copy)
