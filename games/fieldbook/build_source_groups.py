"""Index matching English texts and available Chinese translations before pagination."""
import argparse
import hashlib
import json
import unicodedata
from collections import defaultdict
from pathlib import Path

from build import CJK, HERE, SOURCES, display_text, records
from atomic_text import atomic_text
from evidence_data import active_source_ids
from pair_examples import HASHES, lines
from publish_shards import publish_shards, retain_shards, shard_files
from source_packs import SOURCE_CHUNKS, read_pack as payload
from verify_lexicon import clean


ROOT = HERE.parents[1]
SHARDS = 16
TRANSLATION_DEFAULTS = {"gta": True, "disco-elysium": True, "cyberpunk-2077": None, "the-sims": None}


def verified(path, digest):
    if hashlib.sha256(path.read_bytes()).hexdigest() != digest:
        raise ValueError(f"Unexpected source snapshot: {path}")
    return path


def corpus(game_inputs, gta_inputs):
    index = ROOT / "games/gta-vi/lexicon/source-index" / SOURCE_CHUNKS
    wanted = {int(offset) for part in shard_files(index).values() for offset in payload(part)}
    english = lines(verified(gta_inputs / "en.tsv", HASHES[0]))
    chinese = lines(verified(gta_inputs / "zh-game.tsv", HASHES[1]))
    for (row, offset, _), (zh, _, _) in zip(english, chinese, strict=True):
        if offset in wanted:
            if row[0] != zh[0]:
                raise ValueError(f"Mismatched GTA localization at {offset}")
            wanted.remove(offset)
            yield "gta", offset, clean(row[6]), bool(CJK.search(clean(zh[6])))
    if wanted:
        raise ValueError("GTA source offsets no longer match the English snapshot")

    for project, (name, digest) in SOURCES.items():
        folder = ROOT / "games" / project
        wanted = active_source_ids(folder)
        reviewed = payload(folder / "reviewed-lines.js")
        notes = payload(folder / "translation-notes.js")
        for rid, en, zh, _ in records(project, verified(game_inputs / name, digest)):
            if rid in wanted:
                wanted.remove(rid)
                note = notes.get(rid)
                if rid in reviewed:
                    zh = reviewed[rid][2] if not note or reviewed[rid][4] is True else ""
                translated = bool(CJK.search(zh or "") or
                                  (note and ("译" in note[0] or "简中" in note[0]) and CJK.search(note[1])))
                # The reader can fill an absent translation with the current word's local excerpt.
                status = translated if note or any(c.isalnum() for c in zh or "") else None
                yield project, rid, display_text(en), status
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


def group_sources(sentences):
    parts = defaultdict(dict)
    known = set()
    for english, entries in sentences.items():
        if len(entries) < 2:
            continue
        group = hashlib.sha256(english.encode("utf8")).hexdigest()[:16]
        if group in known:
            raise ValueError(f"Duplicate game source group ID: {group}")
        known.add(group)
        for project, rid in entries:
            parts[project, shard(project, rid)][rid] = group
    return parts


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
    translations = defaultdict(dict)

    for project, rid, english, status in corpus(args.game_inputs.resolve(), args.gta_inputs.resolve()):
        sentences[sentence_key(english)].append((project, rid))
        translations[project][rid] = status
    scenes, usage = set(), set()
    for part in shard_files(ROOT / "shared/game-words").values():
        for _, examples, _, evidence, metadata, *_ in payload(part).values():
            for owners, sample in examples:
                if "missions" in owners and sample[0] == "游戏画面原文":
                    scenes.add(sample[1])
            for project, (primary, *_) in metadata.items():
                sample = examples[primary][1]
                if isinstance(sample[0], int) or not isinstance(sample[1], str) or (project == "missions" and sample[0] == "游戏画面原文"):
                    continue
                key = sentence_key(sample[1])
                if project != "gta" and any(isinstance(en, str) and sentence_key(en) == key
                                            for row in evidence.get(project, []) if row[3] is not None
                                            for en in [examples[row[3]][1][1]]):
                    continue
                usage.add(key)
    for english in sorted(scenes):
        sentences[sentence_key(english)].append(("missions", english))

    parts = group_sources(sentences)

    folder = ROOT / "shared/game-source-groups"
    folder.mkdir(exist_ok=True)
    for project, statuses in translations.items():
        default = TRANSLATION_DEFAULTS[project]
        overrides = {rid: statuses[rid] for rid in sorted(statuses) if statuses[rid] != default}
        write_pack(folder / f"{project}-translations.js", {"default": default, "overrides": overrides})
    sizes = {"gta": 1 + max(shard("gta", rid) for rid in translations["gta"]),
             "missions": 1, **dict.fromkeys(SOURCES, SHARDS)}
    for project, count in sizes.items():
        for bucket in range(count):
            records = parts[project, bucket]
            write_pack(folder / f"{project}-{bucket}.js", dict(sorted(records.items())))
    # An independently chosen usage example can coincide with a source far beyond page one.
    write_pack(folder / "usage.js", {key: sentences[key] for key in sorted(usage & sentences.keys())})
    names = {f"{project}-translations.js" for project in translations}
    names.update(f"{project}-{n}.js" for project, count in sizes.items() for n in range(count))
    retain_shards(folder, names | {"usage.js"})
    publish_shards("shared/game-source-groups")
    print(f"{sum(map(len, parts.values())):,} record identities for repeated English texts")


if __name__ == "__main__":
    main()
