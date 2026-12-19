"""Store evidence by spelling and retain source locators across corpus rebuilds."""
import json
from itertools import accumulate

from atomic_text import atomic_text
from publish_shards import retain_shards, shard_files


SHARDS = 256


def evidence_bucket(word):
    bucket = 0
    for ch in word:
        bucket = (31 * bucket + ord(ch)) % SHARDS
    return bucket


def read_records(file):
    return json.loads(file.read_text(encoding="utf8").partition(" = ")[2].strip().removesuffix(";"))


def read_shards(folder):
    for name, file in shard_files(folder).items():
        if name.removesuffix(".js").isdecimal():
            yield read_records(file)


def source_registry(folder):
    file = folder / "source-ids.js"
    ids = read_records(file) if file.exists() else []
    positions = {source_id: i for i, source_id in enumerate(ids)}
    if len(ids) != len(positions):
        raise ValueError(f"Duplicate stable source IDs: {file}")
    return ids, positions


def active_source_ids(folder):
    ids, _ = source_registry(folder)
    active = {i for shard in read_shards(folder / "evidence") for deltas in shard.values() for i in accumulate(deltas)}
    if any(i < 0 or i >= len(ids) for i in active):
        raise ValueError(f"Invalid source ID in {folder}")
    return {ids[i] for i in active}


def write_evidence(folder, postings):
    folder.mkdir(exist_ok=True)
    shards = [{} for _ in range(SHARDS)]
    for word, deltas in postings:
        shard = shards[evidence_bucket(word)]
        if word in shard:
            raise ValueError(f"Duplicate spelling: {word}")
        shard[word] = deltas
    current = shard_files(folder)
    for bucket, entries in enumerate(shards):
        file = folder / f"{bucket}.js"
        body = ",\n".join(json.dumps(word, ensure_ascii=False) + ":" + json.dumps(entries[word], separators=(",", ":"))
                           for word in sorted(entries))
        content = f"gameEvidence[{bucket}] = {{\n{body}\n}};\n"
        previous = current.get(file.name)
        if previous is None or previous.read_text(encoding="utf8") != content:
            with atomic_text(file) as output:
                output.write(content)
    retain_shards(folder, (f"{bucket}.js" for bucket in range(SHARDS)))
