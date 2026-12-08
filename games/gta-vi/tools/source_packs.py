"""Write smaller source chunks, including from previously generated packs."""
import argparse
import json
from collections import defaultdict
from pathlib import Path

from atomic_text import atomic_text
from publish_shards import publish_shards


SOURCE_CHUNK_BYTES = 65536
SOURCE_CHUNKS = "chunks"


def write_pack(folder, bucket, records):
    folder.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(records, ensure_ascii=False, separators=(",", ":"))
    with atomic_text(folder / f"{bucket}.js") as output:
        output.write(f"document.currentScript.records = {payload};\n")


def repartition(folder):
    """Preserve each record while rewriting existing chunks at the configured size."""
    target = folder / SOURCE_CHUNKS
    current = list(target.glob("*.js"))
    previous = current or list(folder.glob("*.js"))
    parts = defaultdict(dict)
    for old in sorted(previous):
        if not old.stem.isdecimal():
            continue
        payload = old.read_text(encoding="utf-8").split(" = ", 1)[1].strip().removesuffix(";")
        for offset, record in json.loads(payload).items():
            part = parts[int(offset) // SOURCE_CHUNK_BYTES]
            if offset in part:
                raise ValueError(f"Duplicate source offset: {offset}")
            part[offset] = record
    for chunk, records in sorted(parts.items()):
        write_pack(target, chunk, records)
    for old in current:
        if old.stem.isdecimal() and int(old.stem) not in parts:
            old.unlink()


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("folder", type=Path)
    folder = parser.parse_args().folder.resolve()
    repartition(folder)
    lexicon = Path(__file__).resolve().parents[1] / "lexicon"
    if folder in (lexicon / "source-index", lexicon / "local-source"):
        publish_shards("games/gta-vi/lexicon/" + folder.name + "/chunks")
