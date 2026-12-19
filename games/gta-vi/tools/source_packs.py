"""Write smaller source chunks, including from previously generated packs."""
import argparse
import base64
import json
import zlib
from collections import defaultdict
from pathlib import Path

from atomic_text import atomic_text
from publish_shards import publish_shards, retain_shards, shard_files


SOURCE_CHUNK_BYTES = 65536
SOURCE_CHUNKS = "chunks"


def read_pack(script):
    """历史核验器只读适配 Rust 发布的压缩索引和原始校对稿。"""
    raw = script.read_text(encoding="utf-8")
    prefix = 'document.currentScript.records = "z1:'
    definitions = raw.startswith('document.currentScript.records = "d1:')
    if definitions or raw.startswith(prefix):
        if not raw.endswith('";\n'):
            raise ValueError("Truncated index block")
        stream = zlib.decompressobj()
        raw = stream.decompress(base64.b64decode(raw[len(prefix):-3], validate=True), 4 * 1024 * 1024 + 1)
        if len(raw) > 4 * 1024 * 1024 or not stream.eof or stream.unused_data:
            raise ValueError("Invalid index block")
        raw = raw.decode("utf-8")
        if definitions:
            return json.loads(raw)
    return json.loads(raw.split(" = ", 1)[1].strip().removesuffix(";"))


def write_pack(folder, bucket, records):
    folder.mkdir(parents=True, exist_ok=True)
    payload = json.dumps(records, ensure_ascii=False, separators=(",", ":"))
    with atomic_text(folder / f"{bucket}.js") as output:
        output.write(f"document.currentScript.records = {payload};\n")


def repartition(folder):
    """Preserve each record while rewriting existing chunks at the configured size."""
    target = folder / SOURCE_CHUNKS
    current = shard_files(target)
    previous = current or {file.name: file for file in folder.glob("*.js")}
    parts = defaultdict(dict)
    for name, old in sorted(previous.items()):
        if not Path(name).stem.isdecimal():
            continue
        for offset, record in read_pack(old).items():
            part = parts[int(offset) // SOURCE_CHUNK_BYTES]
            if offset in part:
                raise ValueError(f"Duplicate source offset: {offset}")
            part[offset] = record
    for chunk, records in sorted(parts.items()):
        write_pack(target, chunk, records)
    if folder == Path(__file__).resolve().parents[1] / "lexicon/source-index":
        retain_shards(target, (f"{chunk}.js" for chunk in parts))
        return
    for old in target.glob("*.js"):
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
