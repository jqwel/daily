"""Account for every spelling in the four pinned source editions and recover bilingual entries."""
import argparse
import csv
import hashlib
import html
import json
import re
import sqlite3
import sys
import unicodedata
from collections import Counter, defaultdict
from functools import lru_cache
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gta-vi/tools"))
from audit_spellings import LEGACY_TOKEN, NON_ENGLISH_TAG, NON_LEXICAL, TOKEN, spellings
from build import HERE, MASK, SOURCES, matching_text, records, reviewed_translations
from cyberpunk_subtitles import subtitle_text
from sims_strings import VISIBLE_VARIANT as VISIBLE, records as sims_records, stylized_words
from sims_credits import TITLE_READINGS, parse_credit
from sims_cast import name_sense, names_by_word
from spelling_keys import NORMAL, spelling_key
from word_boundaries import exact_spelling
from audit_meanings import review_status
from build_lexicon import CATEGORIES, EN_HOMOGRAPHS, SPANISH, SPANISH_CAPTION, SPANISH_POST, blocks, language_input, supplementary_records
from atomic_text import atomic_text
from report_target import report_directory
from build_readings import load_dictionary, reference_reading, transcriber
from chinese_text import simplified
from pair_examples import HASHES, SKIP, clean, lines
from verify_lexicon import contains, load, spelling_pattern
import fasttext

sys.path.insert(0, str(HERE.parents[1] / "shared"))
from build_example_dictionary import load_senses, wiktionary_senses

PROJECTS = ("gta-vi", *SOURCES)
CHINESE = re.compile(r"[\u3400-\u9fff]")
SPANISH_ONLY = (SPANISH - EN_HOMOGRAPHS) | {"hombre"}
NON_DEFINITION = re.compile(r"缩写|西班牙|西语|法语|德语|人名|地名|网络|复数形式|第三人称|过去分词|过去式|比较级|最高级|现在分词")
CONTROL = re.compile(r"~[^~\n]{1,120}~|https?://\S+|<[^>]+>|\\[nrt]")
BRACKET_TEXT = re.compile(r"\[([^\[\]]+)\]")
SOCIAL = re.compile(r"(?<![\w@#])[@#]\w+(?:[.-]\w+)*")
LITERAL = re.compile(r"(?<!\w)(?:[Cc]\+\+|[Cc]#|[A-Z][a-z]\.[A-Z]\.)(?!\w)")
INITIALS = re.compile(r"(?<!\w)(?:[A-Za-z]\.)+[A-Za-z]\.?(?!\w)|(?<!\w)[A-Z]+(?:&[A-Z]+)+(?!\w)")
QUOTED_PHRASE = re.compile(r"(?<!\w)'((?:the|a|an|my|your|this|that|some|no|very)\s+[^'\n]+?)'(?!\w)", re.I)
FOREIGN_RECORD = "原文均标为非英语"
FOREIGN_INSERT = "仅见于带语种标记的字幕片段"
QUOTED_LABEL = re.compile(r"``([^`\n]{1,160}?)''")
GTA_LABEL_TABLES = {
    "core/0922": ("载具", "the vehicle list", "载具列表"),
    "core/0924": ("载具改装", "the customization menu", "载具改装菜单"),
    "core/0919": ("物品分类", "the item menu", "物品菜单"),
    "story/0627": ("穿戴物品", "the outfit menu", "穿戴菜单"),
    "core/1061": ("名称", "the list of names", "名称列表"),
}


def digest(path, expected):
    with path.open("rb") as file:
        if hashlib.file_digest(file, "sha256").hexdigest() != expected:
            raise ValueError(f"Wrong source edition: {path.name}")


def raw_records(game, sources, dictionaries):
    if game != "gta-vi":
        path = (sources / SOURCES[game][0]).resolve()
        digest(path, SOURCES[game][1])
        yield from records(game, path, encoded_subtitles=True)
        return
    paths = [dictionaries / "en.tsv", dictionaries / "zh-game.tsv"]
    for path, expected in zip(paths, HASHES, strict=True):
        digest(path, expected)
    for (en, _, _), (zh, _, _) in zip(lines(paths[0]), lines(paths[1]), strict=True):
        if (en[0], en[5]) != (zh[0], zh[5]):
            raise ValueError(f"Mismatched bilingual records: {en[0]}")
        if en[5] in CATEGORIES:
            yield en[0], en[6], zh[6], en[5]


def base_entries(game, previous):
    folder = HERE.parent / game
    path = folder / ("lexicon/data.js" if game == "gta-vi" else "data.js")
    data = load(path)
    rows = data["rows"] if game == "gta-vi" else data
    published = {spelling_key(r[0]) for r in rows}
    translations = {}
    audited = {}
    if game == "gta-vi":
        reviewed = json.loads((folder / "tools/frequency-review.json").read_text(encoding="utf8"))
        manual = set(reviewed)
        audited = {word: {"refs": {item["example"]: ""}} for word, item in reviewed.items() if item.get("inventory")}
    else:
        reviewed = json.loads((folder / "reviewed.json").read_text(encoding="utf8"))
        manual = {spelling_key(item["word"]) for item in reviewed}
        audited = {spelling_key(item["word"]):item for item in reviewed if item.get("inventory")}
        translations = reviewed_translations(reviewed)
    return ((published - previous.keys()) | manual) - audited.keys(), translations, audited


def phrase_patterns(reviewed, literal_titles=()):
    by_anchor = defaultdict(list)
    for word in set(reviewed) | set(literal_titles):
        if (" " in word or word in literal_titles) and (anchor := re.search(r"\w+", word)):
            by_anchor[anchor[0]].append((word, exact_spelling(word)))
    return by_anchor


def source_spellings(game, original, place, phrases=None):
    text = matching_text(game, html.unescape(original))
    visible = VISIBLE.sub(r" \1 ", CONTROL.sub(" ",text)).replace("™"," ")
    visible = re.sub(r"\{[^{}]*\}", " ", visible)
    forms = Counter(spellings(visible))
    if phrases:
        # A name cannot span an interpolated character name or a formatting marker.
        text_for_names = MASK.sub(";", VISIBLE.sub(r" \1 ", CONTROL.sub(";", text))).translate(NORMAL)
        for anchor in set(re.findall(r"\w+", text_for_names.casefold())) & phrases.keys():
            for word, pattern in phrases[anchor]:
                count = len(pattern.findall(text_for_names))
                if count:
                    forms[word] = count
    for bracket in BRACKET_TEXT.findall(visible):
        if not NON_ENGLISH_TAG.match("["+bracket+"]") and "_" not in bracket:
            forms.update(spellings(bracket))
    # Keep the previous inventory traceable even when markup contains a possible name.
    for token, count in Counter(spellings(text)).items():
        forms[token] = max(forms[token],count)
    # Retain old split artifacts as review records so previously inventoried
    # spellings can still be accounted for after fixing interruption boundaries.
    if "--" in text:
        for token, count in Counter(spellings(text, LEGACY_TOKEN)).items():
            forms[token] = max(forms[token], count)
    exact = Counter()
    unquoted = QUOTED_PHRASE.sub(r"\1", visible.translate(NORMAL))
    for m in TOKEN.finditer(NON_LEXICAL.sub(" ",unquoted)):
        word = m[0].casefold()
        if word.startswith("'") or word.endswith("'"):
            quoted = word.startswith("'") and word.endswith("'")
            if any("LATIN" in unicodedata.name(c, "") for c in word) and (not quoted or word == "'n'"):
                exact[word] += 1
    for word,n in exact.items():
        forms[word] = max(forms[word],n)
    for pattern in (SOCIAL, INITIALS, LITERAL):
        forms.update(m[0].casefold() for m in pattern.finditer(visible))
    if game == "the-sims":
        if text[:1].isupper() and len(text) < 120:
            label = spelling_key(text)
            if label in names_by_word():
                forms[label] = max(forms[label], 1)
        if credit := parse_credit(text):
            credit_text = text.translate(NORMAL).casefold()
            for name in {name.translate(NORMAL).casefold() for _, name in credit[1]}:
                pattern = r"\s+".join(map(re.escape, name.split()))
                matches = re.findall(r"(?<![\w'-])" + pattern + r"(?![\w'-])", credit_text)
                if matches:
                    forms[name] = max(forms[name], len(matches))
        decorated = stylized_words(text)
        if decorated:
            for tokens in zip(*decorated):
                for word,n in Counter(t.casefold() for t in tokens).items():
                    forms[word] = max(forms[word],n)
    if place in {"speaker_name","说话人及技能","未关联对白的资源标签"} and len(text) < 100:
        if re.fullmatch(r"[\w’' .,()/#-]+", text) and re.search(r"[A-Za-z]", text):
            forms[text.strip().translate(NORMAL).casefold()] = 1
    return forms


def collect(game, sources, dictionaries, previous, cached):
    existing, site, audited = base_entries(game, previous)
    phrase_names = set(audited)
    literal_titles = set()
    if game == "the-sims":
        # Find complete credited names before scanning, including their uses outside the credits.
        source = sources / SOURCES[game][0]
        for _, text in sims_records(source.read_bytes()):
            if credit := parse_credit(html.unescape(text)):
                phrase_names.update(spelling_key(name) for _, name in credit[1] if " " in name)
                title = spelling_key(credit[0])
                if re.fullmatch(r"[a-z0-9][a-z0-9 '&(),.!?:-]*", title) and not title.isalpha():
                    literal_titles.add(title)
    phrases = phrase_patterns(phrase_names, literal_titles)
    ledger = HERE / "inventory" / (game + ".tsv")
    already_published = set()
    if ledger.exists():
        with ledger.open(encoding="utf8", newline="") as stream:
            already_published = {row["词形"] for row in csv.DictReader(stream, delimiter="\t")} & existing
        existing -= already_published
    corpus, occurrences, postings = [], Counter(), defaultdict(list)
    read = 0
    for rid, original, zh, place in raw_records(game, sources, dictionaries):
        read += 1
        english = subtitle_text(original) if game == "cyberpunk-2077" else original
        forms = source_spellings(game,english,place,phrases)
        if english != original:
            # Older inventories saw only scraps caught between nested formatting tags.
            # Keep their locators without counting them as English subtitle words.
            fragments = source_spellings(game,original,place)
            removed = fragments.keys() - forms.keys() - existing
            if removed:
                position = len(corpus)
                corpus.append((rid, original, "", place, False))
                for word in removed:
                    occurrences[word] += fragments[word]
                    postings[word].append(position)
            original = english
        missing = forms.keys() - existing
        if not missing:
            continue
        position = len(corpus)
        translation = zh or site.get(rid, "")
        machine = False
        if not translation and game in {"cyberpunk-2077","the-sims"}:
            translation = cached.get(original,"")
            machine = bool(translation)
        corpus.append((rid, original, translation, place, machine))
        for word in missing:
            occurrences[word] += forms[word]
            postings[word].append(position)
    return read, corpus, occurrences, postings, audited, already_published


def sense_fragments(gloss):
    # Only compare complete lexical translations. Grammatical boilerplate and specialist
    # abbreviations are too easily matched to an unrelated character elsewhere in a sentence.
    parts = re.split(r"[\n,，;；/、]|\\n", gloss)
    anchors = {}
    for part in parts:
        if NON_DEFINITION.search(part):
            continue
        part = re.sub(r"^(?:[a-z]+\.\s*)+", "", part.strip())
        for key in re.findall(r"[\u3400-\u9fff]{2,}", part):
            stem = key.removesuffix("的")
            if 2 <= len(stem) <= 10 and stem not in {"一个", "一种", "某种", "东西", "某人", "用于", "表示"}:
                anchors[stem] = key
    return anchors


def tagged_name(word, rows, positions, language):
    """Save exact social identifiers, pairing translated hashtags only when the mapping is unambiguous."""
    if not re.search(r"[A-Za-z]", word) or word.lstrip("@#") in SPANISH_ONLY:
        return None
    proofs, labels, chinese_tags = [], [], set()
    usable = []
    for i in positions:
        rid,en,zh,place,_ = rows[i]
        if place not in CATEGORIES or SKIP.search(en) or SPANISH_CAPTION.search(en):
            continue
        original, target = clean(en), simplified(clean(zh))
        token = next((m[0] for m in SOCIAL.finditer(original) if m[0].casefold()==word),None)
        if not token or not contains(original,word):
            continue
        label = original==token
        if label and word.startswith("#") and SOCIAL.fullmatch(target) and CHINESE.search(target):
            labels.append(rid)
        elif label and word.startswith("@") and target==original:
            labels.append(rid)
        else:
            if not CHINESE.search(target) or len(original.split()) < 3:
                continue
            lang, confidence = language.predict(" ".join(original.lower().split()))
            if lang[0]!="__label__en" or confidence[0]<.65:
                continue
        if word.startswith("#"):
            english = [m[0] for m in SOCIAL.finditer(original) if m[0].startswith("#")]
            translations = [m[0][1:] for m in SOCIAL.finditer(target) if m[0].startswith("#")]
            if len(english)==len(translations)==1 and CHINESE.search(translations[0]):
                chinese_tags.add(translations[0])
        proofs.append(rid)
        usable.append((label, len(original), token, rid))
    if not usable or (word.startswith("#") and len(chinese_tags)!=1):
        return None
    label, _, display, rid = min(usable)
    meaning = ("游戏中用于提及用户的社交账号 "+display+"。" if word.startswith("@") else
               "社交帖话题标签，游戏简中写作「#"+next(iter(chinese_tags))+"」。")
    meta = {"records": proofs}
    if labels:
        meta["additional"] = labels
    if label:
        meta["usage"] = ([f"The username shown is {display}.", f"界面显示的用户名是 {display}。"]
                         if word.startswith("@") else
                         [f"The post is tagged {display}.", f"帖子带有「#{next(iter(chinese_tags))}」话题标签。"])
    return [display,meaning,rid,"",False,meta]


def localized_label(word, rows, positions):
    """A complete label in a typed menu is independent bilingual evidence, even if it occurs once."""
    labels = []
    for i in positions:
        rid, en, zh, place, _ = rows[i]
        menu = GTA_LABEL_TABLES.get(rid.rsplit("/", 1)[0])
        if (menu and place == "ui" and en.casefold() == word and CHINESE.search(zh)
                and not SKIP.search(en) and not re.search(r"[~{}<>]", zh)):
            labels.append((rid, en, simplified(zh), menu))
    if not labels:
        return None
    names = {(kind, zh) for _, _, zh, (kind, _, _) in labels}
    proofs = {rid for rid, *_ in labels}
    for i in positions:
        rid, en, zh, place, _ = rows[i]
        if (place in CATEGORIES and en.casefold() == word and not SKIP.search(en)
                and any(simplified(zh) == translation for _, translation in names)):
            proofs.add(rid)
    rid, display, translation, (_, menu_en, menu_zh) = labels[0]
    gloss = "；".join(f"{kind}界面中的「{zh}」" for kind, zh in sorted(names)) + "。"
    usage = [f"Look for “{display}” in {menu_en}.", f"在{menu_zh}中可以找到「{translation}」。"]
    return [display, gloss, rid, translation, False,
            {"records": sorted(proofs), "additional": sorted(proofs), "usage": usage}]


def dialogue_name(word, rows, positions, language):
    """Align a name component only when both the speaking actor and a dialogue use it."""
    matched = defaultdict(set)
    display = None
    for i in positions:
        rid, en, zh, place, _ = rows[i]
        if not rid.startswith("actor/") or place != "说话人及技能":
            continue
        parts, translated = en.split(), zh.split("·")
        if len(parts) < 2 or len(parts) != len(translated) or not all(
                part.istitle() and part.isalpha() for part in parts):
            continue
        if not all(re.fullmatch(r"[\u3400-\u9fff]+", part) for part in translated):
            continue
        for part, name in zip(parts, translated, strict=True):
            if part.casefold() == word:
                display = part
                matched[name].add(zh)
    if len(matched) != 1:
        return None
    name, actors = next(iter(matched.items()))
    examples = []
    for i in positions:
        rid, en, zh, _, _ = rows[i]
        match = contains(en, word)
        if (not rid.startswith("actor/") and match and match[0] == display and name in zh
                and 3 <= len(en.split()) <= 40 and language.predict(" ".join(en.split()))[0][0] == "__label__en"):
            examples.append((abs(len(en.split()) - 9), rid, zh))
    if examples:
        _, rid, zh = min(examples)
        gloss = name + "，见于角色姓名" + "、".join("「" + actor + "」" for actor in sorted(actors)) + "。"
        return [display, gloss, rid, zh, False]
    return None


def colloquial_glosses(path, words):
    """Use the dictionary's verb-to-participle links instead of guessing stems from spelling."""
    target = {word[:-1] + "g": word for word in words if re.fullmatch("[a-z]+in'", word)}
    sources = defaultdict(set)
    with path.open(encoding="utf-8-sig", newline="") as stream:
        for row in csv.DictReader(stream):
            head = row["word"]
            if head in target:
                sources[target[head]].add(head)
            for relation in row["exchange"].split("/"):
                if relation.startswith("i:") and relation[2:] in target and head.islower():
                    sources[target[relation[2:]]].add(head)
    meanings = load_senses(path, {key for keys in sources.values() for key in keys})
    return {word: " / ".join(meanings[key] for key in sorted(keys) if key in meanings)
            for word, keys in sources.items()}


def clipped_entry(game, word, rows, positions, gloss, language):
    anchors = sense_fragments(gloss)
    if not anchors:
        return None
    proofs, senses, examples = [], set(), []
    for i in positions:
        rid, original, zh, place, machine = rows[i]
        en = clean(original)
        match = contains(en, word)
        if not match or excluded_text(original) or SKIP.search(original) or (game == "gta-vi" and place not in CATEGORIES):
            continue
        if game == "gta-vi" and (SPANISH_POST.fullmatch(original) or
                rid in supplementary_records() and word not in supplementary_records()[rid]):
            continue
        plain = language_input(original) if game == "gta-vi" else " ".join(en.lower().split())
        label, score = language.predict(plain)
        if label[0] != "__label__en" or score[0] < .65:
            continue
        proofs.append(rid)
        if not 3 <= len(en.split()) <= 45 or len(en) > 260:
            continue
        # Frequency counts all eligible spellings; a sense needs additional bilingual evidence.
        matched = {value for term, value in anchors.items() if term in zh}
        if not matched or machine:
            continue
        senses.update(matched)
        examples.append((abs(len(en.split()) - 9), rid, zh))
    if not examples:
        return None
    note = spoken_reviews().get(game, {}).get(word)
    if note:
        chosen = next((item for item in examples if item[1] == note[0]), None)
        if chosen is None:
            raise ValueError(f"{game}: missing bilingual reference for {word}: {note[0]}")
        _, rid, zh = chosen
        meaning = word[:-1] + "g 的口语省音。" + note[1]
    else:
        _, rid, zh = min(examples)
        meaning = word[:-1] + "g 的口语写法，在这些用例中指" + "、".join(sorted(senses)) + "。"
    entry = [word, meaning, rid, zh, False]
    if game == "gta-vi":
        register = "粗俗、口语" if note and note[1].startswith("粗俗") else "口语写法"
        entry.append({"records": proofs, "register": [register, meaning]})
    return entry


@lru_cache(maxsize=1)
def spoken_reviews():
    return json.loads((HERE / "spoken-form-review.json").read_text(encoding="utf8"))


@lru_cache(maxsize=1)
def reaction_senses():
    groups = defaultdict(list)
    for base, ipa, cue, meaning, register in json.loads((HERE / "gta-reactions.json").read_text(encoding="utf8")):
        key = re.sub(r"(.)\1+", r"\1", base.casefold())
        groups[key].append((base, ipa, re.compile(cue), meaning, register))
    return groups


def stretched_reaction(word, rows, positions):
    laugh = re.fullmatch(r"lo(?:lo)+l", word)
    if not laugh and not re.search(r"([a-z])\1\1", word):
        return None
    rules = reaction_senses().get("lol" if laugh else re.sub(r"(.)\1+", r"\1", word), ())
    matches, meanings, registers = [], set(), set()
    for base, ipa, cue, meaning, register in rules:
        if word == base.casefold():
            continue
        for i in positions:
            rid, en, zh, place, machine = rows[i]
            if (machine or place not in CATEGORIES or SKIP.search(en) or "西班牙语" in zh
                    or excluded_text(en) or not cue.search(clean(zh))):
                continue
            display = clean(en).strip(" \t.!?,…")
            if display.casefold() == word:
                matches.append((rid, display, zh))
                meanings.add(meaning)
                registers.add(register)
    if matches:
        rid, display, zh = min(matches)
        base, ipa = rules[0][:2]
        meaning = base + (" 的重复写法。" if laugh else " 的拉长写法。") + "".join(sorted(meanings))
        records = sorted({r[0] for r in matches})
        return [display, meaning, rid, zh, False,
                {"records":records, "additional":records, "ipa":ipa, "register":["、".join(sorted(registers)), meaning]}]


def music_credit(word, rows, positions):
    """Resolve a credit-only spelling against every original, keeping names and titles intact."""
    if len(word) < 2 or word in {"feat", "ft", "featuring", "and", "the", "by", "aka", "with", "dj"}:
        return None
    references, identities = {}, set()
    display = usage = None
    for i in positions:
        rid, original, _, _, _ = rows[i]
        credit = parse_credit(html.unescape(original))
        if not credit or not contains(original, word):
            return None
        title, names = credit
        is_title = spelling_key(title) == word
        if is_title:
            identities.add(f"曲名《{title}》")
            if display is None:
                display = title
                _, artist = names[0]
                usage = [f'The credits for “{title}” list {artist}.',
                         f'《{title}》的署名中列有 {artist}。']
        matched = []
        for role, name in names:
            hit = contains(name, word)
            if hit and (hit[0][0].isupper() or name.casefold() == word):
                matched.append((role, name, hit[0]))
        if not matched and not is_title:
            return None
        for role, name, token in matched:
            identities.add(f"{role}署名「{name}」" if name.casefold() == word else f"{role}署名「{name}」中的名字成分")
            if display is None:
                display = token
                # The English paraphrase avoids guessing whether a stage name denotes a person or a band.
                if role == "表演":
                    example = f'The performer credit for “{title}” lists {name}.'
                elif role == "创作":
                    example = f'The writing credits for “{title}” include {name}.'
                elif role == "创作者艺名":
                    example = f'The writing credits for “{title}” give {name} as an alias.'
                else:
                    example = f'{name} wrote and performed “{title}”.'
                usage = [example, f"《{title}》的{role}署名中有 {name}。"]
        roles = defaultdict(list)
        for role, name in names:
            roles[role].append(name)
        references[rid] = f"《{title}》" + "；".join(role + "署名包括 " + "、".join(group) for role, group in roles.items()) + "。"
    if not references:
        return None
    rid = next(iter(references))
    metadata = {"usage": usage, "refs": references, "origin": "excerpt", "scene": "音乐作品与署名"}
    if word in TITLE_READINGS:
        metadata["ipa"] = TITLE_READINGS[word]
    return [display, "游戏音乐中的" + "；".join(sorted(identities)) + "。", rid, references[rid], False, metadata]


@lru_cache(maxsize=20000)
def visible_layers(original):
    text = html.unescape(original)
    plain = re.sub(r"\{[^{}]*\}", " ", VISIBLE.sub(r" \1 ", CONTROL.sub(" ", text)))
    return plain, SOCIAL.sub(" ", plain)


@lru_cache(maxsize=None)
def reviewed_phrases_by_record(game):
    """Index reviewed multiword headwords only at their confirmed source locations."""
    path = HERE.parent / game / "reviewed.json"
    phrases = defaultdict(list)
    if path.exists():
        for item in json.loads(path.read_bytes()):
            if " " in item["word"]:
                for rid in item["refs"]:
                    phrases[rid].append(item["word"].translate(NORMAL).casefold())
    return phrases


def embedded_only(game, word, rows, positions):
    """Keep legacy tokens traceable while separating resource syntax from independently visible text."""
    if not positions or word.startswith(("@", "#")) or " " in word:
        return None
    labels = set()
    for i in positions:
        original = rows[i][1]
        plain, independent = visible_layers(original)
        if word.startswith("'") and not word.endswith("'"):
            normalized = independent.translate(NORMAL).casefold()
            unquoted = normalized
            for phrase in reviewed_phrases_by_record(game).get(rows[i][0], ()):
                if phrase.startswith(word[1:] + " "):
                    unquoted = unquoted.replace("'" + phrase + "'", phrase)
            if unquoted != normalized and word not in {m[0] for m in TOKEN.finditer(unquoted)}:
                labels.add("已核词组的开引号")
                continue
        if contains(independent, word):
            return None
        if plain != independent and contains(plain, word):
            labels.add("社交标识")
        elif plain != html.unescape(original) and contains(original, word):
            labels.add("资源标记")
        elif closing_quote(original, word):
            labels.add("成对引号")
        elif "--" in independent and word in spellings(independent, LEGACY_TOKEN) and word not in spellings(independent):
            labels.add("中断词形")
        else:
            return None
    return "闭引号被误作词尾撇号" if labels == {"成对引号"} else "仅见于" + "或".join(sorted(labels)) + "内部"


def closing_quote(original, word):
    if word.endswith("'"):
        return next((m[0] for m in QUOTED_LABEL.finditer(original)
                     if m[1].casefold().split()[-1:] == [word[:-1]]), None)


def select(game, word, rows, positions, glossary, language):
    # Counts never enter the decision. Every candidate, even a single occurrence, reaches this point.
    if game == "gta-vi" and (status := review_status(word)) != "待核":
        return status, None
    if positions and all(excluded_text(rows[i][1]) for i in positions):
        inside = any(rows[i][1].startswith(("<mothertongue ", "<kiroshi ")) for i in positions)
        return (FOREIGN_INSERT if inside else FOREIGN_RECORD), None
    if explanation := embedded_only(game, word, rows, positions):
        return explanation, None
    if game == "the-sims" and positions and all(stylized_words(rows[i][1]) for i in positions):
        pairs = {original.casefold():decoded.lower() for i in positions for original,decoded in stylized_words(rows[i][1])}
        if word in pairs:
            return "游戏异体英文，对应 " + pairs[word], None
        if word in pairs.values():
            return "由游戏异体英文还原的拼写", None
        return "异体英文字形的一部分", None
    if game == "gta-vi" and word.startswith(("@","#")):
        if not re.search("[A-Za-z]", word):
            return "纯编号或标记", None
        tag = tagged_name(word,rows,positions,language)
        return ("同版社交标识", tag) if tag else ("待核话题或标识的含义", None)
    if len(word)==1:
        return "待核字母、缩写或语气词", None
    if game == "the-sims" and (names := names_by_word().get(word)):
        entry = name_sense(names)
        metadata = entry[-1]
        witnessed = metadata["refs"]
        if not set(witnessed) <= {rows[i][0] for i in positions}:
            raise ValueError(f"Missing Sims name string for {word!r}")
        credits = [i for i in positions if parse_credit(rows[i][1]) and music_credit(word, rows, [i])]
        if credits:
            music = music_credit(word, rows, credits)
            entry[1] += " " + music[1]
            witnessed.update(music[-1]["refs"])
            metadata["excerptRefs"] = sorted(music[-1]["refs"])
        return ("同版角色字段" if all(rows[i][0] in witnessed for i in positions) else
                "同版角色字段，其他原文用法另核"), entry
    if word in SPANISH_ONLY:
        return "待辨外语、搭配或专名", None
    if game == "gta-vi" and (reaction := stretched_reaction(word, rows, positions)):
        return "同版英中感叹语与拉长拼写", reaction
    if game == "the-sims" and (credit := music_credit(word, rows, positions)):
        return "逐处核对的游戏音乐署名", credit
    if game == "the-sims" and (" " in word or not word.isalpha()):
        credited = []
        for pos in positions:
            credit = parse_credit(html.unescape(rows[pos][1]))
            if credit and (spelling_key(credit[0]) == word or
                           any(spelling_key(name) == word for _, name in credit[1])):
                credited.append(pos)
        if credited and (entry := music_credit(word, rows, credited)):
            entry[-1]["onlyRefs"] = True
            return "完整音乐署名，其他用法待核", entry
    if word.endswith("in'") and (clipped := clipped_entry(game, word, rows, positions, glossary.get(word, ""), language)):
        state = "已核口语省音与例句" if word in spoken_reviews().get(game, {}) else "口语省音与双语语境互证"
        return state, clipped
    if game == "disco-elysium":
        # Actor keys identify characters, objects and skills that actually speak.
        # Keep a whole label together, including the translator's disambiguation.
        for i in positions:
            rid, en, zh, place, _ = rows[i]
            if (place == "说话人及技能" and rid.startswith("actor/") and not en.isupper()
                    and en.strip().translate(NORMAL).casefold() == word and CHINESE.search(zh)
                    and not re.search(r"\b(?:tutorial agent|branch marker|placeholder|debug)\b", en, re.I)):
                return "同版对白标签", [en, "对白标签，游戏简中为「" + simplified(zh) + "」。", rid, zh, False]
        if name := dialogue_name(word, rows, positions, language):
            return "同版角色名与对白互证", name
    label_entry = localized_label(word, rows, positions) if game == "gta-vi" else None
    anchors = sense_fragments(glossary.get(word, ""))
    # A name can be recovered when an independent full bilingual label and a sentence
    # both use the same original spelling and the same Chinese name.
    labels = {zh.strip():en.strip() for i in positions for _,en,zh,_,machine in [rows[i]] if not machine
              if en.strip().translate(NORMAL).casefold() == word and en.strip()[:1].isupper()
              and re.fullmatch(r"[\u3400-\u9fff·]{2,12}", zh.strip())}
    if not anchors and not labels and label_entry:
        return "同版分类界面名称", label_entry
    if not anchors and not labels:
        return "待核独立义或名称", None
    best = None
    all_meanings = set()
    for i in positions:
        rid, original, zh, place, machine = rows[i]
        en = clean(html.unescape(original))
        matching_en = matching_text(game, en)
        if not zh or not CHINESE.search(zh) or not contains(matching_en, word):
            continue
        if (excluded_text(original) or SKIP.search(original)
                or re.search(r"[（(]西班牙语[）)]", zh)
                or not 3 <= len(en.split()) <= 55 or len(en) > 350):
            continue
        if game == "gta-vi" and (place not in CATEGORIES or word not in {w for group in blocks(original) for w in group}):
            continue
        if game == "gta-vi" and rid in supplementary_records() and word not in supplementary_records()[rid]:
            continue
        if game != "gta-vi" and not contains(MASK.sub(" ", matching_text(game, html.unescape(original))),word):
            continue
        zh = simplified(zh)
        named = [(k,v) for k,v in labels.items() if k in zh and re.search(r"(?<!\w)"+re.escape(v)+r"(?!\w)",en)]
        matched = sorted({meaning for key,meaning in anchors.items() if key in zh})
        if not named and not matched:
            continue
        label, confidence = language.predict(" ".join(en.lower().split()))
        if label[0] != "__label__en" or confidence[0] < .65:
            continue
        if named:
            term, display = max(named,key=lambda kv:len(kv[0]))
            meaning = term + "。"
        else:
            meaning = "、".join(matched) + "。"
            display = spelling_pattern(word).search(matching_en.translate(NORMAL))[0]
            if display[0].isupper() and display[1:].islower() and matching_en.startswith(display) and not named:
                display = word
        if not machine:
            all_meanings.update(matched)
        rank = (not machine,bool(named),len(matched),-abs(len(en.split())-10),-len(en))
        if best is None or rank > best[0]:
            best = (rank, [display,meaning,rid,zh,machine],matched,bool(named))
    if best:
        if best[1][-1]:
            return "待核例句与词义的对应", None
        if all_meanings and not best[3]:
            best[1][1] = "、".join(sorted(all_meanings))+"。"
    if not best and label_entry:
        return "同版分类界面名称", label_entry
    return ("双语文本匹配，待语境复核", best[1]) if best else ("待核例句与词义的对应", None)


def excluded_text(original):
    return (NON_ENGLISH_TAG.match(original) or SPANISH_CAPTION.search(original)
            or original.startswith(("<mothertongue ", "<kiroshi ")))


def review_context(rows, positions, word, chosen):
    if chosen:
        return next(rows[i] for i in positions if rows[i][0]==chosen[2])
    def rank(i):
        _,en,zh,_,machine = rows[i]
        usable = bool(contains(clean(en),word))
        english = not excluded_text(en)
        return (english,usable,bool(CHINESE.search(zh)) and not machine,3<=len(en.split())<=40,-abs(len(en)-100))
    return rows[max(positions,key=rank)]


def sweep(game, args, language, readings, speak, cached):
    folder = HERE.parent / game
    destination = folder / "corpus-forms.json"
    previous = json.loads(destination.read_text(encoding="utf8")) if destination.exists() else {}
    count, rows, frequencies, postings, audited, already_published = collect(game, args.sources, args.dictionaries, previous, cached)
    dictionary = args.dictionaries / "ecdict.csv"
    glosses = load_senses(dictionary, postings.keys())
    wiki = wiktionary_senses(args.dictionaries / "zhwiki-en.jsonl", postings.keys() - glosses.keys())
    glosses.update({w: item[1] for w, item in wiki.items()})
    glosses.update(colloquial_glosses(dictionary, postings))
    accepted, stats = {}, Counter()
    inventory = ["词形\t出现次数\t记录数\t处理结果\t示例原文键\n"]
    report = args.output / (game + "-all-forms.tsv")
    with atomic_text(report, "utf-8-sig") as handle:
        writer = csv.writer(handle, delimiter="\t", lineterminator="\n")
        writer.writerow(["词形","出现次数","记录数","结果","示例原文键","英文","中文","译文来源","全部原文键"])
        for word in sorted(postings,key=lambda w:(-frequencies[w],w)):
            positions = postings[word]
            if word in already_published:
                state, result = "已由原文词典收录", None
                item = review_context(rows, positions, word, None)
            elif word in audited:
                state, result = "已按原文校订", None
                proof = audited[word]["refs"]
                item = next(rows[i] for i in positions if rows[i][0] in proof)
            else:
                state, result = select(game,word,rows,positions,glosses,language)
                item = review_context(rows,positions,word,result)
            if result:
                display,meaning,rid,zh,machine,*metadata = result
                ipa = (metadata[0].get("ipa") if metadata else None) or reference_reading(display, readings, speak)
                entry = [display,ipa,meaning,rid]
                if game not in {"gta-vi","disco-elysium"}:
                    entry.append(zh)
                    if machine: entry.append("machine")
                entry.extend(metadata)
                accepted[word] = entry
            origin = ("待译" if not item[2] else "本站机译，待核" if item[4] else "同版游戏简中"
                      if game in {"gta-vi","disco-elysium"} else "官方配点器简中" if item[0].startswith("planner:") else "本站译文")
            if result and metadata and metadata[0].get("origin") == "excerpt" and (not item[2] or item[4]):
                origin = "本站节译"
                item = (item[0], item[1], zh, item[3], False)
            elif result and metadata and metadata[0].get("onlyRefs"):
                origin = "本站译文"
                item = (item[0], item[1], zh, item[3], False)
            writer.writerow([word,frequencies[word],len(positions),state,*item[:3],origin,json.dumps([rows[i][0] for i in positions])])
            inventory.append(f"{word}\t{frequencies[word]}\t{len(positions)}\t{state}\t{item[0]}\n")
            stats[state] += 1
        if args.baseline:
            old = json.loads(args.baseline.read_text(encoding="utf8"))[game]
            missing = set(old) - postings.keys() - base_entries(game, {})[0]
            if missing:
                raise ValueError(f"{game}: earlier inventory forms unaccounted for: {sorted(missing)}")
        if missing := audited.keys() - postings.keys():
            raise ValueError(f"{game}: reviewed spellings absent from original texts: {sorted(missing)}")
    ledger = HERE / "inventory" / (game + ".tsv")
    contents = "".join(inventory).encode("utf8")
    if args.verify:
        if not ledger.is_file() or ledger.read_bytes() != contents:
            raise ValueError(f"{game}: spelling inventory does not match its source records")
        raw = load(folder / ("lexicon/data.js" if game=="gta-vi" else "data.js"))
        actual = {spelling_key(r[0]) for r in (raw["rows"] if game=="gta-vi" else raw)}
        unpublished = (accepted.keys() | audited.keys()) - actual
        if previous != accepted or unpublished:
            changed = sorted(k for k in accepted.keys() & previous.keys() if accepted[k] != previous[k])
            raise ValueError(f"{game}: added {sorted(accepted.keys()-previous.keys())[:10]}, "
                             f"removed {sorted(previous.keys()-accepted.keys())[:10]}, changed {changed[:10]}, "
                             f"absent from published glossary {sorted(unpublished)[:10]}")
    elif not args.inventory_only:
        content = "{\n" + ",\n".join("  "+json.dumps(w,ensure_ascii=False)+": "+json.dumps(v,ensure_ascii=False)
                                     for w,v in sorted(accepted.items())) + "\n}\n"
        with atomic_text(destination) as output:
            output.write(content)
        ledger.parent.mkdir(exist_ok=True)
        with atomic_text(ledger) as output:
            output.write("".join(inventory))
    print(game, count, "source records;", len(postings), "candidate spellings;", dict(stats),flush=True)


def main():
    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    for name in ("sources","dictionaries"):
        parser.add_argument(name,type=Path)
    modes=parser.add_mutually_exclusive_group()
    modes.add_argument("--verify",action="store_true")
    modes.add_argument("--inventory-only",action="store_true",help="Only refresh the exhaustive evidence reports")
    parser.add_argument("--project", choices=PROJECTS, help="Rebuild or verify one game's complete inventory")
    parser.add_argument("--baseline",type=Path,help="Previously inventoried spellings, as a JSON object keyed by game")
    parser.add_argument("--translation-cache",type=Path,help="Optional exact-English translation memory used for these editions")
    parser.add_argument("--output", required=True, type=report_directory)
    args = parser.parse_args()
    model = fasttext.load_model(str(args.dictionaries / "lid.176.ftz"))
    readings, speak = load_dictionary(args.dictionaries / "en_US.txt"), transcriber()
    cached = {}
    if args.translation_cache:
        with sqlite3.connect(args.translation_cache.resolve().as_uri()+"?mode=ro",uri=True) as db:
            cached = dict(db.execute("SELECT english, translation FROM excerpts"))
    for game in ([args.project] if args.project else PROJECTS):
        sweep(game,args,model,readings,speak,cached)


if __name__ == "__main__":
    main()
