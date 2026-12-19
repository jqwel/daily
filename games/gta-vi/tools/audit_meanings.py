"""Screen each published definition against its example and every indexed bilingual game record."""
import argparse
import csv
import json
import re
from collections import Counter
from pathlib import Path

from opencc import OpenCC

from build_lexicon import blocks, frequency_review, record_matches, rejected_spellings, trie_for
from report_target import report_file
from publish_shards import shard_files
from source_packs import SOURCE_CHUNKS
from verify_lexicon import clean, linked_translation, load, read_record, spelling_pattern


ROOT = Path(__file__).resolve().parents[1]
HAN = re.compile(r"[\u3400-\u9fff]+")
NAME = re.compile(r"\[电影\]|电影名|乐队名|歌(?:曲)?名|电视剧名|品牌名|公司名|篮球队名|游戏名")
GRAMMAR = re.compile(r"复数|第三人称|过去式|分词|的变形|粗俗|俚语|非正式|口语")


def anchors(gloss):
    # These are literal evidence hints. An idiomatic translation can share no characters.
    return {part for part in HAN.findall(gloss) if 2 <= len(part) <= 12 and not GRAMMAR.search(part)}


def review_status(word):
    # Keep these in the frequency report so an independently attested English sense can be revisited.
    if word in rejected_spellings():
        return rejected_spellings()[word]["reason"]
    if word in {"mami", "oye", "papi", "mamacita", "asere", "amigo", "papo", "mira", "puta", "bueno",
                "adios", "pero", "chica", "amor", "mano", "mamita", "vamos", "mija", "comepinga",
                "comprende", "pinga", "abuela", "gonorrea", "dios", "cerote", "pendejo", "compadre",
                "cafecito", "cojones", "hola", "mio", "que", "carepija", "idiota", "por", "gracias",
                "orale", "perfecto", "abuelita", "jueputa", "pastelitos"}:
        return "已见西语称呼、插词或短句，未单列"
    if word in {"la", "los", "de", "mi", "en", "el", "polilla", "negra", "doigt", "d'or", "ahol",
                "fierro", "santo", "feng", "le", "pollo", "venturas", "capra", "hailes", "las", "del"}:
        return "已见外语搭配或专名成分，须另证独立英语用法"
    if word in {"latina", "diablo", "bodega", "telenovela", "barrio", "yeyo", "gringo", "pronto", "fin", "yayo"}:
        return "英西用法或专名需辨义"
    if word == "cazzo":
        return "已见意大利语插词，未单列"
    if word in {"wizzyj", "monali"}:
        return "含标点的艺名片段，已收录完整艺名"
    if word in {"porta", "carcer", "sharktooth", "wheelz", "dollaz", "ooga", "booga"}:
        return "已收录完整搭配或名称，独立用法待核"
    if word in {"e", "z"}:
        return "已见逐字母拼读或昵称碎片，需核实独立义项"
    return "待核"


def sample(row, data, extra, translations, en, zh):
    word, example_index = row[0], row[7]
    if word in data["notes"]:
        return (*data["notes"][word][3:5], "场景例句")
    if word not in extra:
        record = data["examples"][example_index]
        linked = linked_translation(record)
        if linked and str(record[0]) not in translations:
            return record[1], linked[1], "句库英中配对"
        return record[1], translations[str(record[0])], "本站译例"
    ref = extra[word]
    if len(ref) == 2:
        return *ref, "原创例句"
    if len(ref) > 6:
        return *ref[6], "游戏标签的原创例句"
    rid, eo, es, zo, zs = ref[:5]
    a, b = read_record(en, eo, es), read_record(zh, zo, zs)
    assert a[0] == b[0] == rid
    return clean(a[6]), clean(b[6]), "游戏英中配对"


def audit(inputs, output, missing_output=None):
    folder = ROOT / "lexicon"
    data = load(folder / "data.js")
    slang = load(folder / "slang.js")
    translations = load(folder / "example-translations.js")
    extra = load(folder / "extra-examples.js")
    reviewed = json.loads((ROOT / "tools/meaning-notes.json").read_text("utf8"))
    selected = json.loads((ROOT / "tools/example-sources.json").read_text("utf8"))
    reviewed.update({w: item["meaning"] for w, item in frequency_review().items()})
    selected.update({w: item["example"] for w, item in frequency_review().items()})
    rows = {r[0]: r for r in data["rows"]}
    # An abbreviation-only gloss for a spelling used exclusively in lower/title case
    # is a review lead. Keep evidence IDs for a human decision.
    abbreviation_only = {w for w, row in rows.items() if w not in reviewed and w.isalpha()
                         and row[1].startswith("abbr.") and " / " not in row[1]}
    capitals = set()
    lexemes = trie_for(rows)
    simplified = OpenCC("t2s")
    senses = {w: anchors(simplified.convert("；".join([r[1], *(s[1] for s in slang.get(w, []))])))
              for w, r in rows.items()}
    seen, hits, examples = Counter(), Counter(), {}
    unsupported_id = {}
    missing, missing_records, first_context = Counter(), Counter(), {}
    with (inputs / "en.tsv").open("rb") as en, (inputs / "zh-game.tsv").open("rb") as zh:
        for word, row in rows.items():
            examples[word] = sample(row, data, extra, translations, en, zh)
        for shard in shard_files(folder / "source-index" / SOURCE_CHUNKS).values():
            for offset, (rid, size, _, zo, zs, *note) in load(shard).items():
                a, b = read_record(en, int(offset), size), read_record(zh, zo, zs)
                assert a[0] == b[0] == rid
                target = clean(b[6]) + " ".join(note)
                groups = blocks(a[6])
                if missing_output:
                    candidates = Counter(token for group in groups for token in group if token not in rows)
                    missing.update(candidates)
                    missing_records.update(candidates.keys())
                    for token in candidates:
                        if token not in first_context:
                            first_context[token] = (rid, clean(a[6]), clean(b[6]))
                for w in record_matches(groups, lexemes, rid, a[6]):
                    seen[w] += 1
                    if w in abbreviation_only and w not in capitals and w.upper() in a[6]:
                        if any(m.group().isupper() for m in spelling_pattern(w).finditer(a[6])):
                            capitals.add(w)
                    if any(h in target for h in senses[w]):
                        hits[w] += 1
                    else:
                        unsupported_id.setdefault(w, rid)
    if missing_output:
        with missing_output.open("x", encoding="utf-8", newline="") as stream:
            report = csv.writer(stream, delimiter="\t")
            report.writerow(["未收录的拼写", "记录数", "示例记录", "英文", "游戏简中", "出现次数", "本轮状态"])
            for word, count in sorted(missing.items(), key=lambda pair: (-pair[1], pair[0])):
                report.writerow([word, missing_records[word], *first_context[word], count, review_status(word)])
    counts = Counter()
    with output.open("x", encoding="utf-8-sig", newline="") as out:
        log = csv.writer(out, delimiter="\t", lineterminator="\n")
        log.writerow(["词形", "当前释义", "语域义项", "例句类型", "英文例句", "例句中文", "例句含释义字面线索",
                      "游戏出处数", "含释义字面线索的出处数", "无共同字面线索的出处 ID 示例", "复核线索",
                      "有逐词校订", "例句出处 ID", "已用游戏整条替换机器译例", "按对白义项选例"])
        for w, row in rows.items():
            assert seen[w] == sum(row[2]), w
            eng, chn, origin = examples[w]
            target = simplified.convert(chn)
            hit = any(h in target for h in senses[w])
            flags = []
            if NAME.search(row[1]):
                flags.append("专名核对")
            if w in abbreviation_only and w not in capitals and not hits[w]:
                flags.append("释义仅列缩写，原文未见全大写词形")
            if not hit and not hits[w]:
                flags.append("例句与出处均未匹配到释义字面片段")
            if origin == "本站译例" and not hit:
                flags.append("本站译例未匹配到释义字面片段")
            counts.update(flags)
            sample_id = ""
            if origin == "游戏英中配对":
                sample_id = extra[w][0]
            elif row[7] >= 0:
                sample_id = data["examples"][row[7]][0]
            replaced_machine = origin == "游戏英中配对" and row[7] >= 0 and not linked_translation(data["examples"][row[7]])
            log.writerow([w, row[1], " / ".join(s[0] + "：" + s[1] for s in slang.get(w, [])),
                          origin, eng, chn, int(hit), seen[w], hits[w], unsupported_id.get(w, ""), " / ".join(flags),
                          int(w in reviewed), sample_id, int(replaced_machine), int(w in selected)])
    print(len(rows), "definitions and examples;", sum(seen.values()), "game contexts;", dict(counts))


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__, allow_abbrev=False)
    parser.add_argument("inputs", type=Path)
    parser.add_argument("--output", required=True, type=report_file, help="local TSV review report")
    parser.add_argument("--unlisted", type=report_file, help="optional local TSV of unmatched spellings for bilingual review")
    args = parser.parse_args()
    if args.output == args.unlisted:
        parser.error("两份报告不能同名")
    audit(args.inputs, args.output, args.unlisted)
