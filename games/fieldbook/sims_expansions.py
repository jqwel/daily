"""Match DLC tuning references to English strings in the pinned Sims 4 snapshot."""
import argparse
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from hashlib import sha256
import json
from pathlib import Path
import re
from tempfile import NamedTemporaryFile
from urllib.parse import quote
from urllib.request import urlopen

import sims_strings
from sims_cast import name_fields

REVISION = "de2474f10552809be14a92b286734a73f2c8c89e"
ROOT = "https://raw.githubusercontent.com/BigBadBleuCheese/Sims-4-Tuning/" + REVISION + "/S4S%20Style/"
EXPANSIONS = """Get to Work|Get Together|City Living|Cats & Dogs|Seasons|Get Famous|Island Living|Discover University|Eco Lifestyle|Snowy Escape|Cottage Living|High School Years|Growing Together|Horse Ranch|For Rent|Lovestruck|Life & Death|Businesses & Hobbies|Enchanted by Nature|Adventure Awaits|Royalty & Legacy""".split("|")

GAME_PACKS = "Outdoor Retreat|Spa Day|Dine Out|Vampires|Parenthood|Jungle Adventure|StrangerVille|Realm of Magic|Journey to Batuu|Dream Home Decorator|My Wedding Stories|Werewolves".split("|")
STUFF = "Luxury Party|Perfect Patio|Cool Kitchen|Spooky|Movie Hangout|Romantic Garden|Kids Room|Backyard|Vintage Glamour|Bowling Night|Fitness|Toddler|Laundry Day|My First Pet|Moschino|Tiny Living|Nifty Knitting|Paranormal".split("|")
PACK_NAMES = {
    **{f"EP{i:02}": name for i, name in enumerate(EXPANSIONS, 1)},
    **{f"GP{i:02}": name for i, name in enumerate(GAME_PACKS, 1)},
    **{f"SP{i:02}": name + " Stuff" for i, name in enumerate(STUFF, 1)},
    "FP01":"Holiday Celebration", "SP22":"Bust the Dust", "SP33":"Little Campers",
    "SP45":"Modern Luxe", "SP46":"Home Chef Hustle Stuff", "SP49":"Crystal Creations Stuff",
    "SP51":"Party Essentials", "SP52":"Riviera Retreat", "SP53":"Cozy Bistro", "SP55":"Storybook Nursery",
    "SP58":"Comfy Gamer", "SP59":"Secret Sanctuary", "SP60":"Casanova Cave", "SP65":"Restoration Workshop",
    "SP67":"Kitchen Clutter", "SP68":"SpongeBob’s House", "SP75":"Wonderland Playroom",
    "SP77":"Tea Time Solarium", "SP82":"Yard Charm",
}


def index(cache):
    xml_cache = cache / ("sims-xml-" + REVISION)
    xml_cache.mkdir(exist_ok=True)

    def fetch(path):
        target = xml_cache / sha256(path.encode()).hexdigest()[:20]
        if target.exists():
            return target.read_bytes()
        with urlopen(ROOT + quote(path), timeout=45) as response:
            data = response.read()
        stream = NamedTemporaryFile(dir=xml_cache, delete=False)
        temporary = Path(stream.name)
        try:
            with stream:
                stream.write(data)
            temporary.replace(target)
        finally:
            temporary.unlink(missing_ok=True)
        return data

    listing = fetch("XML File Index.txt")
    if sha256(listing).hexdigest() != "c164991d5dc4c419d191aa7277e265ce9cc1cc7cc4ae98260aca153cb63af5b4":
        raise ValueError("Unexpected tuning index")
    raw = (cache / sims_strings.SOURCE[0]).read_bytes()
    if sha256(raw).hexdigest() != sims_strings.SOURCE[1]:
        raise ValueError("Unexpected English string table")
    texts = dict(sims_strings.records(raw))
    candidates = defaultdict(list)
    selected = set()
    templates = set()
    for line in listing.decode("utf-8-sig").splitlines():
        _, name, _, kind, location = line.split("\t", 4)
        path = location.replace("\\", "/")
        pack = path.split("/")[0]
        if kind == "sim_template" and not re.search(r"debug|placeholder|(?:^|_)test|(?:ep|gp|sp)\d+test", name, re.I):
            templates.add(path)
        if not re.fullmatch(r"(?:EP|GP|SP|FP)\d\d", pack):
            continue
        kinds = ("career_track", "aspiration_track", "tradition", "trait", "career_level")
        if not pack.startswith("EP"):
            kinds += ("buff", "interaction", "recipe", "object")
        if kind in kinds:
            if not re.search(r"hidden|trait_simPreference|NPC|debug|placeholder", name, re.I):
                candidates[pack, kind].append(path)
        if name in {"crimeMap_IssueAPB", "careerDetective_IssueAPB", "career_Adult_Actor", "career_Adult_Active_Actor",
                    "buff_Object_BubbleBlower_Use_2_white_fail2", "buff_Trait_Competitive_SWEAT", "buff_Trait_Competitive_SWEAT_Alt"}:
            selected.add(path)
    for paths in candidates.values():
        selected.update(sorted(paths)[:2])
    files, keys, cast = [], defaultdict(list), []
    with ThreadPoolExecutor(max_workers=6) as pool:
        paths = sorted(selected | templates)
        for path, xml in zip(paths, pool.map(fetch, paths)):
            if path in templates:
                names = name_fields(xml, texts)
                if names:
                    cast.append([path, names])
                if not names or path.startswith("BG/"):
                    continue
            # Other hexadecimal fields in tuning can be colours, instance IDs or flags.
            found = sorted(set(re.findall(rb"(0x[\da-fA-F]{1,8})\s*<!--String:", xml)))
            string_ids = [f"0x{int(value,16):08X}" for value in found]
            # A localized object-name placeholder alone supplies no English vocabulary.
            visible = [key for key in string_ids if re.search(r"[a-zA-Z]", re.sub(r"<[^>]*>|\{[^}]*\}", "", texts[key]))]
            if visible:
                for key in visible:
                    keys[key].append(len(files))
                files.append(path)
    attested = sorted({p.split("/")[0] for p in files})
    packs = {pack:PACK_NAMES[pack] for pack in attested}
    if not all(f"EP{i:02}" in packs for i in range(1,len(EXPANSIONS)+1)):
        raise ValueError("Missing expansion pack tuning")
    reviewed = Path(__file__).resolve().parents[1] / "the-sims" / "reviewed.json"
    contexts = {key:row["expansion"] for row in json.loads(reviewed.read_bytes()) if "expansion" in row for key in row["refs"]}
    return {"packs":packs, "files":files, "keys":dict(sorted(keys.items())), "contexts":contexts, "cast":cast}


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("cache", type=Path)
    args = parser.parse_args()
    data = index(args.cache)
    output = Path(__file__).resolve().parents[1] / "the-sims" / "pack-sources.js"
    output.write_text("const simsExpansions = " + json.dumps(data, ensure_ascii=False, indent=1) + ";\n",
                      encoding="utf8", newline="\n")
    print(len(data["files"]), "tuning files,", len(data["keys"]), "string keys")
