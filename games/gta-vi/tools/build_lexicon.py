"""Compile the offline GTA VI word index from local source snapshots (see SOURCES.md)."""

import argparse
import bz2
import csv
import gzip
import hashlib
import io
import json
import re
import tarfile
from collections import Counter
from functools import lru_cache
from pathlib import Path
from atomic_text import atomic_text
from word_boundaries import bounded



ROOT = Path(__file__).resolve().parents[1]
DIGEST = "4df9364d92aa2e985c2a0ff3a209f8a2854d62120246441fd6faeb958e93803c"
CATEGORIES = ("dialogue", "ui", "social", "speaker_name")
# These short English labels have independently verified names in the Chinese resource.
NAME_LABELS = {
    "core/0898/8b38f1b3": "megamundo",
    "core/0898/8c308d16": "nepa", "core/0922/817b35af": "nepa",
    "core/0898/5a6c8ee5": "dingus nepa", "core/0898/22eec10b": "nyla",
    "core/0656/0087118d": "unk", "core/0924/0723bca4": "usace",
    "core/0907/20779da8": "usace cropped tank", "core/0924/3ccfa927": "usace custom wheels",
}
WORD = r"[a-z]+(?:['-][a-z]+)*"
# Break a phrase at punctuation, numbers, accented/non-Latin words or markup.
BLOCK = re.compile(bounded(rf"{WORD}(?:[ \t]+{WORD})*"), re.I | re.ASCII)
MASK = re.compile(r"https?://\S+|www\.\S+|[@#][\w.]+|~[^~\n]{1,100}~|<[^>\n]+>|\\[nrt]|"
                  r"\b\w*[_\d]\w*\b|[\w'-]*[^\x00-\x7f\s][\w'-]*", re.UNICODE)
PUNCT = str.maketrans({"’": "'", "‘": "'", "‑": "-", "–": ";", "—": ";",
                       "…": ".", "“": '"', "”": '"', "\xa0": " "})
SPANISH = set(("hola gracias señor señora senor senora amigo amigos amiga amigas hermano hermanos hermana "
              "hermanas vamos vámonos vamonos bueno buena buenos buenas por favorcito cabron cabrona puto puta "
              "papi mami mima mijo mija abuela abuelo abuelita mamacita muchacho muchacha mira miren cojones "
              "carajo mierda chinga pinche pendejo pendeja compadre coño cono hasta usted ustedes "
              "estoy estamos tienes tienes tengo vamos venga adios dios gracias pero porque que quien "
              "como cuando donde de del el los las una unos unas muy soy eres para concha contigo "
              "ese eso esa esto estas aqui chiquita chulo güey guey tio tia abuelito abuelita "
              "hermanito hermanita papito mamita nena nenita").split())
EN_HOMOGRAPHS = set("a i no me he so as is an or be in do to at by my up us we if go it am "
                    "on oh of the red once pie son pan sin solo mayor era real sale dime come "
                    "dice fine ten see sea van tan soy con can hay moral angel cargo patio plaza "
                    "radio animal hospital hotel final usual actual general motor local".split())
# Discard Spanish-only senses, abbreviations and entries with only named-entity glosses.
FOREIGN = re.compile(r"(西班牙语|西班牙文|西语|人名|地名|姓氏|人名用字|男子名|女子名|教名|缩写|缩略词)")
CJK = re.compile(r"[\u3400-\u9fff]")
NAMED_ONLY = {"dook", "perle", "kenton", "gloriana", "dinka", "tmc", "boobie", "nacho"}
SPANISH_CAPTION = re.compile(r"\bin spanish\s*[:：]|\b(?:speaks?|speaking)\s+(?:in\s+)?spanish\b|"
                            r"[\[(]\s*(?:in\s+)?spanish\s*[\])]", re.I)
# These short posts are misclassified as English because of "a" or "men".
SPANISH_POST = re.compile(r"\s*(?:a\s+recogerse+|corre\s+men)[.!\s]*", re.I)
GLOSS = {
    "bruh": "哥们、老兄（称呼）；不会吧、真无语（感叹）",
    "a": "不定冠词，表示一个或某一类", "the": "定冠词，指双方知道的或已提到的人或事物",
    "i": "我", "it": "它；也可作形式主语", "can": "能；可以；罐头", "just": "刚刚；只是；恰好；公正的",
    "lil": "little 的口语写法，小；一点儿", "jit": "（佛罗里达俚语）年轻人；小子",
    "pff": "表示不以为然的声音，近似「嘁」", "tch": "表示不耐烦或不赞成的咂嘴声",
    "uhm": "嗯；呃，表示犹豫", "ergh": "表示厌烦或不适的感叹声", "ehh": "呃；表示迟疑",
    "gon": "非正式写法，将要（going to）", "bae": "（俚语）亲爱的；恋人",
    "aint": "ain't 的非标准拼写，表示否定", "niggas": "含种族歧视色彩的称呼；有时用作特定群体内部称呼",
    "nigga": "含种族歧视色彩的称呼；有时用作特定群体内部称呼",
    "perps": "（非正式，复数）嫌疑人；作案者", "og": "（俚语）元老；老手",
    "raceway": "赛车场；赛道", "southside": "城市南区；南部街区",
    "safe code": "保险箱密码", "dead ass": "（俚语）当真；确实", "hyped": "兴奋的；受到热捧的",
    "yo": "（非正式）嘿；用来招呼别人或引起注意", "stfu": "（粗俗，网络缩写）闭嘴",
    "taco": "塔可，夹馅的墨西哥玉米饼", "burrito": "墨西哥卷饼",
    "actual head": "真正的脑袋", "bjs": "粗俗缩写，指口交", "centerline": "中心线；道路中线",
    "dingbats": "（口语，复数）糊涂蛋", "doms": "迟发性肌肉酸痛（DOMS）",
    "ease on": "原句 ease on down 指缓缓往下走", "ers": "游戏里被星号遮去部分字母后留下的词尾",
    "flexin": "flexing 的口语拼写，指显摆、炫耀", "hed": "帖子中 he'd 省略撇号的写法",
    "hol": "原句 Hol up 即 Hold up，意思是稍等", "kalinga": "游戏中 Fairview Kalinga 的型号名",
    "kers": "动能回收系统（KERS）", "kk": "聊天中表示好的、收到",
    "knuckle duster": "指虎", "nipper": "游戏中 Scorpio Nipper 的型号名",
    "negs": "（口语，复数）挖苦、贬低人的话", "ofm": "帖子中 of my 被错敲成 ofm y",
    "on a bum": "原句 on a bum leg 指拖着伤腿", "pack together": "原句 lead the pack together 指一起带领团队",
    "physical life": "现实生活；身体的存在", "pickin": "picking 的口语拼写，原句 pickin up 指顺手买点东西",
    "salt out": "原记录中 Salt 是名称的一部分，out 属于后面的 out of",
    "sick up": "原句 sick up there 中 sick 指酷极了，up there 指在上面",
    "skippy": "原句 damn skippy 是俚语，意为那当然、没错", "strafe": "（游戏操作）保持朝向并侧移",
    "street value": "（物品在街头或黑市上的）市价", "suppressors": "（复数）消音器",
    "tfl": "美式橄榄球统计，造成对方损失码数的擒抱次数", "thole": "原记录只留下被星号遮去一部分的词尾 thole",
    "toggled": "切换了开关或选项", "upp": "帖子中 up 多写一个字母的拼法",
    "wheelers": "原文 four wheelers 指四轮越野车", "whitey": "游戏里表演者 Whitey Banks 的名字",
    "win free": "赢取免费的……；后接奖品名", "wolf pack": "狼群；也可借指一伙人",
    "yur": "网络写法，此处表示 your", "zero point": "原句 there's zero point in … 指做某事毫无意义",
}
# Prefer a record illustrating these scene-specific senses when multiple readings occur.
CONTEXT = {key: re.compile(pattern, re.I) for key, pattern in {
    "marker": r"map|place|remove marker", "hood": r"under the hood|open the hood|hood latch",
    "trunk": r"(in|open|pop) (the|your) trunk", "deposit": r"pay|money|cash|bank|rent",
    "change": r"keep the change|spare change|exact change", "lane": r"traffic|lane change|left lane|right lane",
    "counter": r"(at|on|behind|across) the counter", "shift": r"(night|day) shift|my shift",
    "mute": r"mic|phone|audio|player", "anchor": r"boat|ship|drop.*anchor",
    "ride": r"a ride|my ride", "contact": r"phone|contact list|add.*contact",
}.items()}


def blocks(text):
    clean = MASK.sub(";", text.translate(PUNCT)).lower()
    return [m.group().split() for m in BLOCK.finditer(clean)]


def frequency(path):
    import msgpack
    with gzip.open(path) as stream:
        bins = msgpack.unpackb(stream.read(), raw=False)
    return {w: i for i, group in enumerate(bins[1:], 1) for w in group}


def record_stream(path):
    """Offsets let the verifier retrieve the exact physical TSV row."""
    with path.open("rb") as stream:
        header = stream.readline().decode("utf-8-sig").rstrip().split("\t")
        assert header == ["id", "group", "table", "hash", "label", "category", "text", "variants"]
        offset = stream.tell()
        for raw in stream:
            row, = csv.reader([raw.decode("utf-8")], delimiter="\t")
            if len(row) != 8 or row[7]:
                raise ValueError(f"Unexpected record format at byte {offset}")
            yield row[0], row[5], row[6], offset, len(raw)
            offset += len(raw)


def chinese(raw):
    from chinese_text import simplified
    senses = []
    for line in raw.split("\\n"):
        line = line.replace("\\r", "").strip()
        if not CJK.search(line) or FOREIGN.search(line) or len(line) > 220:
            continue
        if line.startswith(("[网络]", "[计]", "[医]", "[化]", "[经]", "[法]", "[电]", "[机]")) and senses:
            continue
        senses.append(line.removeprefix("[网络]").strip())
    return simplified(" / ".join(senses[:3]))


FORMS = {"s": ("复数", ("n.",)), "3": ("第三人称单数", ("v.", "vi.", "vt.", "aux.")),
         "p": ("过去式", ("v.", "vi.", "vt.", "aux.")), "d": ("过去分词", ("v.", "vi.", "vt.", "aux.")),
         "i": ("现在分词", ("v.", "vi.", "vt.")), "r": ("比较级", ("a.", "adj.", "adv.")),
         "t": ("最高级", ("a.", "adj.", "adv."))}
FORM_TEXT = re.compile(r"复数|过去式|分词|第三人称|比较级|最高级")


def inflected_gloss(own, base, codes, base_gloss):
    """Keep independent senses, and inherit only senses with a matching part of speech."""
    parts = []
    for part in own.split(" / "):
        if FORM_TEXT.search(part):
            part = re.sub(r"[（(][^）)]*(?:复数|过去式|分词|第三人称|比较级|最高级)[^）)]*[）)]", "", part).strip()
            if FORM_TEXT.search(part):
                continue
        if CJK.search(part):
            parts.append(part)
    accepted = tuple(dict.fromkeys(pos for code in codes for pos in FORMS[code][1]))
    inherited = []
    for sense in base_gloss.split(" / "):
        if sense.startswith(accepted):
            for meaning in re.split(r"[,，;；]", sense.split(".", 1)[1]):
                meaning = meaning.strip()
                if meaning and meaning not in inherited:
                    inherited.append(meaning)
    label = base + " 的" + "、".join(FORMS[c][0] for c in codes)
    if inherited:
        label += "（" + "、".join(inherited[:6]) + "）"
    return " / ".join([*dict.fromkeys(parts), label])


@lru_cache(maxsize=1)
def corpus_forms():
    return json.loads((ROOT / "corpus-forms.json").read_text(encoding="utf8"))


@lru_cache(maxsize=1)
def frequency_review():
    literal = {word: {"display":display,"ipa":ipa,"meaning":meaning,"example":rid,**metadata[0]}
               for word, (display,ipa,meaning,rid,*metadata) in corpus_forms().items() if metadata}
    return literal | json.loads((ROOT / "tools/frequency-review.json").read_text(encoding="utf8"))


@lru_cache(maxsize=1)
def source_notes():
    notes = {}
    for word, entry in corpus_forms().items():
        if len(entry)>4 and word.startswith("@"):
            for rid in entry[4].get("additional", []):
                notes[rid] = "游戏简中保留账号的原拼写。" + entry[2]
    return notes | json.loads((ROOT / "tools/source-translations.json").read_text(encoding="utf8"))


@lru_cache(maxsize=1)
def rejected_spellings():
    return json.loads((ROOT / "tools/rejected-spellings.json").read_text(encoding="utf8"))


@lru_cache(maxsize=1)
def supplementary_records():
    """Only explicitly reviewed headwords may claim a language-filtered label or utterance."""
    by_record = {}
    for word, item in frequency_review().items():
        for rid in item.get("additional", ()):
            by_record.setdefault(rid, set()).add(word)
    # A newly admitted phrase can share a record with a verified example for a
    # different headword. Keep both witnesses when applying the record filter.
    for word, form in attested_forms().items():
        if form[1] in by_record:
            by_record[form[1]].add(word)
    return by_record


def attested_variants():
    variants = json.loads((ROOT / "tools/attested-variants.json").read_text(encoding="utf8"))
    for word, entry in frequency_review().items():
        variants[word] = [entry["meaning"], entry["example"], entry.get("display", word)]
    return variants


def attested_forms():
    verified = json.loads((ROOT / "tools/attested-forms.json").read_text(encoding="utf8"))
    aligned = {word: [entry[2], entry[3], entry[0]] for word, entry in corpus_forms().items()}
    return aligned | verified | attested_variants()


def dictionary(path, en, es, notes):
    terms = {}
    exchanges = {}
    with path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            word = row["word"]
            key = word.lower()
            if word != key and word != "I":
                continue
            if not re.fullmatch(rf"{WORD}(?: {WORD}){{0,5}}", key):
                continue
            parts = key.split()
            if any(p in SPANISH and p not in EN_HOMOGRAPHS for p in parts):
                continue
            if any(p not in EN_HOMOGRAPHS and es.get(p, 900) + 78 < en.get(p, 900) for p in parts):
                continue
            if len(parts) == 1 and ((len(key) < 2 and key not in ("i", "a"))
                                    or (en.get(key, 999) > 745 and not row["tag"])):
                continue
            gloss = chinese(row["translation"])
            if not gloss:
                continue
            terms[key] = gloss
            if row["exchange"]:
                exchanges[key] = dict(part.split(":", 1) for part in row["exchange"].split("/") if ":" in part)
    original = terms.copy()
    for key, exchange in exchanges.items():
        base = exchange.get("0")
        if not base or base == key or base not in original:
            continue
        reciprocal = exchanges.get(base, {})
        codes = [c for c in FORMS if c in exchange.get("1", "") and reciprocal.get(c) == key]
        if codes:
            terms[key] = inflected_gloss(original[key], base, codes, original[base])
    for key in NAMED_ONLY | rejected_spellings().keys():
        terms.pop(key, None)
    # Reviewing a dictionary word's game sense must not remove its independent language evidence.
    dictionary_words = set(terms)
    terms.update(GLOSS)
    terms.update({word: form[0] for word, form in attested_forms().items()})
    terms.update({key: note[1] for key, note in notes.items()})
    reviewed = json.loads((ROOT / "tools/meaning-notes.json").read_text(encoding="utf8"))
    if reviewed.keys() - terms.keys():
        raise ValueError(f"Unattested corrections: {sorted(reviewed.keys() - terms.keys())}")
    terms.update(reviewed)
    return terms, dictionary_words | (terms.keys() - attested_variants().keys())


def trie_for(terms):
    trie = {}
    for term in terms:
        node = trie
        for word in term.split():
            node = node.setdefault(word, {})
        node[None] = term
    return trie


def matching_terms(groups, trie):
    for words in groups:
        for i, word in enumerate(words):
            node = trie.get(word)
            j = i + 1
            while node:
                if None in node:
                    yield node[None]
                if j == len(words):
                    break
                node = node.get(words[j])
                j += 1


def matches(groups, trie):
    return set(matching_terms(groups, trie))


@lru_cache(maxsize=1)
def restricted_records():
    return {w: frozenset(entry["records"]) for w, entry in frequency_review().items() if "records" in entry}


@lru_cache(maxsize=1)
def literal_name_records():
    from verify_lexicon import spelling_pattern
    by_record = {}
    for word, entry in frequency_review().items():
        records = entry.get("literalRecords", ()) if re.fullmatch(rf"{WORD}(?: {WORD})*", word) else entry["records"]
        for rid in records:
            by_record.setdefault(rid, []).append((word, spelling_pattern(word)))
    return by_record


def record_matches(groups, trie, rid, text):
    found = Counter(matching_terms(groups, trie))
    for word, pattern in literal_name_records().get(rid, ()):
        count = sum(1 for _ in pattern.finditer(text.translate(PUNCT)))
        if count:
            found[word] = count
    scopes = restricted_records()
    allowed = supplementary_records().get(rid)
    return {word: count for word, count in found.items()
            if (word not in scopes or rid in scopes[word])
            and (allowed is None or word in allowed or rid in scopes.get(word, ()))}


def language_input(text):
    return re.sub(r"~[^~]+~|<[^>]+>|\\[nrt]", " ", text).strip().lower()


def countable_text(rid, text):
    """Keep only the verified English portion of language-tagged dialogue."""
    caption = SPANISH_CAPTION.search(text)
    if caption:
        if rid == "story/0074/fb29b0e5":
            return text[:caption.start()]
        return ""
    return "" if SPANISH_POST.fullmatch(text) else text


def matched_records(source, terms, fallback_words, en, es, model, totals, accepted):
    trie = trie_for(terms)

    @lru_cache(maxsize=45000)
    def english(line):
        labels, scores = model.predict(line)
        if labels[0] == "__label__en" and scores[0] >= .56:
            return True
        words = line.split()
        return (1 <= len(words) <= 3 and all(word in fallback_words and
                en.get(word, 999) + 55 < es.get(word, 900) for word in words))

    for rid, kind, text, offset, size in record_stream(source):
        totals[kind] += 1
        if kind not in CATEGORIES:
            continue
        text = countable_text(rid, text)
        # Classify original text, preserving accents and Spanish punctuation for the model.
        plain = language_input(text)
        if not plain or (rid not in supplementary_records() and plain != NAME_LABELS.get(rid) and not english(plain)):
            continue
        accepted[kind] += 1
        ci = CATEGORIES.index(kind)
        groups = blocks(text)
        yield rid, ci, text, offset, size, groups, record_matches(groups, trie, rid, text)


def scan(source, terms, fallback_words, en, es, model):
    entries, ranks, occurrences = {}, {}, Counter()
    totals, accepted = Counter(), Counter()
    for rid, ci, text, offset, size, groups, found in matched_records(source, terms, fallback_words, en, es, model, totals, accepted):
        length = sum(map(len, groups))
        occurrences.update(found)
        # Prefer brief, readable context over an isolated label or a long article.
        quality = (3 <= length <= 18, len(groups) < 4, -abs(length - 8))
        for key in found:
            rank = (bool(key in CONTEXT and CONTEXT[key].search(text)), *quality)
            if key not in ranks or rank > ranks[key]:
                counts = entries[key][0] if key in entries else [0] * len(CATEGORIES)
                entries[key] = [counts, rid, ci, offset, size]
                ranks[key] = rank
            entries[key][0][ci] += 1
    return entries, totals, accepted, occurrences


def translations(inputs, cc0):
    from chinese_text import simplified
    with bz2.open(inputs / "chinese.bz2", "rt", encoding="utf-8") as file:
        sentences = {}
        for line in file:
            sid, lang, text, author, *_ = line.rstrip("\n").split("\t")
            if lang == "cmn" and (sid in cc0 or author not in ("", "\\N")):
                sentences[sid] = [int(sid), simplified(text), author if author != "\\N" else "", int(sid in cc0)]
    links = {}
    with bz2.open(inputs / "pairs.bz2", "rt", encoding="utf-8") as file:
        for line in file:
            en, zh = line.split()
            if zh in sentences and en not in links:
                links[en] = sentences[zh]
    return links


def examples(inputs, terms):
    trie = trie_for(terms)
    best = {}
    with tarfile.open(inputs / "tatoeba.tar.bz2") as archive:
        with io.TextIOWrapper(archive.extractfile("sentences_CC0.csv"), encoding="utf-8") as file:
            cc0 = {line.split("\t", 1)[0] for line in file if "\teng\t" in line or "\tcmn\t" in line}
    paired = translations(inputs, cc0)
    with bz2.open(inputs / "examples.tsv.bz2", "rt", encoding="utf-8") as file:
        for line in file:
            sid, lang, sentence, author, *_ = line.rstrip("\n").split("\t")
            if lang != "eng" or not (12 <= len(sentence) <= 140) or not sentence.endswith((".", "!", "?")):
                continue
            public = sid in cc0
            if not public and author in ("", "\\N"):
                continue
            words = sentence.split()
            if not 3 <= len(words) <= 23 or any(c in sentence for c in "<>{}[]=*/@"):
                continue
            score = (sid not in paired, not public, abs(len(words) - 8), len(sentence), int(sid))
            for term in matches(blocks(sentence), trie):
                if term not in best or score < best[term][0]:
                    best[term] = (score, [int(sid), sentence, author if author != "\\N" else "",
                                         int(public), paired.get(sid)])
    return {key: pair[1] for key, pair in best.items()}


def main():
    import fasttext
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("inputs", type=Path)
    args = parser.parse_args()
    inputs = args.inputs
    source = inputs / "en.tsv"
    if hashlib.sha256(source.read_bytes()).hexdigest() != DIGEST:
        raise ValueError("Source version changed. Review record format and provenance first.")
    notes = json.loads((ROOT / "tools" / "scene-notes.json").read_text(encoding="utf-8"))
    en, es = (frequency(inputs / name) for name in ("english.msgpack.gz", "spanish.msgpack.gz"))
    terms, fallback_words = dictionary(inputs / "ecdict.csv", en, es, notes)
    entries, totals, accepted, occurrences = scan(source, terms, fallback_words, en, es, fasttext.load_model(str(inputs / "lid.176.ftz")))
    print("Verified records", totals, accepted, "keywords", len(entries), flush=True)
    selected = examples(inputs, entries.keys() - notes.keys() - attested_forms().keys())
    rows, pool, example_index = [], [], {}
    for key in sorted(entries, key=lambda w: (-occurrences[w], w)):
        sample = selected.get(key)
        ix = -1
        if sample:
            if sample[0] not in example_index:
                example_index[sample[0]] = len(pool)
                pool.append(sample)
            ix = example_index[sample[0]]
        counts, rid, ci, offset, size = entries[key]
        if not counts[-1]:
            counts = counts[:-1]
        row = [key, terms[key], counts, rid, ci, offset, size, ix, occurrences[key]]
        rows.append(row)
    published = {key: [val[0], *val[2:]] for key, val in notes.items() if key in entries}
    folder = ROOT / "lexicon"
    folder.mkdir(exist_ok=True)
    target = folder / "data.js"
    with atomic_text(target) as out:
        # One record per line keeps diffs and editor searches usable.
        def compact(value):
            return json.dumps(value, ensure_ascii=False, separators=(",", ":"))

        out.write('const gtaLexicon = {"totals":' + compact(totals) + ',"accepted":' + compact(accepted))
        labels = {word: info[2] for word, info in attested_forms().items() if len(info) > 2}
        out.write(',"labels":' + compact(labels))
        out.write(',"notes":' + compact(published) + ',"rows":[\n')
        out.write(",\n".join(map(compact, rows)))
        out.write('],"examples":[\n')
        out.write(",\n".join(map(compact, pool)))
        out.write("]};\n")
    (folder / "ECDICT-LICENSE.txt").write_text((inputs / "LICENSE").read_text().rstrip() + "\n",
                                               encoding="utf-8", newline="\n")
    print("Entries, exact examples, scene notes:", len(rows), len(selected) + len(published), len(published))
    print("Absent editorial candidates:", sorted(notes.keys() - entries.keys()))


if __name__ == "__main__":
    main()
