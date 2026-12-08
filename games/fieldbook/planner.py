"""Read only in-game attribute and perk labels from CD PROJEKT RED's bilingual planner."""
import ast
import hashlib
import json
import re
from functools import lru_cache

BUNDLES = {"en":"a650a704865517b32b476209de79b43e72871c8a396e2d01ec5db6d682465264",
           "zh":"db649d90987c93d11e7af695bf588efd40b075a35ff88058241752a153126f66"}
TREE = {"body":"肉体","reflexes":"反应","intelligence":"智力","tech":"技术能力","cool":"镇定","relic":"Relic"}


@lru_cache
def labels(folder):
    data = {}
    for locale, digest in BUNDLES.items():
        raw = (folder / f"cp-perks-{locale}.js").read_bytes()
        if hashlib.sha256(raw).hexdigest() != digest:
            raise ValueError(f"Unexpected official {locale} planner assets")
        string = re.search(r"JSON\.parse\(('(?:\\.|[^'\\])*')\)", raw.decode("utf8")).group(1)
        data[locale] = json.loads(ast.literal_eval(string))
    if data["en"].keys() != data["zh"].keys():
        raise ValueError("Planner language resources have different keys")
    return {key:(word,data["zh"][key]) for key,word in data["en"].items()
            if key.startswith(("attribute.","Perk-Name-"))}


def entries(folder, ipa, meanings):
    from build_readings import transcriber
    speak = transcriber()
    result = {}
    notes = {"body":"力量和耐力", "reflexes":"反应与机动性", "intelligence":"黑客与网络能力",
             "tech":"技术与义体适配", "cool":"冷静与隐蔽行动", "relic":"《往日之影》的专属能力树"}
    for key, (word, zh) in labels(folder).items():
        attribute = key.startswith("attribute.")
        tree = key.split(".")[-1] if attribute else key.removeprefix("Perk-Name-").split("_")[0].lower()
        words = re.findall(r"[A-Za-z]+(?:[-'][A-Za-z]+)*",word.lower())
        pronunciation = " ".join(ipa[w][0] if w in ipa else " ".join(speak(w)) for w in words)
        scene = "角色属性" if attribute else TREE[tree] + " · 专长"
        if attribute:
            gloss = f"角色面板中的「{zh}」，涉及{notes[tree]}。"
            example = [f"V opens the {word} tree to inspect the available perks.", f"V 打开「{zh}」分支，查看可用专长。"]
        else:
            gloss = f"「{zh}」，属于{TREE[tree]}分支的专长名。"
            example = [f"Look for “{word}” in the {tree if tree != 'tech' else 'Technical Ability'} tree.",
                       f"在「{TREE[tree]}」分支中可以找到专长「{zh}」。"]
        if word.lower() in meanings:
            gloss += "　词典常见义：" + meanings[word.lower()]
        result[word.lower()] = dict(word=word, ipa=pronunciation, meaning=gloss, scene=scene,
                                    refs={"planner:"+key:zh}, example=example)
    return result
