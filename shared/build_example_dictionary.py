"""Attach dictionary information to attested spellings without filtering the example index."""
import argparse
import csv
import hashlib
import json
import re
import sys
from functools import lru_cache
from pathlib import Path

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE.parent / "games/gta-vi/tools"))
from build_readings import load_dictionary, reference_reading, transcriber
from chinese_text import simplified
from publish_shards import library_rows, publish_shards, shard_files
from atomic_text import atomic_text


def read_script(path):
    return json.loads(path.read_text(encoding="utf8").partition(" = ")[2].strip().removesuffix(";"))


def load_senses(path, wanted):
    entries = {}
    inflections = {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            key = row["word"].lower()
            forms = [p.partition(":") for p in row["exchange"].split("/") if ":" in p]
            needed = [(code, form) for code, _, form in forms if form in wanted and code in {"p","d","i","3","s","r","t"}]
            if key not in wanted and not needed:
                continue
            lines = [s.strip() for s in row["translation"].split(r"\n") if re.search(r"[\u3400-\u9fff]", s)]
            gloss = simplified(" / ".join(dict.fromkeys(lines)))
            if not gloss:
                continue
            if key in wanted:
                if key not in entries or row["word"] == key:
                    entries[key] = gloss
            for code, form in needed:
                tag = {"p":"过去式","d":"过去分词","i":"现在分词","3":"第三人称单数","s":"复数","r":"比较级","t":"最高级"}[code]
                inflections.setdefault(form, f"{key} 的{tag}。{gloss}")
    return inflections | entries


def wiktionary_senses(path, wanted):
    meanings = {}
    if hashlib.sha256(path.read_bytes()).hexdigest() != "640b7bac51e3149193ad49920fc6cd34b5aa7e8165f1a267fa6410335be85ac7":
        raise ValueError("Unexpected Chinese Wiktionary snapshot")
    with path.open(encoding="utf8") as stream:
        for line in stream:
            row = json.loads(line)
            head = row["word"]
            key = head.lower()
            if key not in wanted or row["lang_code"] != "en":
                continue
            found = []
            for sense in row.get("senses", []):
                for gloss in sense.get("glosses", []):
                    if re.search(r"[\u3400-\u9fff]", gloss) and "Lua错误" not in gloss:
                        found.append(simplified(gloss))
            if found:
                meanings.setdefault(key, (head, []))[1].extend(found)
    return {k: (head, " / ".join(dict.fromkeys(glosses))) for k,(head,glosses) in meanings.items()}


def grammatical_base(word, spellings):
    if word.endswith("s'"):
        return word[:-1], "的所有格，表示所属或关联"
    if word.endswith("in'") or (word.endswith("in") and word + "'" in spellings):
        return word.removesuffix("'") + "g", "的口语省音写法"
    for suffix, explanation in (("'ll","will 的缩约，表示将来"),("'ve","have 的缩约"),
                               ("'re","are 的缩约"),("'d","可缩约 had 或 would"),
                               ("'s","可表示所属，也可缩约 is 或 has")):
        base = word.removesuffix(suffix)
        if base and base != word:
            return base, f"加 {suffix} 的写法，{explanation}"
    return None


def grammatical_form(word, known, spellings):
    if re.fullmatch(r"(?:1[0-9]|20)\d0s", word):
        return f"{word[:4]} 年代。"
    form = grammatical_base(word, spellings)
    if form and known.get(form[0]):
        base, relation = form
        return f"{base} {relation}。{known[base]}"
    return ""


def build(dictionaries, cache_path=None, *, publish=True):
    terms = {row[0] for row in library_rows("examples")}
    games = {row[0].lower().replace("’","'"): " / ".join(sense for _,sense in row[2])
             for row in library_rows("games")}
    reviewed = {}
    for passage in json.loads((HERE / "example-passages.json").read_text(encoding="utf8")):
        for word, (reading, meaning) in passage.get("senses", {}).items():
            if word not in terms:
                raise ValueError(f"Spelling absent from passages: {word}")
            entry = reviewed.setdefault(word, [reading, []])
            if meaning not in entry[1]:
                entry[1].append(meaning)
    needed = terms - games.keys()
    project = json.loads((HERE / "example-words/project-senses.json").read_text(encoding="utf8"))
    bases = {form[0] for word in needed if (form := grammatical_base(word,terms))}
    wanted = needed | bases
    glosses = load_senses(dictionaries / "ecdict.csv", wanted)
    wiki = wiktionary_senses(dictionaries / "zhwiki-en.jsonl", wanted - glosses.keys() - games.keys())
    known = {key: value[1] for key,value in wiki.items()} | glosses | games
    known.update({key: value[1] for key,value in project.items()})
    contextual = json.loads((HERE / "example-words/contextual-senses.json").read_text(encoding="utf8"))
    contextual_readings = {}
    for key, entry in contextual.items():
        if isinstance(entry, str):
            known[key] = entry
        else:
            contextual_readings[key], known[key] = entry
    known.update({key: " ".join(senses) for key, (_,senses) in reviewed.items()})
    @lru_cache(maxsize=1)
    def phonetics():
        return load_dictionary(dictionaries / "en_US.txt"), transcriber()

    version = None
    previous = {}
    if cache_path is not None:
        digest = hashlib.sha256()
        for file in (Path(__file__), Path(__file__).parents[1] / "games/gta-vi/tools/build_readings.py",
                     dictionaries / "en_US.txt"):
            digest.update(file.read_bytes())
        version = digest.hexdigest()
        if cache_path.exists():
            cached = json.loads(cache_path.read_text(encoding="utf8"))
            if cached.get("version") == version:
                previous = cached["rows"]
    layout = re.search(r"const shardCounts = Object\.freeze\((\{[^\n]+\})\);", (HERE / "words.js").read_text(encoding="utf8"))
    size = json.loads(layout.group(1))["examples"]
    shards = [{} for _ in range(size)]
    gaps = 0
    saved = {}
    reused = 0
    for key in sorted(needed | reviewed.keys()):
        custom = reviewed.get(key)
        explicit_ipa = (custom and custom[0]) or contextual_readings.get(key) or project.get(key, [""])[0]
        gloss = known.get(key) or grammatical_form(key,known,terms)
        if not gloss:
            gaps += 1
        bucket = 0
        for ch in key:
            bucket = (31 * bucket + ord(ch)) % size
        form = grammatical_base(key,terms)
        source = key if key in known else form[0] if form else None
        wiki_head = None
        if source in wiki and source not in reviewed and source not in project and source not in games and source not in contextual:
            wiki_head = wiki[source][0]
        inputs = [explicit_ipa, gloss, wiki_head]
        cached = previous.get(key)
        if cached and cached[0] == inputs:
            entry = cached[1]
            reused += 1
        else:
            ipa = explicit_ipa or reference_reading(key, *phonetics())
            entry = [ipa, gloss, *([wiki_head] if wiki_head else [])]
        shards[bucket][key] = entry
        if cache_path is not None:
            saved[key] = [inputs, entry]
    current = shard_files(HERE / "example-words")
    for bucket, shard in enumerate(shards):
        path = HERE / "example-words" / f"dictionary-{bucket}.js"
        content = "document.currentScript.records = " + json.dumps(shard, ensure_ascii=False, separators=(",",":")) + ";\n"
        previous_file = current.get(path.name)
        if previous_file is None or previous_file.read_text(encoding="utf8") != content:
            with atomic_text(path) as output:
                output.write(content)
    if publish:
        publish_shards("shared/example-words")
    if cache_path is not None:
        cache_path.parent.mkdir(parents=True, exist_ok=True)
        with atomic_text(cache_path) as stream:
            json.dump({"version": version, "rows": saved}, stream, ensure_ascii=False, separators=(",", ":"))
            stream.write("\n")
    print(f"{len(terms)} indexed spellings; {len(needed)} outside the game catalogue; "
          f"{gaps} awaiting a verified standalone gloss; {reused} dictionary rows reused")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dictionaries", type=Path)
    parser.add_argument("--cache", type=Path)
    parser.add_argument("--defer-publish", action="store_true")
    args = parser.parse_args()
    build(args.dictionaries, args.cache, publish=not args.defer_publish)
