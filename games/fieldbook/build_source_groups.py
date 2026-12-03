"""Index records with identical complete English text before the reader paginates them."""
import argparse
import hashlib
import json
import unicodedata
from collections import defaultdict
from pathlib import Path

from build import HERE, SOURCES, display_text, records
from atomic_text import atomic_text
from pair_examples import HASHES, lines
from verify_lexicon import clean


ROOT = HERE.parents[1]
SHARDS = 16


def payload(file):
    return json.loads(file.read_text(encoding="utf8").split(" = ", 1)[1].strip().removesuffix(";"))


def verified(path, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected English source snapshot: {path}")
    return path


def corpus(game_inputs, gta_inputs):
    index = ROOT / "games/gta-vi/lexicon/source-index"
    wanted = {int(offset) for part in index.glob("*.js") for offset in payload(part)}
    for row, offset, _ in lines(verified(gta_inputs / "en.tsv", HASHES[0])):
        if offset in wanted:
            wanted.remove(offset)
            yield "gta", offset, clean(row[6])
    if wanted:
        raise ValueError("GTA source offsets no longer match the English snapshot")

    for project, (name, digest) in SOURCES.items():
        wanted = set(payload(ROOT / "games" / project / "source-ids.js"))
        for rid, en, _, _ in records(project, verified(game_inputs / name, digest)):
            if rid in wanted:
                wanted.remove(rid)
                yield project, rid, display_text(en)
        if wanted:
            raise ValueError(f"{project}: missing {len(wanted)} source records")


def shard(project, rid):
    if project == "gta":
        return rid // 1048576
    if project == "missions":
        return 0
    return sum(map(ord, rid)) % SHARDS


def sentence_key(english):
    return " ".join(unicodedata.normalize("NFC", english).split())


def write_pack(file, records):
    data = json.dumps(records, ensure_ascii=False, separators=(",", ":"))
    content = "document.currentScript.records = " + data + ";\n"
    if not file.exists() or file.read_text(encoding="utf8") != content:
        with atomic_text(file) as output:
            output.write(content)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("game_inputs", type=Path)
    parser.add_argument("gta_inputs", type=Path)
    args = parser.parse_args()
    sentences = defaultdict(list)

    for project, rid, english in corpus(args.game_inputs.resolve(), args.gta_inputs.resolve()):
        sentences[sentence_key(english)].append((project, rid))
    scenes, usage = set(), set()
    for part in (ROOT / "shared/game-words").glob("*.js"):
        for _, examples, _, evidence, metadata in payload(part).values():
            for owners, sample in examples:
                if "missions" in owners and sample[0] == "游戏画面原文":
                    scenes.add(sample[1])
            for project, (primary, _) in metadata.items():
                sample = examples[primary][1]
                if not sample[1] or (project == "missions" and sample[0] == "游戏画面原文"):
                    continue
                key = sentence_key(sample[1])
                if project != "gta" and any(sentence_key(examples[row[3]][1][1]) == key
                                            for row in evidence.get(project, [])):
                    continue
                usage.add(key)
    for english in sorted(scenes):
        sentences[sentence_key(english)].append(("missions", english))

    parts = defaultdict(dict)
    for group, entries in enumerate(items for items in sentences.values() if len(items) > 1):
        for project, rid in entries:
            parts[project, shard(project, rid)][rid] = group

    folder = ROOT / "shared/game-source-groups"
    folder.mkdir(exist_ok=True)
    sizes = {"gta": 1 + max(int(p.stem) for p in (ROOT / "games/gta-vi/lexicon/source-index").glob("*.js")),
             "missions": 1, **dict.fromkeys(SOURCES, SHARDS)}
    for project, count in sizes.items():
        for bucket in range(count):
            write_pack(folder / f"{project}-{bucket}.js", parts[project, bucket])
    # An independently chosen usage example can coincide with a source far beyond page one.
    write_pack(folder / "usage.js", {key: sentences[key] for key in sorted(usage & sentences.keys())})
    print(f"{sum(map(len, parts.values())):,} record identities for repeated English texts")


if __name__ == "__main__":
    main()
