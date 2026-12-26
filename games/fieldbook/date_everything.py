"""Scan a paired Date Everything! snapshot into a local word and provenance index."""

import argparse
from collections import Counter, defaultdict
from contextlib import closing
from functools import lru_cache
import hashlib
import html
import json
from pathlib import Path
import re
import shutil
import sqlite3
import sys
from tempfile import TemporaryDirectory
import unicodedata
from zipfile import ZipFile

from spelling_keys import spelling_key

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gta-vi" / "tools"))
from atomic_text import atomic_text
from publish_shards import library_rows, shard_files
from word_boundaries import bounded, exact_spelling


INK_START = b'{"inkVersion":'
SPEAKER = re.compile(r"^([^:\n]{1,40})::(?!:)\s*")
WORD = re.compile(bounded(
    r"(?:\d+(?:,\d{3})*(?:\.\d+)?(?:st|nd|rd|th)|\d+(?:,\d{3})*\.\d+[^\W\d_]+"
    r"|'?[^\W_]+(?:(?:-'|'-|['-])[^\W_]+)*'?)", r"\w"
))
MARKUP = re.compile(r"https?://\S+|www\.\S+|<[^>]*>|\{[^}]*\}|~[A-Z0-9_]+~|\\[nrt]")
INLINE_TAG = re.compile(r"<[^>]*>")
PASTA_EMOJI_TAG = re.compile(
    r":(?:acorn|bitinglip|checkmark|devilemoji|eggplant|eyes|house|lips|lipstickprint|"
    r"okfinger|questionmark|rainbow|sweatdrops|sweatingface|wind)(?=:)"
)
DAEMON_SPLIT_LINES = {
    "Yo u squashe d the bu g! Or shoul d I sa y": "You squashed the bug! Or should I say",
    "the bu g squashe d /yo u/": "the bug squashed /you/",
}
TEXTBOX_FACE_FORMS = frozenset({
    "0ᴗ0", "ʃ", "ʅ", "ʔ", "ʕ", "ʕⴲᎲⴲʔ", "ʖ", "ʡ", "ʢ",
    "ˆᴗ", "๑ᴖ", "ᴖ", "ᴖ๑", "ᴗ", "ᴥ", "ꈍᴗꈍ",
})
PUNCTUATED_WORD = re.compile(
    r"(?<!\w)(?:(?:[A-Za-z]\.)+[A-Za-z]\.?|[A-Z][a-z]\.[A-Z]\.|"
    r"[A-Z]{1,4}(?:&[A-Z]{1,4})+|[Cc](?:\+\+|#))(?!\w)"
)
HANDLE = re.compile(r"(?<![\w@#])[@#]\w+(?:[.-]\w+)*")
DLC_ROOTS = {"lucinda_lavish", "mikey_micro"}
NON_RELEASE_ROOTS = {"qa_debug", "tresta_test"}
DLC_VARIABLE = re.compile(r"^(?:lucinda_|mikey_|skylar_dlc_|early_bird)", re.I)
DLC_EXPLICIT = re.compile(r"\b(?:DLC|Lucinda Lavish|Mikey Transaction|Michael Transaction|Early Bird)\b", re.I)
LANGUAGE_MARKER = re.compile(r"\[(?:[a-z]{2}[-_][a-z]{2}|in Spanish)\]|\bspeaks? in Spanish\b", re.I)
CJK = re.compile(r"[\u3400-\u9fff]")
FIELD_PART = re.compile(r"([^.\[\]]+)|\[(\d+)\]")
ELISIONS = {"'em", "'im", "'er", "'cause", "'cuz", "'cos", "'til", "'tis", "'twas", "'tween", "'round",
            "'bout", "'n", "'neath", "'sup", "'kay", "'scuse", "'gainst", "'cept", "'specially",
            "'fore", "'fraid", "'lil", "'course", "'ol", "'un", "'spose"}


def load_ink(path):
    asset = path.read_bytes()
    start = asset.index(INK_START)
    script, _ = json.JSONDecoder().raw_decode(asset[start:].decode("utf-8", errors="surrogateescape"))
    if script["inkVersion"] != 21:
        raise ValueError("Unexpected Ink format")
    return script


def walk(container, path=()):
    """Enumerate compiled Ink output slots and retain nearby source metadata."""
    in_tag = in_expression = in_string = False
    slot = None
    slots = []
    for index, value in enumerate(container[:-1]):
        location = (*path, str(index))
        if isinstance(value, list):
            yield from walk(value, location)
        elif isinstance(value, dict):
            if slot and value.get("var") and str(value.get("->", "")).startswith("$r"):
                slot["kind"] = "选项"
            if DLC_VARIABLE.match(str(value.get("VAR?", ""))):
                yield "dlc_condition", path, None
        elif value == "#":
            in_tag = True
        elif value == "/#":
            in_tag = False
        elif in_tag:
            if isinstance(value, str) and value.startswith("^"):
                yield "tag", location, value[1:]
                if slot and value.startswith("^audio_name "):
                    slot["audio"] = value.removeprefix("^audio_name ").strip()
        elif value == "ev":
            in_expression = True
        elif value == "/ev":
            in_expression = False
        elif value == "str":
            in_string = True
        elif value == "/str":
            in_string = False
        elif isinstance(value, str) and value.startswith("^") and not (in_expression or in_string):
            speaker = SPEAKER.match(value[1:])
            slot = {
                "kind": "对白" if speaker else "叙述",
                "speaker": speaker[1] if speaker else "",
                "audio": "",
                "body": SPEAKER.sub("", value[1:], count=1),
            }
            slots.append((location, slot))
    for location, metadata in slots:
        yield "text", location, metadata
    if container and isinstance(container[-1], dict):
        for name, child in container[-1].items():
            if isinstance(child, list):
                yield from walk(child, (*path, name))


def word_forms(text):
    """Keep contractions, compounds and low-frequency spellings for editorial review."""
    visible = MARKUP.sub(" ", unicodedata.normalize("NFKC", html.unescape(text)))
    # Lyric inserts "ornado" into "tarnation" in a title. Keep the original for display.
    visible = re.sub(r"\bT\(ornado\)arnation\b", "tarnation", visible, flags=re.IGNORECASE)
    # Harper spaces out "permanent" for emphasis. It still counts as one word.
    visible = re.sub(r"\bP\s+E\s+R\s+M\s+A\s+N\s+E\s+N\s+T\b", "permanent", visible)
    protected = []

    def preserve(match):
        word = spelling_key(match[0])
        if latin_word(word):
            protected.append(word)
        return " "

    visible = PUNCTUATED_WORD.sub(preserve, HANDLE.sub(preserve, visible))
    yield from protected
    visible = spelling_key(visible).replace("—", " ").replace("–", " ")
    for match in WORD.finditer(visible):
        form = match[0]
        if form.startswith("'") and form.endswith("'"):
            form = form[:-1] if form[:-1] in ELISIONS else form.strip("'")
        elif form.startswith("'") and form not in ELISIONS:
            form = form[1:]
        elif form in {"this'", "cool'"} or (form.endswith("'") and not form.endswith(("in'", "s'", "ol'", "o'"))):
            # In quoted phrases ending in this or cool, the final mark closes the quote.
            form = form[:-1]
        if latin_word(form):
            yield form


def latin_word(spelling):
    return any("a" <= ch <= "z" or not ch.isascii() and "LATIN" in unicodedata.name(ch, "")
               for ch in spelling)


def scope(path, english, gated):
    if path[0] in DLC_ROOTS or "skylar_hello_dlc" in path or DLC_EXPLICIT.search(english):
        return "资料片"
    if path[0] in NON_RELEASE_ROOTS:
        return "测试脚本"
    if any(path[:length] in gated for length in range(1, len(path))):
        if path[0] in {"epilogue_final", "scandalabra_candelabra"}:
            # These containers are the character-specific endings behind the DLC state checks.
            return "资料片"
        return "共享分支待核"
    if path[0] == "home":
        return "房屋调试菜单待核"
    if path[0] == "critical_path_sorter":
        return "脚本控制记录"
    if path[0] == "daemon_bug":
        body = visible_text(english).strip()
        if body.startswith("public static string OutputButtons("):
            return "程序源码"
        if body == "daemon_ending = null" or re.fullmatch(r"collectable_(?:hold|release) daemon [1-3]", body):
            return "脚本控制记录"
    if path == ("vaughn_mousetrap", "vaughn_hold_out", "0", "c-0", "8", "b", "1"):
        if visible_text(english).strip() == 'vaughn_rats = "plush":':
            return "脚本控制记录"
    if path[0] == "mitchell_food" and visible_text(english).strip().casefold() == "a he ʻōlelo hawaiʻi kamaʻilio iki.":
        return "语言待核"
    if LANGUAGE_MARKER.search(english):
        return "语言待核"
    return "本体候选"


def catalogue_leads(db):
    """Attach reviewed Daily spellings as leads for a new context review."""
    published = library_rows("games")
    remaining = {row[0] for row in db.execute("SELECT word FROM frequency")}
    leads = []
    for row in published:
        word = spelling_key(row[0])
        if word in remaining and row[1] and row[2]:
            meanings = list(dict.fromkeys(group[1] for group in row[2]))
            leads.append((word, row[1], json.dumps(meanings, ensure_ascii=False)))
            remaining.remove(word)
    db.executemany("INSERT INTO catalogue_lead VALUES (?, ?, ?)", leads)
    return {"已有同形条目": len(leads), "待补词典资料": len(remaining)}


def dictionary_and_example_leads(db):
    """Find independent dictionary entries and attributed bilingual examples for review."""
    root = Path(__file__).resolve().parents[2]
    words = {word for word, in db.execute("SELECT word FROM frequency")}
    dictionary = {}
    for name, part in shard_files(root / "shared/example-words").items():
        if not name.startswith("dictionary-"):
            continue
        script = part.read_text(encoding="utf-8")
        records, _ = json.JSONDecoder().raw_decode(script.partition(" = ")[2])
        for word, entry in records.items():
            if word in words and entry[0] and entry[1]:
                dictionary[word] = (entry[0], entry[1], name)
    db.executemany("INSERT INTO dictionary_lead VALUES (?, ?, ?, ?)",
                   ((word, *entry) for word, entry in sorted(dictionary.items())))

    examples = set()
    for game in ("cyberpunk-2077", "disco-elysium", "the-sims"):
        script = (root / "games" / game / "data.js").read_text(encoding="utf-8")
        entries, _ = json.JSONDecoder().raw_decode(script.partition(" = ")[2])
        for entry in entries:
            word = spelling_key(entry[0])
            example = entry[3]
            if word not in words or not example or len(example) != 3:
                continue
            english, chinese, credit = example
            if not english or not chinese or not credit or len(credit) != 6:
                continue
            english_id, _, _, chinese_id, _, _ = credit
            if (str(english_id).isdecimal() and str(chinese_id).isdecimal()
                    and int(english_id) > 0 and int(chinese_id) > 0 and word in word_forms(english)):
                examples.add((word, int(english_id), int(chinese_id), game))
    db.executemany("INSERT INTO example_lead VALUES (?, ?, ?, ?)", sorted(examples))
    with_readings = {word for word, in db.execute("SELECT word FROM catalogue_lead")} | dictionary.keys()
    with_examples = {word for word, *_ in examples}
    return {"已有读音和义项线索": len(with_readings),
            "已有署名双语例句线索": len(with_examples),
            "两类线索齐备": len(with_readings & with_examples),
            "待补读音或义项线索": len(words - with_readings)}


def ui_field_value(tree, field):
    """Resolve a serialized Unity field path such as facts[0]."""
    for key, index in FIELD_PART.findall(field):
        tree = tree[int(index)] if index else tree[key]
    return tree


def language_status(value, english, chinese_keys):
    """Identify what can be proved from an actual field value."""
    if not isinstance(value, str):
        return "字段不是字符串"
    if CJK.search(value):
        return "字段含中文"
    if value == english:
        return "英文由运行时映射覆盖" if value in chinese_keys else "字段仍为原英文"
    if english == "S.P.E.C.S" and value == "S.P.E.C.S.":
        return "英文缩写标点变体"
    if english == " the Floory" and value == "Floory":
        return "英文名称去掉冠词"
    return "字段内容不同" if value.strip() else "字段为空"


def inspect_ui_assets(catalogue, data_root, chinese_keys):
    """Check UI object IDs in the supplied patch without loading its game assemblies."""
    import UnityPy

    files = {path.name: path for path in data_root.rglob("*")
             if path.suffix in {".assets", ".bundle"}}
    requested = defaultdict(list)
    achievement_templates = {}
    for key, entry in catalogue.items():
        if key.startswith("ui|"):
            _, filename, object_id, _ = key.split("|", 3)
            requested[filename].append((key, int(object_id), entry["en"]))

    for filename, items in sorted(requested.items()):
        if filename not in files:
            for key, _, _ in items:
                yield key, "补丁缺少资源文件", False, "缺少文件", ""
            continue
        environment = UnityPy.load(str(files[filename]))
        wanted = {object_id for _, object_id, _ in items}
        objects = defaultdict(list)
        for obj in environment.objects:
            if obj.path_id in wanted and obj.type.name == "MonoBehaviour":
                objects[obj.path_id].append(obj)
        @lru_cache(maxsize=None)
        def read_tree(object_id):
            try:
                return objects[object_id][0].read_typetree()
            except (ValueError, TypeError, AttributeError, IndexError, KeyError):
                return None

        for key, object_id, english in items:
            matches = objects[object_id]
            if len(matches) != 1:
                yield key, "对象编号重复" if matches else "未找到对应对象", False, "对象待核", ""
                continue
            raw = matches[0].get_raw_data()
            encoded = english.encode("utf-8")
            # Unity stores a serialized string as its little-endian UTF-8 byte length and payload.
            serialized = len(encoded).to_bytes(4, "little") + encoded
            tree = read_tree(object_id)
            field = key.split("|", 3)[3]
            entry = catalogue[key]
            evidence = "资源自带类型树" if tree is not None else ""
            name = entry.get("_asset")
            if entry.get("_cls") == "Achievement" and name:
                # This patch duplicates the achievement objects in a typed bundle.
                # Borrow a schema only when the catalogue identifies the same object and EN value.
                if filename == "base_leftovers_asset_assets_all.bundle" and tree and tree.get("m_Name") == name:
                    if tree.get(field) == english:
                        achievement_templates[name, field, english] = matches[0].serialized_type.node
                elif filename == "resources.assets" and tree is None:
                    template = achievement_templates.get((name, field, english))
                    if template is not None:
                        try:
                            resolved = matches[0].read_typetree(nodes=template)
                        except (ValueError, TypeError, AttributeError, IndexError, KeyError):
                            pass
                        else:
                            if resolved.get("m_Name") == name:
                                tree = resolved
                                evidence = "同名成就对象类型树"
            if tree is None:
                status = "缺少类型树"
            else:
                try:
                    value = ui_field_value(tree, field)
                except (IndexError, KeyError, TypeError):
                    status = "未找到字段"
                else:
                    status = language_status(value, english, chinese_keys)
            yield key, "对象编号匹配", bool(english and serialized in raw), status, evidence
        read_tree.cache_clear()


def phrase_text(text):
    return spelling_key(INLINE_TAG.sub("", html.unescape(text))).replace("\xa0", " ")


def visible_text(text):
    """Remove the serialized speaker label and inline display tags."""
    return INLINE_TAG.sub("", SPEAKER.sub("", html.unescape(text), count=1)).replace("\xa0", " ")


def source_lexical_text(path, english):
    """Keep game display tokens out of the index without changing source cards."""
    body = visible_text(english)
    if path.startswith("tbc_ui.tbc_pasta."):
        # Adjacent tags can share a colon, as in :eggplant:sweatdrops:.
        body = PASTA_EMOJI_TAG.sub(" ", body)
    if path.startswith("daemon_bug."):
        body = DAEMON_SPLIT_LINES.get(body.strip(), body)
    return body


def source_word_counts(path, english):
    """Count visible spellings while preserving the unmodified text for source cards."""
    body = source_lexical_text(path, english)
    if path == "beverly_beverage.mocktail_bev_drinks.0.c-0.23.g-0.24.g-0.8":
        # This line breaks "best" into two pieces. Neither piece is a standalone word.
        body = body.replace("the be st adevirtISNG", "the adevirtISNG", 1)
    counts = Counter(word_forms(body))
    if path.startswith("tbc_ui."):
        # These forms are facial features in Textbox-Chan's emoticons.
        for form in TEXTBOX_FACE_FORMS:
            counts.pop(form, None)
    return counts


def index_reviewed_phrases(db, entries, source_text):
    """Count contiguous authored phrases in the same base records as single words."""
    phrases = {row["word"] for row in entries if " " in row["word"]}
    old_phrases = {word for word, in db.execute("SELECT word FROM reviewed_entry WHERE instr(word, ' ') > 0")}
    added_phrases = phrases - old_phrases
    if added_phrases and source_text is None:
        raise ValueError("English source records are required to verify reviewed phrases.")
    db.executemany("DELETE FROM occurrence WHERE word=?", ((word,) for word in old_phrases - phrases))
    if not added_phrases:
        return
    patterns = [(word, word.split(" ", 1)[0], exact_spelling(word)) for word in sorted(added_phrases)]
    for path, in db.execute("SELECT path FROM source WHERE scope='本体候选'"):
        body = phrase_text(source_lexical_text(path, source_text[path]))
        for word, first_word, pattern in patterns:
            if first_word not in body:
                continue
            count = sum(1 for _ in pattern.finditer(body))
            if count:
                db.execute("INSERT INTO occurrence VALUES (?, ?, ?)", (word, path, count))


def attach_reviewed_entries(db, source_text=None):
    """Promote edited entries with bilingual examples and recorded base-game occurrences."""
    entries = json.loads(Path(__file__).with_name("date-everything-reviewed.json").read_text(encoding="utf-8"))
    corrections = json.loads(Path(__file__).with_name("example-translations.json").read_text(encoding="utf-8"))
    db.execute("""
        CREATE TABLE IF NOT EXISTS reviewed_entry (
            word TEXT PRIMARY KEY, ipa TEXT NOT NULL, meaning TEXT NOT NULL,
            example_en TEXT NOT NULL, example_zh TEXT NOT NULL, example_credit TEXT NOT NULL,
            display TEXT NOT NULL DEFAULT '', example_attribution TEXT
        )
    """)
    columns = {column[1] for column in db.execute("PRAGMA table_info(reviewed_entry)")}
    if "display" not in columns:
        db.execute("ALTER TABLE reviewed_entry ADD COLUMN display TEXT NOT NULL DEFAULT ''")
    if "example_attribution" not in columns:
        db.execute("ALTER TABLE reviewed_entry ADD COLUMN example_attribution TEXT")
    db.execute("""
        CREATE VIEW IF NOT EXISTS reviewed_occurrence AS
        SELECT occurrence.word, path, count, kind, speaker, audio
        FROM reviewed_entry
        JOIN occurrence USING (word)
        JOIN source USING (path)
        WHERE scope = '本体候选';
    """)
    index_reviewed_phrases(db, entries, source_text)
    base_words = {word for word, in db.execute("SELECT word FROM frequency")}
    rows = []
    for entry in entries:
        word = entry["word"]
        display = entry.get("display", word)
        ipa = entry["ipa"]
        meaning = entry["meaning"]
        english, chinese = entry["example"]
        attribution = entry.get("credit")
        if attribution is not None:
            if (not isinstance(attribution, list) or len(attribution) != 6
                    or not valid_example_credit(attribution[:3])
                    or (attribution[3:] != [None, "", 0] and not valid_example_credit(attribution[3:]))):
                raise ValueError(f"Invalid bilingual example attribution: {word}")
            corrected = corrections.get(str(attribution[0]))
            if corrected:
                chinese = corrected
                attribution = attribution[:3]
        if (word != spelling_key(display) or
                not re.fullmatch(r"/[^/\sɹ]+(?: [^/\sɹ]+)*/", ipa)):
            raise ValueError(f"Invalid spelling or reference pronunciation: {word}")
        exact_example = (exact_spelling(word).search(phrase_text(english)) if " " in word
                         else word in word_forms(english))
        if (not exact_example or not re.search(r"[\u3400-\u9fff]", chinese)
                or not re.search(r"[\u3400-\u9fff]", meaning)):
            raise ValueError(f"Missing exact-spelling bilingual example or Chinese sense: {word}")
        if word not in base_words:
            raise ValueError(f"Reviewed spelling has no base-game source: {word}")
        rows.append((word, ipa, meaning, english, chinese, "Tatoeba" if attribution else "本站例句",
                     display, json.dumps(attribution, ensure_ascii=False) if attribution else None))
    db.execute("DELETE FROM reviewed_entry")
    db.executemany("INSERT INTO reviewed_entry VALUES (?, ?, ?, ?, ?, ?, ?, ?)", rows)
    return len(rows)


def valid_example_credit(credit):
    """Validate a source sentence ID, author and license flag."""
    sentence_id, author, license_flag = credit
    return (type(sentence_id) is int and sentence_id > 0
            and isinstance(author, str) and bool(author.strip())
            and type(license_flag) is int and license_flag in (0, 1))


def publish_reviewed(db, destination):
    """Export edited definitions and source locators for the shared Daily builder."""
    packed = destination.parent / "locations"
    packed.mkdir(exist_ok=True)
    block_size = 256
    block = []
    offset = 0
    block_index = 0

    def write_block():
        with atomic_text(packed / f"{block_index}.js") as stream:
            stream.write("document.currentScript.records = " +
                         json.dumps(block, ensure_ascii=False, separators=(",", ":")) + ";\n")

    rows = []
    for word, display, ipa, meaning, english, chinese, attribution, count in db.execute("""
        SELECT word, display, ipa, meaning, example_en, example_zh, example_attribution, occurrences
        FROM reviewed_entry JOIN frequency USING (word)
        ORDER BY word
    """):
        records = db.execute(
            "SELECT path, kind, speaker FROM reviewed_occurrence WHERE word=? ORDER BY path", (word,)
        ).fetchall()
        mask = 0
        start = offset
        for location, kind, speaker in records:
            mask |= 2 if kind == "选项" else 1
            block.append([location, " · ".join(filter(None, (kind, speaker)))])
            offset += 1
            if len(block) == block_size:
                write_block()
                block.clear()
                block_index += 1
        rows.append([display, ipa.strip("/"), meaning, english, chinese, count, mask, start, offset-start,
                     json.loads(attribution) if attribution else None])
    if block:
        write_block()
        block_index += 1
    for stale in packed.glob("*.js"):
        if stale.stem.isascii() and stale.stem.isdecimal() and int(stale.stem) >= block_index:
            stale.unlink()
    with atomic_text(destination) as stream:
        stream.write("const dateEverythingLocationBlockSize = " + str(block_size) + ";\n" +
                     "const dateEverythingEntries = " + json.dumps(rows, ensure_ascii=False, indent=2) + ";\n")


def write_ink_shard(destination, records):
    """Write a content-addressed local source payload once."""
    payload = "document.currentScript.records = " + json.dumps(records, ensure_ascii=False, separators=(",", ":")) + ";\n"
    digest = hashlib.sha256(payload.encode("utf-8")).hexdigest()[:24]
    record_file = destination / f"{digest}.js"
    if not record_file.exists():
        with atomic_text(record_file) as stream:
            stream.write(payload)
    return digest


def export_local_sources(db, archive, asset):
    """Build local-only bilingual reading cards from the same paired Ink snapshot."""
    hashes = dict(db.execute("SELECT key, value FROM metadata"))
    if (hashes["英文压缩包 SHA-256"] != file_hash(archive) or
            hashes["中文资源 SHA-256"] != file_hash(asset)):
        raise ValueError("Local source files do not match the scanned snapshot.")
    with ZipFile(archive) as source:
        english = json.loads(source.read("translations_compiled.json"))
    chinese = {".".join(path): item["body"] for kind, path, item in walk(load_ink(asset)["root"]) if kind == "text"}
    destination = Path(__file__).resolve().parents[1] / "date-everything/local-source"
    notes = json.loads(destination.with_name("translation-notes.json").read_text(encoding="utf8"))
    for path, translation in notes.items():
        if (path not in chinese or "ink|" + path not in english
                or not isinstance(translation, str) or not CJK.search(translation)):
            raise ValueError(f"Invalid Date Everything! translation note: {path}")
    destination.mkdir(parents=True, exist_ok=True)
    offsets = {}
    start = 0
    shard_size = 256
    for word, source_count in db.execute("""
        SELECT word, sources FROM reviewed_entry JOIN frequency USING (word) ORDER BY word
    """):
        records = []
        for path, kind in db.execute("SELECT path, kind FROM reviewed_occurrence WHERE word=? ORDER BY path", (word,)):
            en = visible_text(english["ink|" + path]["en"])
            zh = visible_text(chinese[path])
            digest = hashlib.sha256(" ".join(unicodedata.normalize("NFC", en).split()).encode("utf-8")).hexdigest()[:16]
            record = [digest, en, zh, kind]
            if path in notes:
                record.append(notes[path])
            records.append(record)
        if len(records) > shard_size:
            groups = [[row[0], bool(CJK.search(row[2]) or len(row) == 5)] for row in records]
            shards = [write_ink_shard(destination, records[offset:offset + shard_size])
                      for offset in range(0, len(records), shard_size)]
            digest = write_ink_shard(destination, {"groups": groups, "shards": shards, "size": shard_size})
        else:
            digest = write_ink_shard(destination, records)
        offsets[word] = [start, source_count, digest]
        start += source_count
    with atomic_text(destination / "index.js") as stream:
        stream.write("document.currentScript.records = " +
                     json.dumps(offsets, ensure_ascii=False, separators=(",", ":")) + ";\n")


def create_pending_review(db):
    """Expose remaining base spellings and evidence without copying the dialogue."""
    db.execute("""
        CREATE VIEW IF NOT EXISTS pending_review AS
        SELECT frequency.word, frequency.occurrences, frequency.sources,
               COALESCE(dictionary_lead.ipa, catalogue_lead.ipa) AS reference_ipa,
               dictionary_lead.meaning AS dictionary_meaning,
               catalogue_lead.meanings_json AS catalogue_meanings,
               EXISTS (SELECT 1 FROM example_lead WHERE example_lead.word = frequency.word) AS has_example_lead
        FROM frequency
        LEFT JOIN dictionary_lead USING (word)
        LEFT JOIN catalogue_lead USING (word)
        WHERE NOT EXISTS (SELECT 1 FROM reviewed_entry WHERE reviewed_entry.word = frequency.word)
    """)
    db.execute("""
        CREATE VIEW IF NOT EXISTS pending_review_occurrence AS
        SELECT occurrence.word, path, count, kind, speaker, audio
        FROM occurrence
        JOIN source USING (path)
        WHERE scope = '本体候选'
          AND NOT EXISTS (SELECT 1 FROM reviewed_entry WHERE reviewed_entry.word = occurrence.word)
    """)


def scan_fingerprint(archive, asset, textmap, verify_ui_assets):
    """Capture the input bytes and rules used for paired text and UI coverage."""
    rules = (Path(__file__), Path(__file__).with_name("spelling_keys.py"),
             Path(__file__).resolve().parents[1] / "gta-vi/tools/word_boundaries.py")
    inputs = [("archive", archive), ("resources", asset), ("textmap", textmap)]
    inputs.extend((path.name, path) for path in rules)
    if verify_ui_assets:
        inputs.extend(
            (str(path.relative_to(asset.parent)), path)
            for path in sorted(asset.parent.rglob("*"))
            if path.is_file() and path != asset and path.suffix in {".assets", ".bundle"}
        )
    return json.dumps({
        "ui": verify_ui_assets,
        "inputs": {name: file_hash(path) for name, path in inputs},
    }, sort_keys=True)


def file_hash(path):
    """Hash a source file without loading it wholly into memory."""
    with path.open("rb") as stream:
        return hashlib.file_digest(stream, "sha256").hexdigest()


def update_from_scan(previous, archive, database, fingerprint):
    """Reuse checked text and UI evidence in a new database if the inputs match."""
    with closing(sqlite3.connect(previous.as_uri() + "?mode=ro", uri=True)) as source:
        metadata = dict(source.execute("SELECT key, value FROM metadata"))
        if metadata.get("扫描指纹") != fingerprint:
            return None
        with closing(sqlite3.connect(database)) as target:
            source.backup(target)

    with closing(sqlite3.connect(database)) as db, db:
        with ZipFile(archive) as original:
            catalogue = json.loads(original.read("translations_compiled.json"))
        source_text = {key[4:]: entry["en"] for key, entry in catalogue.items() if key.startswith("ink|")}
        checked = attach_reviewed_entries(db, source_text)
        report = json.loads(metadata["核对结果"])
        rows, tokens = db.execute("SELECT COUNT(*), SUM(occurrences) FROM frequency").fetchone()
        report.update({"本体候选词形": rows, "本体候选出现次数": tokens})
        report["词典校对"]["已完成首轮语境校订"] = checked
        db.execute("UPDATE metadata SET value=? WHERE key='核对结果'", (json.dumps(report, ensure_ascii=False),))
    return report


def scan(archive, asset, textmap, database, verify_ui_assets=False):
    with ZipFile(archive) as source:
        catalogue = json.loads(source.read("translations_compiled.json"))
    source_text = {key[4:]: entry["en"] for key, entry in catalogue.items() if key.startswith("ink|")}
    text = {}
    tags = {}
    gated = set()
    for kind, path, value in walk(load_ink(asset)["root"]):
        if kind == "text":
            text[".".join(path)] = (path, value)
        elif kind == "tag":
            tags[".".join(path)] = value
        elif path and path[0] not in DLC_ROOTS:
            # These compiled containers mix shared and add-on logic. Keep their records for review.
            gated.add(path)
    if text.keys() != source_text.keys():
        raise ValueError(f"Ink paths differ: local only {len(text.keys() - source_text.keys())}, "
                         f"English only {len(source_text.keys() - text.keys())}")

    ui_keys = {line.split("\t", 1)[0] for line in textmap.read_text(encoding="utf-8-sig").splitlines()
               if "\t" in line}
    ui = Counter()
    ui_records = []
    for key, entry in catalogue.items():
        kind, _, location = key.partition("|")
        if kind in {"inktag", "ui", "dll"}:
            matches_map = entry["en"] in ui_keys
            same_node = kind == "inktag" and location in tags
            ui[kind] += 1
            if matches_map:
                ui[f"{kind}_exact_chinese_map"] += 1
            if same_node:
                ui["inktag_path_matched"] += 1
            localized_tag = same_node and bool(CJK.search(tags[location]))
            if localized_tag:
                ui["inktag_contains_chinese"] += 1
            ui_records.append((key, kind, matches_map, same_node, localized_tag))
    ui["chinese_map_unique"] = len(ui_keys)

    counts = Counter()
    with closing(sqlite3.connect(database)) as db, db:
        db.executescript("""
            CREATE TABLE source (
                path TEXT PRIMARY KEY, scope TEXT, kind TEXT, speaker TEXT, audio TEXT
            );
            CREATE TABLE occurrence (
                word TEXT, path TEXT REFERENCES source(path), count INTEGER CHECK (count > 0),
                PRIMARY KEY (word, path)
            );
            CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT);
            CREATE TABLE ui_review (
                path TEXT PRIMARY KEY, kind TEXT, same_english_key INTEGER, same_ink_node INTEGER,
                ink_contains_chinese INTEGER
            );
            CREATE TABLE ui_asset_review (
                path TEXT PRIMARY KEY REFERENCES ui_review(path),
                status TEXT, english_found_in_object INTEGER, field_status TEXT, field_evidence TEXT
            );
            CREATE TABLE catalogue_lead (word TEXT PRIMARY KEY, ipa TEXT, meanings_json TEXT);
            CREATE TABLE dictionary_lead (word TEXT PRIMARY KEY, ipa TEXT, meaning TEXT, shard TEXT);
            CREATE TABLE example_lead (
                word TEXT, english_id INTEGER, chinese_id INTEGER, game TEXT,
                PRIMARY KEY (word, english_id, chinese_id, game)
            );
        """)
        for key, (path, record) in sorted(text.items()):
            english = source_text[key]
            status = scope(path, english, gated)
            if not english.strip():
                if record["body"].strip():
                    raise ValueError(f"Missing English at {key}")
                counts["空输出槽"] += 1
                continue
            counts[status] += 1
            db.execute("INSERT INTO source VALUES (?, ?, ?, ?, ?)",
                       (key, status, record["kind"], record["speaker"], record["audio"]))
            if status in {"本体候选", "共享分支待核", "房屋调试菜单待核", "语言待核"}:
                db.executemany("INSERT INTO occurrence VALUES (?, ?, ?)",
                               ((word, key, n) for word, n in source_word_counts(key, english).items()))
        db.executescript("""
            CREATE VIEW frequency AS
            SELECT word, SUM(count) AS occurrences, COUNT(*) AS sources
            FROM occurrence JOIN source USING (path)
            WHERE scope = '本体候选'
            GROUP BY word;
        """)
        choices = db.execute("SELECT COUNT(*) FROM source WHERE scope = ? AND kind = ?",
                             ("本体候选", "选项")).fetchone()[0]
        care_lines = db.execute("SELECT COUNT(*) FROM source WHERE scope = ? AND audio GLOB ?",
                                ("本体候选", "sc_gaia_*")).fetchone()[0]
        db.executemany("INSERT INTO ui_review VALUES (?, ?, ?, ?, ?)", ui_records)
        if verify_ui_assets:
            asset_results = list(inspect_ui_assets(catalogue, asset.parent, ui_keys))
            db.executemany("INSERT INTO ui_asset_review VALUES (?, ?, ?, ?, ?)", asset_results)
            ui.update(status for _, status, _, _, _ in asset_results)
            ui["对象内找到同一英文"] = sum(found for _, _, found, _, _ in asset_results)
            ui.update(f"字段核对 · {field_status}" for _, _, _, field_status, _ in asset_results)
            ui["按同名成就类型树核实"] = sum(method == "同名成就对象类型树" for *_, method in asset_results)
        checked = attach_reviewed_entries(db, source_text)
        rows, tokens = db.execute("SELECT COUNT(*), SUM(occurrences) FROM frequency").fetchone()
        leads = catalogue_leads(db)
        leads.update(dictionary_and_example_leads(db))
        create_pending_review(db)
        leads["已完成首轮语境校订"] = checked
        report = {"匹配路径": len(text), "范围": dict(counts), "本体候选词形": rows,
                  "本体候选出现次数": tokens, "本体候选选项": choices,
                  "Self Care 对话": care_lines, "界面核对": dict(ui), "词典校对": leads}
        db.executemany("INSERT INTO metadata VALUES (?, ?)", [
            ("英文来源", "https://bazarowespolszczenia.pl/gra/date_everything"),
            ("中文来源", "Date Everything! 简体中文汉化包 v1.0，慕容樱媛"),
            ("版本", "含 Self Care，新旧资源构建号待证"),
            ("英文压缩包 SHA-256", file_hash(archive)),
            ("中文资源 SHA-256", file_hash(asset)),
            ("核对结果", json.dumps(report, ensure_ascii=False)),
        ])
    return report


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("archive", type=Path)
    parser.add_argument("chinese_patch", type=Path)
    parser.add_argument("database", type=Path)
    parser.add_argument("--verify-ui-assets", action="store_true", help="Check Unity UI objects using UnityPy.")
    parser.add_argument("--reuse-scan", type=Path, help="Reuse a previous scan if the sources and rules match.")
    parser.add_argument("--publish-reviewed", type=Path, help="Write the checked subset for the site builder.")
    parser.add_argument("--export-local-sources", action="store_true", help="Build source cards in the Git-ignored local-source directory.")
    args = parser.parse_args()
    if args.database.exists():
        parser.error("Choose a new output database path.")
    with TemporaryDirectory(dir=args.database.parent) as staging:
        staged = Path(staging) / args.database.name
        asset = args.chinese_patch / "Date Everything_Data/resources.assets"
        textmap = args.chinese_patch / "BepInEx/zh_textmap.txt"
        fingerprint = scan_fingerprint(args.archive, asset, textmap, args.verify_ui_assets)
        report = (update_from_scan(args.reuse_scan.resolve(), args.archive, staged, fingerprint)
                  if args.reuse_scan else None)
        if report is None:
            report = scan(args.archive, asset, textmap, staged, verify_ui_assets=args.verify_ui_assets)
            with closing(sqlite3.connect(staged)) as db, db:
                db.execute("INSERT INTO metadata VALUES (?, ?)", ("扫描指纹", fingerprint))
        if args.publish_reviewed or args.export_local_sources:
            with closing(sqlite3.connect(staged)) as db:
                if args.export_local_sources:
                    export_local_sources(db, args.archive, asset)
                if args.publish_reviewed:
                    publish_reviewed(db, args.publish_reviewed)
        staged.rename(args.database)
    print(json.dumps(report, ensure_ascii=False, indent=2))
