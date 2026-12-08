"""Extract marked English senses for game headwords from a Chinese Wiktionary snapshot and ECDICT."""
import argparse
import csv
import hashlib
import json
import re
from collections import defaultdict
from pathlib import Path

from chinese_text import simplified
from verify_lexicon import load

ROOT = Path(__file__).resolve().parents[1]
REGISTERS = {"slang": "俚语", "colloquial": "口语", "informal": "非正式", "vulgar": "粗俗",
             "Internet": "网络用语", "offensive": "冒犯", "slur": "蔑称", "derogatory": "贬义",
             "nonstandard": "非标准"}
QUALIFIERS = {"US": "美国", "UK": "英国", "Australia": "澳大利亚", "Canada": "加拿大",
              "New-Zealand": "新西兰", "obsolete": "已废弃", "dated": "旧用法", "archaic": "古旧",
              "historical": "历史用法", "rare": "罕用", "dialectal": "方言", "humorous": "诙谐"}
EC_TAG = re.compile(r"[<（(\[〈〔【]([^<>（）()\[\]〈〉〔〕【】]{0,30})[>）)\]〉〕】]")
REGISTER = re.compile(r"俚|口语|粗俗|粗话|鄙俗|网络用语|非正式|^(?:美|英)?口$")
HAN = re.compile(r"[\u3400-\u9fff]")
ACRONYMS = {"AF", "BBQ", "IDK", "ILY", "IMO", "IMHO", "LMAO", "LOL", "OMG", "SMH", "STFU", "WTF"}
EC_LABELS = {"口": "口语", "口语": "口语", "美口": "口语 · 美国", "英口": "口语 · 英国",
             "美国口语": "口语 · 美国", "英国口语": "口语 · 英国", "非正式用语": "非正式",
             "俚": "俚语", "俚语": "俚语", "美俚": "俚语 · 美国", "美国俚语": "俚语 · 美国",
             "英俚": "俚语 · 英国", "粗俚": "俚语 · 粗俗", "贬义俚语": "俚语 · 贬义",
             "粗俗语": "粗俗", "粗俗俚语": "俚语 · 粗俗", "粗俗侮辱语": "粗俗 · 侮辱语",
             "口语、方言": "口语 · 方言", "方言、口语": "口语 · 方言", "非正式": "非正式",
             "美, 俚": "俚语 · 美国", "非正式, 俚": "俚语 · 非正式", "粗俗": "粗俗",
             "北美, 非正式": "非正式 · 北美", "美, 非正式": "非正式 · 美国",
             "澳, 非正式": "非正式 · 澳大利亚", "英, 非正式": "非正式 · 英国"}


def ec_senses(line):
    """A prefix labels the adjacent sense, stopping at a separator outside gloss parentheses."""
    for marker in EC_TAG.finditer(line):
        label = EC_LABELS.get(marker[1].strip())
        if not label:
            continue
        remainder = line[marker.end():].strip()
        match = re.match(r"(?:[（(][^()（）]*[)）]|[^,，;；<〈〔【\[（(])+", remainder)
        if match:
            gloss = match[0].strip()
            if HAN.search(gloss):
                yield [label, gloss, "ECDICT"]


def compile_senses(inputs):
    folder = ROOT / "lexicon"
    words = {r[0] for r in load(folder / "data.js")["rows"]}
    notes = json.loads((ROOT / "tools/slang-notes.json").read_text("utf8"))
    if notes.keys() - words:
        raise ValueError(f"Unattested headwords: {sorted(notes.keys() - words)}")
    out = defaultdict(list)
    for word, (register, gloss) in notes.items():
        out[word].append([register, gloss, "本站"])
    from build_lexicon import frequency_review
    for word, entry in frequency_review().items():
        if "register" in entry:
            out[word].append([*entry["register"], "本站"])
    forms = json.loads((ROOT / "tools/attested-forms.json").read_text("utf8"))
    for word, form in forms.items():
        meaning = form[0]
        if " 的口语拼写，" in meaning and word not in notes:
            out[word].append(["口语写法", meaning, "本站"])
    dictionary = inputs / "zhwiki-en.jsonl"
    if hashlib.sha256(dictionary.read_bytes()).hexdigest() != "640b7bac51e3149193ad49920fc6cd34b5aa7e8165f1a267fa6410335be85ac7":
        raise ValueError("Review the Wiktionary snapshot before replacing it")
    with dictionary.open(encoding="utf8") as stream:
        for line in stream:
            entry = json.loads(line)
            head = entry["word"]
            word = head.lower()
            if (entry["lang_code"] != "en" or word not in words or word in frequency_review()
                    or (head != word and head not in ACRONYMS)):
                continue
            for sense in entry.get("senses", []):
                tags = sense.get("tags", [])
                raw = [simplified(t) for t in sense.get("raw_tags", [])]
                labels = [v for k, v in REGISTERS.items() if k in tags]
                if not labels and not any(REGISTER.search(t) for t in raw):
                    continue
                labels += [v for k,v in QUALIFIERS.items() if k in tags] + raw
                gloss = " · ".join(simplified(s) for s in sense.get("glosses", []))
                if not HAN.search(gloss) or "Lua错误" in gloss:
                    continue
                item = [" · ".join(dict.fromkeys(labels)), gloss, "维基词典", head]
                if item not in out[word]:
                    out[word].append(item)
    with (inputs / "ecdict.csv").open(encoding="utf-8-sig", newline="") as stream:
        for entry in csv.DictReader(stream):
            word = entry["word"]
            if word not in words or word in frequency_review():
                continue
            for line in entry["translation"].split("\\n"):
                for item in ec_senses(simplified(line)):
                    if item not in out[word]:
                        out[word].append(item)
    entries = [json.dumps(w, ensure_ascii=False) + ":" + json.dumps(v, ensure_ascii=False, separators=(",", ":"))
               for w,v in sorted(out.items())]
    (folder / "slang.js").write_text("const gameSlang = {\n" + ",\n".join(entries) + "\n};\n",
                                     encoding="utf8", newline="\n")
    print(len(out), "headwords with", sum(map(len, out.values())), "register notes")


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    compile_senses(parser.parse_args().inputs)
