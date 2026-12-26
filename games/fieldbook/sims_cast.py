"""Read the localized names actually assigned in Sims 4 character tuning."""
from collections import defaultdict
from functools import lru_cache
import json
from pathlib import Path
import re
from xml.etree import ElementTree

from spelling_keys import spelling_key


FIELDS = {
    "given": ("first_name", "名字"),
    "family": ("specify_last_name", "姓氏"),
    "breed": ("specify_breed_name", "宠物品种名"),
    "name": ("enabled", "角色名"),
    "realm": ("region_name", "王国地区名"),
    "title": ("localized_title", "王室头衔"),
}


def name_fields(xml, strings):
    root = ElementTree.fromstring(xml)
    roles = {}
    def read(parent, role):
        if parent is None:
            return
        value = parent.findtext("T[@n='%s']" % FIELDS[role][0])
        if value and re.fullmatch(r"0x[0-9A-Fa-f]{1,8}", value) and int(value, 16):
            key = f"0x{int(value, 16):08X}"
            text = strings[key]
            if text and not re.search(r"[<>{}]", text):
                roles[role] = [key, text]

    creation = root.find("U[@n='_sim_creation_info']")
    if root.get("c") == "TunablePremadeAncestor":
        read(root.find("V[@n='full_name'][@t='enabled']"), "name")
        kingdom = root.find("V[@n='kingdom_data'][@t='enabled']/U[@n='enabled']")
        read(kingdom, "realm")
        read(kingdom, "title")
    elif creation is not None:
        read(creation.find("V[@n='breed_name'][@t='specify_breed_name']"), "breed")
        read(creation.find("V[@n='full_name'][@t='enabled']"), "name")
        combined = creation.find("V[@n='full_name'][@t='first_and_last_name']/U[@n='first_and_last_name']")
        names = creation if combined is None else combined
        read(names, "given")
        read(names.find("V[@n='last_name'][@t='specify_last_name']"), "family")
    return roles


def compile_names(templates):
    names = defaultdict(list)
    for _, fields in templates:
        person = " ".join(fields[k][1] for k in ("given","family") if k in fields)
        person = fields.get("name", ["",person])[1]
        for role, (rid, text) in fields.items():
            names[spelling_key(text)].append((rid, text, role, person))
    return names


@lru_cache(maxsize=1)
def names_by_word():
    path = Path(__file__).resolve().parents[1] / "the-sims/pack-sources.js"
    data = json.loads(path.read_text(encoding="utf8").partition(" = ")[2].strip().removesuffix(";"))
    return compile_names(data["cast"])


def name_sense(witnesses):
    display = witnesses[0][1]
    identities = defaultdict(set)
    by_record = defaultdict(set)
    for rid, _, role, person in witnesses:
        identities[role].add(person)
        by_record[rid].add(FIELDS[role][1])
    clauses = []
    for role, people in sorted(identities.items()):
        named = sorted(p for p in people if p and p != display)
        clause = "游戏中的" + FIELDS[role][1] + "「" + display + "」"
        if named:
            clause += "，见于" + "、".join(named)
        clauses.append(clause)
    meaning = "；".join(clauses) + "。"
    rid, _, role, person = witnesses[0]
    usage = {
        "given": [f"One of the characters is named {person}.", f"游戏中有一名角色叫 {person}。"],
        "family": [f"{display} is the family name recorded for {person}.", f"{person} 的姓氏是 {display}。"],
        "name": [f"The character is listed as {display}.", f"角色名录中写的是 {display}。"],
        "breed": [f"The listed breed is {display}.", f"角色资料登记的宠物品种是 {display}。"],
        "realm": [f"The royal record names the region as {display}.", f"王室资料中记载的地区是 {display}。"],
        "title": [f"The royal record gives the title {display}.", f"王室资料上记载的头衔是 {display}。"],
    }[role]
    refs = {k: display + "（" + "、".join(sorted(roles)) + "）。" for k, roles in by_record.items()}
    return [display, meaning, rid, refs[rid], False,
            {"usage":usage, "refs":refs, "scene":"角色与家谱", "onlyRefs":True}]
