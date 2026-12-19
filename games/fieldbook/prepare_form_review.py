"""Add reference readings, dictionary leads and bilingual contexts to every game spelling in the inventory."""
import argparse
import csv
import json
import re
import sqlite3
from collections import defaultdict
from pathlib import Path

from cover_forms import FOREIGN_INSERT, FOREIGN_RECORD, PROJECTS, atomic_text, clean, closing_quote, contains, digest, load_dictionary, load_senses, reference_reading, transcriber
from build import SOURCES, excerpt
from spelling_keys import spelling_key
from chinese_text import simplified
from build_example_dictionary import grammatical_form, read_script, wiktionary_senses
from publish_shards import library_rows
from translate_sources import cache_translations


def review_excerpt(original, word):
    """Use an intact sentence around the spelling where possible; the table retains its full source record."""
    english = clean(original)
    quoted = closing_quote(english, word)
    if quoted and not contains(english, word):
        return quoted
    if len(english) <= 320:
        return english
    parts = re.split(r"(?<=[.!?])\s+",english)
    found = [s for s in parts if contains(s, word)]
    if found:
        english = min(found,key=lambda s: (len(s.split())<3, len(s)))
    if len(english) <= 320:
        return english
    return excerpt(english,word)


def literal_only(status):
    """These records preserve a source spelling but cannot support an English pronunciation or sense."""
    return (status in {FOREIGN_RECORD, FOREIGN_INSERT, "纯编号或标记", "异体英文字形的一部分", "闭引号被误作词尾撇号"}
            or status.startswith("仅见于") and status.endswith("内部"))


def dialogue_branches(path):
    """Resolve adjacent lines using the game's actual choice graph, including alternative replies."""
    digest(path, SOURCES["disco-elysium"][1])
    with sqlite3.connect(path.resolve().as_uri() + "?mode=ro", uri=True) as db:
        lines = {n: [f"{conv}/{i}",actor,en,simplified(zh)] for n,conv,i,actor,en,zh in db.execute("""
            SELECT d.id,d.conversation_id,d.incid,a.name,d.dialoguetext,t.string FROM dialogues d
            JOIN actors a ON a.id=d.actor_id
            JOIN dialogue_translations t ON t.dialogue_id=d.id AND t.language='ZH-sg'
            WHERE d.dialoguetext <> '' AND t.string <> ''""")}
        before, after = defaultdict(dict), defaultdict(dict)
        for a,b in db.execute("SELECT origin_id,destination_id FROM dialogue_links ORDER BY priority,id"):
            if a in lines and b in lines:
                before[lines[b][0]][a] = lines[a]
                after[lines[a][0]][b] = lines[b]
    return before,after


def review(args):
    csv.field_size_limit(32*1024*1024)
    files = {g:args.inventory / (g+"-all-forms.tsv") for g in PROJECTS}
    translations = json.loads(Path(__file__).with_name("excerpt-translations.json").read_text(encoding="utf8"))
    wanted, missing = set(), set()
    for file in files.values():
        with file.open(encoding="utf-8-sig",newline="") as stream:
            for row in csv.DictReader(stream,delimiter="\t"):
                wanted.add(row["词形"])
                if not row["中文"] and row["结果"] not in {FOREIGN_RECORD, FOREIGN_INSERT}:
                    sentence = review_excerpt(row["英文"],row["词形"])
                    if sentence and sentence not in translations and row["英文"] not in translations:
                        missing.add(sentence)
    terms = load_senses(args.dictionaries / "ecdict.csv",wanted)
    published = {spelling_key(head): " / ".join(dict.fromkeys(meaning for _,meaning in senses))
                 for head,_,senses,*_ in library_rows("games")}
    wiki = wiktionary_senses(args.dictionaries / "zhwiki-en.jsonl", wanted - terms.keys() - published.keys())
    leads = terms | published | {word: item[1] for word, item in wiki.items()}
    branches = dialogue_branches(args.disco_dialogue) if args.disco_dialogue else ()
    ipa, speak = load_dictionary(args.dictionaries / "en_US.txt"), transcriber()
    if args.model:
        cache_translations(args.model,args.cache,missing)
    with sqlite3.connect(args.cache.resolve().as_uri()+"?mode=ro",uri=True) as db:
        reference = dict(db.execute("SELECT english, translation FROM excerpts"))
    with atomic_text(args.output, "utf-8-sig") as output:
        writer = csv.writer(output,delimiter="\t",lineterminator="\n")
        writer.writerow(["游戏","词形","出现次数","记录数","结果","参考音标","参考义（待结合原句核对）","释义依据","示例原文键","英文上下文","中文上下文","出处","前置对白","后续分支","中文校注"])
        total = unknown = 0
        for game,file in files.items():
            folder = Path(__file__).resolve().parents[1] / game
            if game == "gta-vi":
                annotations = {k: "本站校注　" + v for k,v in
                               json.loads((folder / "tools/source-translations.json").read_bytes()).items()}
                game_rows = read_script(folder / "lexicon/data.js")["rows"]
                readings = read_script(folder / "lexicon/pronunciations.js")
                local = {spelling_key(r[0]): (readings[r[0]],r[1]) for r in game_rows}
            else:
                note_file = folder / "translation-notes.js"
                annotations = {k: "　".join(note) for k,note in read_script(note_file).items()} if note_file.exists() else {}
                local = {spelling_key(r[0]): (r[1],r[2]) for r in read_script(folder / "data.js")}
            with file.open(encoding="utf-8-sig",newline="") as stream:
                for row in csv.DictReader(stream,delimiter="\t"):
                    w = row["词形"]
                    en,zh = row["英文"],row["中文"]
                    label = row["译文来源"]
                    if en in translations and (not zh or label in {"本站译文","本站机译，待核"}):
                        zh, label = translations[en], "本站译文"
                    elif not zh and row["结果"] in {FOREIGN_RECORD, FOREIGN_INSERT}:
                        label = "非英语原文"
                    elif not zh:
                        en = review_excerpt(en,w) or en
                        zh = translations.get(en) or reference.get(en,"")
                        label = "本站译文" if en in translations else "本站机译，待核" if zh else "待译"
                    status = row["结果"]
                    if literal_only(status):
                        reading, gloss, origin = "", "", status
                    else:
                        known = local.get(w)
                        lemma = status.removeprefix("游戏异体英文，对应 ") if status.startswith("游戏异体英文，对应 ") else w
                        reading = known[0] if known else reference_reading(lemma, ipa, speak)
                        gloss = known[1] if known else leads.get(lemma) or grammatical_form(lemma, leads, wanted)
                        origin = ("本作已收义" if known or status == "已按原文校订" else "跨游戏共享词义" if w in published else
                                  "ECDICT" if w in terms else "中文维基词典的英语词目" if w in wiki else
                                  "依据已知词形推导" if gloss else "待核独立义")
                    rid = row["示例原文键"]
                    neighbours = [json.dumps(list(edges.get(rid,{}).values()),ensure_ascii=False,separators=(",",":"))
                                  for edges in branches] if branches and game=="disco-elysium" else ["",""]
                    writer.writerow([game,w,row["出现次数"],row["记录数"],row["结果"],reading,
                                     gloss,origin,rid,en,zh,label,*neighbours,annotations.get(rid,"")])
                    total += 1
                    unknown += not bool(zh)
    print(total,"game/form pairs;",unknown,"with no Chinese context yet",flush=True)


if __name__ == "__main__":
    from report_target import report_file

    parser = argparse.ArgumentParser(allow_abbrev=False, description=__doc__)
    for name in ("inventory","dictionaries","cache"):
        parser.add_argument(name,type=Path)
    parser.add_argument("--model",type=Path,help="Pinned model to translate unpaired source excerpts")
    parser.add_argument("--disco-dialogue",type=Path,help="Pinned FAYDE database for bilingual preceding lines and choices")
    parser.add_argument("--output", required=True, type=report_file)
    review(parser.parse_args())
