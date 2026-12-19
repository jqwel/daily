"""Inventory missing word forms in the configured fieldbooks, keeping original records for editorial review."""
import argparse
from collections import Counter
import csv
import hashlib
import html
import json
from pathlib import Path
import re
import unicodedata

from build import HERE, MASK, SOURCES, SPANISH_CAPTION, matching_text, records
from build_lexicon import PUNCT
from spelling_keys import spelling_key
from word_boundaries import bounded

NUMBERED_ORDINAL = r"\d+(?:,\d{3})*(?:\.\d+)?(?i:st|nd|rd|th)"
ATOM = rf"(?:{NUMBERED_ORDINAL}|'?[^\W_]+(?:['-][^\W_]+)*'?)"
TOKEN = re.compile(bounded(ATOM, r"\w"))
LEGACY_TOKEN = re.compile(r"(?<![\w-])'?[^\W_]+(?:['-][^\W_]+)*'?(?![\w-])")
LEADING_ELISIONS = {"'cause", "'bout", "'em", "'im", "'til", "'round", "'cept", "'fore", "'twas", "'tis", "'scuse", "'course"}
NON_LEXICAL = re.compile(r"https?://\S+|www\.\S+|[@#][\w.]+|\{[^}]*\}(?:'s)?", re.I)
NON_ENGLISH_TAG = re.compile(r"^\s*\[(?!en[_-])[a-z]{2}[_-][a-z]{2}\]", re.I)


def spellings(text, token_pattern=TOKEN):
    text = NON_LEXICAL.sub(" ", html.unescape(text).translate(PUNCT))
    text = MASK.sub(" ", text)
    for match in token_pattern.finditer(text):
        word = match.group().casefold()
        if word.startswith("'") and word.endswith("'") and len(word) > 2:
            word = word[1:-1]
        elif word.startswith("'") and word not in LEADING_ELISIONS:
            word = word[1:]
        elif word.endswith("'") and not word.endswith(("in'", "s'", "ol'", "o'")):
            word = word[:-1]
        if word.isascii() and any(ch.isalpha() for ch in word):
            yield word
        elif any("LATIN" in unicodedata.name(ch, "") for ch in word):
            yield word


def report(project, folder, output):
    name, digest = SOURCES[project]
    source = (folder / name).resolve()
    if hashlib.sha256(source.read_bytes()).hexdigest() != digest:
        raise ValueError("Unexpected source snapshot: " + name)
    data = (HERE.parent / project / "data.js").read_text(encoding="utf8")
    published = {spelling_key(row[0]) for row in json.loads(data.partition(" = ")[2].strip().removesuffix(";"))}
    occurrences, lines = Counter(), Counter()
    first = {}
    for rid, original, zh, place in records(project, source):
        if SPANISH_CAPTION.search(original) or NON_ENGLISH_TAG.match(original):
            continue
        forms = Counter(spellings(matching_text(project, original)))
        for word, count in forms.items():
            if word in published:
                continue
            occurrences[word] += count
            lines[word] += 1
            first.setdefault(word, (rid, place, original, zh))
    target = output / (project + "-unlisted.tsv")
    if target.is_symlink():
        raise ValueError(target)
    with target.open("w", encoding="utf-8-sig", newline="") as stream:
        writer = csv.writer(stream, delimiter="\t", lineterminator="\n")
        writer.writerow(["词形", "出现次数", "记录数", "示例记录", "出处", "英文", "同版中文"])
        for word in sorted(occurrences, key=lambda w: (-occurrences[w], w)):
            writer.writerow([word, occurrences[word], lines[word], *first[word]])
    print(project, len(occurrences), "candidate spellings;", sum(occurrences.values()), "occurrences", flush=True)


if __name__ == "__main__":
    from report_target import report_directory

    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    parser.add_argument("sources", type=Path)
    parser.add_argument("--output", required=True, type=report_directory)
    args = parser.parse_args()
    for project in SOURCES:
        report(project, args.sources, args.output)
