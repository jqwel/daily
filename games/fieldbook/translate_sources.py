"""Translate unpaired source excerpts locally. Resume by exact source text using an SQLite cache."""
import argparse
import hashlib
import json
import re
import sqlite3
import sys
from pathlib import Path

import ctranslate2
import sentencepiece as spm

GAMES = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(GAMES / "gta-vi" / "tools"))
from chinese_text import simplified
from atomic_text import atomic_text
MODEL_HASH = "327584c20bb83c7e89d595bcfa30b6ef3771c10816f707e892c4bbb1f808a8fb"


def read(path):
    return json.loads(path.read_text(encoding="utf8").split(" = ", 1)[1].rstrip(";\n"))


PROJECTS = ("cyberpunk-2077", "the-sims", "disco-elysium")

def notes_for(game):
    path = GAMES / game / "translation-notes.js"
    return read(path) if path.exists() else {}


def export(cache, reviewed):
    corrections = json.loads(Path(__file__).with_name("example-translations.json").read_text(encoding="utf8"))
    for game in PROJECTS:
        path = GAMES / game / "data.js"
        rows = read(path)
        notes = notes_for(game)
        for row in rows:
            for sample in row[6]:
                if sample[1] in reviewed and (not sample[2] or sample[4] is False or sample[4] in ("machine", "excerpt")):
                    sample[2], sample[4] = reviewed[sample[1]], False
                if sample[2] or sample[0] in notes:
                    continue
                found = cache.execute("SELECT translation FROM excerpts WHERE english=?", (sample[1],)).fetchone()
                if not found:
                    raise ValueError(f"Missing Chinese excerpt: {game} {sample[0]} {sample[1]}")
                sample[2], sample[4] = simplified(found[0]), "machine"
            example = row[3]
            if len(example) > 2 and isinstance(example[2], list):
                credit = example[2]
                corrected = corrections.get(str(credit[0]))
                if corrected and (not credit[3] or corrected != example[1]):
                    example[1] = corrected
                    credit[3:] = [None, "", 0]
            if len(example) > 2 and example[2] == "source":
                paired = next((sample for sample in row[6] if sample[1] == example[0]
                               and re.search(r"[\u3400-\u9fff]", sample[2]) and sample[4] != "excerpt"), None)
                if paired:
                    note = notes.get(paired[0])
                    example[1] = note[1] if note and note[0] == "本站校译" else paired[2]
                elif game in {"cyberpunk-2077", "the-sims"} and example[0] in reviewed:
                    example[1] = reviewed[example[0]]
            if not example[1]:
                found = cache.execute("SELECT translation FROM excerpts WHERE english=?", (row[3][0],)).fetchone()
                if not found:
                    raise ValueError(f"Missing bilingual example: {game} {row[0]}")
                row[3][1] = found[0]
            row[3][1] = simplified(row[3][1])
        with atomic_text(path) as output:
            output.write("const gameEntries = [\n" + ",\n".join(
                json.dumps(row, ensure_ascii=False, separators=(",", ":")) for row in rows) + "\n];\n")


def cache_translations(model, cache, sentences):
    if hashlib.sha256((model / "model.bin").read_bytes()).hexdigest() != MODEL_HASH:
        raise ValueError("Unexpected translation model; see SOURCES.md")
    source = spm.SentencePieceProcessor(model_file=str(model / "source.spm"))
    target = spm.SentencePieceProcessor(model_file=str(model / "target.spm"))
    tr = ctranslate2.Translator(str(model), device="cpu", compute_type="int8", inter_threads=2, intra_threads=4)
    with sqlite3.connect(cache) as db:
        db.execute("CREATE TABLE IF NOT EXISTS excerpts(english TEXT PRIMARY KEY, translation TEXT NOT NULL)")
        done = {row[0] for row in db.execute("SELECT english FROM excerpts")}
        missing = set(sentences) - done
        queue = sorted(missing, key=lambda s:(len(s), s))
        for start in range(0,len(queue),192):
            lines = queue[start:start+192]
            tokens = [[">>cmn_Hans<<", *source.encode(line, out_type=str), "</s>"] for line in lines]
            translated = tr.translate_batch(tokens, beam_size=2, max_batch_size=32, max_decoding_length=144)
            records = []
            for en, pred in zip(lines, translated, strict=True):
                zh = simplified(target.decode(pred.hypotheses[0])).strip()
                zh = re.sub(r"(?<=[\u3400-\u9fff])\s+(?=[\u3400-\u9fff])", "", zh)
                if re.search(r"[\u3400-\u9fff]",zh):
                    records.append((en, zh))
            db.executemany("INSERT INTO excerpts VALUES(?,?)",records)
            db.commit()
            if start % 960 == 0:
                print(min(start+len(lines),len(queue)), "/", len(queue), flush=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("model", type=Path)
    parser.add_argument("cache", type=Path)
    args = parser.parse_args()
    missing = set()
    for game in PROJECTS:
        notes = notes_for(game)
        for row in read(GAMES/game/"data.js"):
            if not row[3][1]:
                missing.add(row[3][0])
            missing.update(s[1] for s in row[6] if not s[2] and s[0] not in notes)
    reviewed = json.loads(Path(__file__).with_name("excerpt-translations.json").read_text(encoding="utf8"))
    cache_translations(args.model, args.cache, missing - reviewed.keys())
    with sqlite3.connect(args.cache) as db:
        export(db, reviewed)


if __name__ == "__main__":
    main()
