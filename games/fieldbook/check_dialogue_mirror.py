"""Pin the browser mirror and retain FAYDE's original pairs where conversation IDs disagree."""
import argparse
import base64
import hashlib
import json
from pathlib import Path

from build import SOURCES, records

FILES = {"de-en.json":"search_index.json", "de-cn.json":"translations/zh.json",
         "de-map.json":"articy_map.json", "de-actors.json":"actors.json", "de-names.json":"translations/actors_zh.json"}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("sources", type=Path)
    folder = parser.parse_args().sources
    _, digest = SOURCES["disco-elysium"]
    db = (folder / "fayde.db").resolve()
    if hashlib.sha256(db.read_bytes()).hexdigest() != digest:
        raise ValueError("Wrong FAYDE snapshot")
    snapshots, integrity = {}, {}
    for file, name in FILES.items():
        raw = (folder / file).read_bytes()
        integrity[name] = "sha256-" + base64.b64encode(hashlib.sha256(raw).digest()).decode()
        snapshots[file] = json.loads(raw)
    lines = {f"{c}/{i}": text for c,i,actor,text in snapshots["de-en.json"]}
    fixes = {}
    for key, en, zh, location in records("disco-elysium", db):
        if key.startswith("actor/"):
            actor = key.split("/")[1]
            pair = [snapshots["de-actors.json"].get(actor,{}).get("name"), snapshots["de-names.json"].get(actor)]
        else:
            articy = snapshots["de-map.json"].get(key.replace("/", ":"))
            pair = [lines.get(key), snapshots["de-cn.json"].get(articy)]
        if pair != [en,zh]:
            fixes[key] = [key,en,zh,location,True]
    target = Path(__file__).resolve().parents[1] / "disco-elysium/mirror.js"
    compact = lambda obj: json.dumps(obj, ensure_ascii=False, separators=(",", ":"))
    target.write_text("const mirrorIntegrity = " + compact(integrity) + ";\nconst mirrorCorrections = {\n"
                      + ",\n".join(compact(k)+":"+compact(v) for k,v in fixes.items())+"\n};\n",encoding="utf8",newline="\n")
    print(len(fixes), "original bilingual records retained")


if __name__ == "__main__":
    main()
