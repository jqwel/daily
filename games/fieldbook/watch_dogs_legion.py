"""Build a local evidence index for the pinned Watch Dogs: Legion launch strings."""

import argparse
from collections import Counter, defaultdict
from contextlib import closing
import hashlib
import html
import json
from pathlib import Path
import re
import sqlite3
import sys
import unicodedata
from urllib.parse import quote
from uuid import uuid4

from spelling_keys import spelling_key

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "gta-vi" / "tools"))
from word_boundaries import bounded, exact_spelling


SOURCE = "zenhax-2020-source-id-text.txt"
SHA256 = "1204a35f9869074a013e792dfe92337c1b1f5477fd1c6f657ea6da45e940f399"
RECORDS = 270302
TOKENIZER_VERSION = "2"
REVIEWED_PATH = Path(__file__).resolve().parents[1] / "watch-dogs-legion" / "reviewed-corpus.json"
CONTROL = re.compile(r"\[(?:(?!REDACTED\])[A-Z][A-Z_0-9.]*|[A-Za-z][\w]*\.(?:FIRST_NAME|LAST_NAME|ROLE|TITLE)|PlayerName)\]"
                     r"|(?:https?://|www\.)[^\s\[\]]+")
FORM = re.compile(
    r"(?<!\w)(?:[@#][\w]+(?:[.-][\w]+)*|(?:[a-z]\.){2,}[a-z]?\.?|[a-z]{1,4}(?:&[a-z]{1,4})+)(?!\w)"
    r"|" + bounded(r"'?[^\W_]+(?:['-][^\W_]+)*'?", r"\w"),
    re.I,
)
ELIDED = {"'em", "'im", "'er", "'cause", "'cos", "'til", "'tis", "'twas",
          "'round", "'bout", "'scuse", "'fore", "'cept", "'course", "'n", "'sup"}
WIKI = "https://watchdogs.fandom.com/wiki/"
PROFILE_SECTION = re.compile(r'<span class="mw-headline" id="([^"]+)"')
PROFILE_ROW = re.compile(r"<tr\b[^>]*>.*?</tr>", re.S)
PROFILE_CELL = re.compile(r"<td\b[^>]*>(.*?)</td>", re.S)
TRANSCRIPT_LINE = re.compile(r"<p\b[^>]*>\s*<b>(.*?)</b>\s*:\s*(.*?)</p>", re.S)
HTML_TAG = re.compile(r"<[^>]*>")
DISPLAY_LINE_BREAK = re.compile(r"\[(?:LF|CR)\]")
DISPLAY_STYLE = re.compile(r"\[CSS_[A-Z0-9_]+\]")


def forms(text):
    plain = spelling_key(CONTROL.sub(" ", html.unescape(text)))
    for match in FORM.finditer(plain):
        word = match[0]
        if word.startswith("'") and word.endswith("'"):
            word = word.strip("'")
        elif word.startswith("'") and word not in ELIDED:
            word = word[1:]
        elif word.endswith("'") and not word.endswith(("in'", "s'", "ol'", "o'")):
            word = word[:-1]
        if any(ch.isascii() and ch.isalpha() or "LATIN" in unicodedata.name(ch, "") for ch in word):
            yield word


def scan(directory):
    raw = (directory / SOURCE).read_bytes()
    if hashlib.sha256(raw).hexdigest() != SHA256:
        raise ValueError("Unexpected launch localization snapshot")
    target = directory / "scan.sqlite3"
    temporary = target.with_name(f"scan-{uuid4().hex}.sqlite3")
    try:
        with closing(sqlite3.connect(temporary)) as db, db:
            db.executescript("""
                CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE record (
                    id INTEGER PRIMARY KEY, source_line INTEGER NOT NULL, english TEXT NOT NULL
                );
                CREATE TABLE occurrence (
                    word TEXT NOT NULL, record_id INTEGER NOT NULL REFERENCES record(id),
                    count INTEGER NOT NULL, PRIMARY KEY (word, record_id)
                ) WITHOUT ROWID;
                CREATE TABLE frequency (
                    word TEXT PRIMARY KEY, count INTEGER NOT NULL, records INTEGER NOT NULL
                ) WITHOUT ROWID;
            """)
            db.executemany("INSERT INTO metadata VALUES (?, ?)",
                           (("sha256", SHA256), ("tokenizerVersion", TOKENIZER_VERSION)))
            for line, row in enumerate(raw.decode("utf-16").split("\n"), 1):
                if line == RECORDS + 1 and not row:
                    continue
                record_id, separator, english = row.removesuffix("\r").partition("=")
                if not record_id.isascii() or not record_id.isdecimal() or not separator or not english:
                    raise ValueError(f"Malformed LOC export at line {line}")
                record_id = int(record_id)
                db.execute("INSERT INTO record VALUES (?, ?, ?)", (record_id, line, english))
                db.executemany("INSERT INTO occurrence VALUES (?, ?, ?)",
                               ((word, record_id, count) for word, count in Counter(forms(english)).items()))
            record_count = db.execute("SELECT COUNT(*) FROM record").fetchone()[0]
            if record_count != RECORDS:
                raise ValueError(f"Expected {RECORDS} records, got {record_count}")
            db.execute("INSERT INTO frequency SELECT word, SUM(count), COUNT(*) FROM occurrence GROUP BY word")
            db.execute("CREATE INDEX occurrence_record ON occurrence(record_id)")
            summary = db.execute("SELECT COUNT(*), SUM(count), SUM(count = 1) FROM frequency").fetchone()
        temporary.replace(target)
    finally:
        temporary.unlink(missing_ok=True)
    print(json.dumps(dict(zip(("records", "forms", "occurrences", "once"), (record_count, *summary)))))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("directory", type=Path)
    parser.add_argument("--batch", type=int, metavar="PAGE", help="write a 1,000-form review batch, starting at 1")
    parser.add_argument("--review-input", action="store_true", help="write input for the shared word review")
    parser.add_argument("--profiles", action="store_true", help="match public profile metadata by ID and text")
    parser.add_argument("--prologue", action="store_true", help="match the pinned prologue transcript by visible text")
    parser.add_argument("--missions", action="store_true", help="match public launch mission titles and objectives")
    parser.add_argument("--collectibles", action="store_true", help="match the local text collectible catalogue")
    parser.add_argument("--text-leads", action="store_true",
                        help="locate possible mission templates and collectible bodies in the local table")
    parser.add_argument("--record-triage", type=Path, metavar="DB",
                        help="index text shapes, equal-text families and evidence counts for all records and forms")
    parser.add_argument("--occurrence-gaps", type=Path, metavar="REPORT",
                        help="compare published word sources with all locally located texts and profile templates")
    parser.add_argument("--mission-coverage", type=Path, metavar="REPORT",
                        help="report the stage-specific evidence and publication coverage of every launch mission")
    parser.add_argument("--mission-descriptions", type=Path, metavar="REPORT",
                        help="queue adjacent mission descriptions for manual source verification")
    parser.add_argument("--collectible-coverage", type=Path, metavar="REPORT",
                        help="report confirmed and pending collectible titles and body records")
    parser.add_argument("--context-queue", type=Path, metavar="DIR",
                        help="assemble local text evidence and write review batches to a new directory")
    parser.add_argument("--prepare-batch", type=Path, metavar="DIR",
                        help="validate terms.tsv against a context queue and write reviewed and import inputs")
    parser.add_argument("--extend-existing", action="store_true",
                        help="allow a prepared batch to add sources to existing entries without changing their text")
    parser.add_argument("--apply-batch", type=Path, metavar="DIR",
                        help="merge a reviewed draft under the publish lock")
    args = parser.parse_args()
    if args.extend_existing and args.prepare_batch is None:
        parser.error("--extend-existing requires --prepare-batch")
    if args.batch is None and not (args.review_input or args.profiles or args.prologue or args.missions
                                   or args.collectibles or args.text_leads or args.record_triage or args.context_queue
                                   or args.occurrence_gaps or args.mission_coverage or args.mission_descriptions
                                   or args.collectible_coverage or args.prepare_batch or args.apply_batch):
        scan(args.directory)
        return
    if args.batch is not None and args.batch < 1:
        parser.error("--batch must be positive")
    database = args.directory / "scan.sqlite3"
    with closing(sqlite3.connect(database.resolve().as_uri() + "?mode=ro", uri=True)) as db:
        if db.execute("SELECT value FROM metadata WHERE key = 'sha256'").fetchone() != (SHA256,):
            raise ValueError("Scan and review data use different LOC snapshots")
        if db.execute("SELECT value FROM metadata WHERE key = 'tokenizerVersion'").fetchone() != (TOKENIZER_VERSION,):
            raise ValueError("Rebuild scan.sqlite3 with the current tokenizer before reviewing")
        if args.profiles:
            profile_evidence(args.directory, db)
        if args.prologue:
            prologue_evidence(args.directory, db)
        if args.missions:
            mission_evidence(args.directory, db)
        if args.collectibles:
            collectible_evidence(args.directory, db)
        if args.text_leads:
            text_leads(args.directory, db)
        entries, records, reviewed_hash = reviewed()
        validate_reviewed(db, entries, records)
        if args.apply_batch:
            entries, records, reviewed_hash = apply_context_batch(args.apply_batch, db, entries, records, reviewed_hash)
        if args.record_triage:
            record_triage(args.directory, args.record_triage, db, entries, records, reviewed_hash)
        if args.occurrence_gaps:
            occurrence_gaps(args.directory, args.occurrence_gaps, db, entries, records, reviewed_hash)
        if args.mission_coverage:
            mission_coverage(args.directory, args.mission_coverage, db, records, reviewed_hash)
        if args.mission_descriptions:
            mission_descriptions(args.directory, args.mission_descriptions, db, records, reviewed_hash)
        if args.collectible_coverage:
            collectible_coverage(args.directory, args.collectible_coverage, db, records, reviewed_hash)
        if args.context_queue:
            context_queue(args.directory, args.context_queue, db, entries, records, reviewed_hash)
        if args.prepare_batch:
            prepare_context_batch(args.directory, args.prepare_batch, db, entries, records, reviewed_hash,
                                  args.extend_existing)
        if args.review_input:
            rows = [[word, sum(count for _, count in sources), ipa, sense,
                     [[record_id, *records[record_id][:2]] for record_id, _ in sources]]
                    for word, ipa, sense, _, _, sources in entries]
            write_json(args.directory / "reviewed-input.json", rows)
        if args.batch is not None:
            db.execute("CREATE TEMP TABLE reviewed (word TEXT PRIMARY KEY)")
            db.executemany("INSERT INTO reviewed VALUES (?)", ((spelling_key(entry[0]),) for entry in entries))
            rows = db.execute("""
                SELECT word, count FROM frequency
                WHERE word NOT IN (SELECT word FROM reviewed)
                ORDER BY count DESC, word LIMIT 1000 OFFSET ?
            """, ((args.batch - 1) * 1000,))
            candidates = [{"word": word, "tableCount": count, "status": "scope-pending",
                           "recordIds": [rid for rid, in db.execute(
                               "SELECT record_id FROM occurrence WHERE word = ? ORDER BY record_id", (word,))]}
                          for word, count in rows]
            write_json(args.directory / f"candidates-{args.batch:03}.json",
                       {"sha256": SHA256, "tokenizerVersion": TOKENIZER_VERSION, "reviewedSha256": reviewed_hash,
                        "page": args.batch, "candidates": candidates})


def write_json(path, value):
    with path.open("x", encoding="utf-8", newline="\n") as stream:
        stream.write(json.dumps(value, ensure_ascii=False) + "\n")


def reviewed():
    raw = REVIEWED_PATH.read_bytes()
    data = json.loads(raw)
    if data["sha256"] != SHA256:
        raise ValueError("Unexpected reviewed LOC snapshot")
    return data["entries"], data["records"], hashlib.sha256(raw).hexdigest()


def validate_reviewed(db, entries, records):
    keys = set()
    cited = set()
    for word, ipa, sense, en, zh, sources in entries:
        key = spelling_key(word)
        matcher = exact_spelling(key)
        if key in keys or not all((ipa, sense, zh, matcher.search(spelling_key(en)), sources)):
            raise ValueError(f"Duplicate or incomplete reviewed entry: {word}")
        keys.add(key)
        references = set()
        for record_id, count in sources:
            text = review_match_text(records[record_id][0])
            if record_id in references or count < 1 or len(matcher.findall(text)) != count:
                raise ValueError(f"Repeated source or incorrect occurrence count: {word}, {record_id}")
            references.add(record_id)
        cited.update(references)
    if cited != set(records):
        raise ValueError("Reviewed corpus has uncited records")
    for record_id, (en, zh, place, category, source) in records.items():
        if not all((zh, place, category, source)):
            raise ValueError(f"Incomplete reviewed context for LOC record {record_id}")
        if db.execute("SELECT english FROM record WHERE id = ?", (int(record_id),)).fetchone() != (en,):
            raise ValueError(f"Reviewed text does not match LOC record {record_id}")


def apply_context_batch(directory, db, entries, records, reviewed_hash):
    batch = json.loads((directory / "reviewed.json").read_bytes())
    if batch.get("tokenizerVersion") != TOKENIZER_VERSION:
        raise ValueError("Prepare the review batch with the current tokenizer")
    if batch["sha256"] != SHA256 or batch["reviewedSha256"] != reviewed_hash:
        raise ValueError("Reviewed corpus changed after the batch was prepared")
    if records.keys() & batch["records"].keys():
        raise ValueError("The draft cannot replace an existing source record")
    merged_by_word = {spelling_key(entry[0]): entry for entry in entries}
    for draft in batch["entries"]:
        key = spelling_key(draft[0])
        existing = merged_by_word.get(key)
        if existing is not None:
            if not batch.get("extendExisting") or existing[:5] != draft[:5]:
                raise ValueError(f"The draft cannot overwrite existing entry text: {draft[0]}")
            draft = [*existing[:5], existing[5] + draft[5]]
        merged_by_word[key] = draft
    merged_entries = list(merged_by_word.values())
    merged_records = records | batch["records"]
    validate_reviewed(db, merged_entries, merged_records)
    fmt = lambda row: json.dumps(row, ensure_ascii=False)
    format_records = ",\n".join(f"    {fmt(key)}: {fmt(row)}" for key, row in merged_records.items())
    format_entries = ",\n".join("    " + fmt(row) for row in merged_entries)
    text = ('{\n  "sha256": ' + fmt(SHA256) + ',\n  "records": {\n' + format_records
            + '\n  },\n  "entries": [\n' + format_entries + '\n  ]\n}\n')
    temporary = REVIEWED_PATH.with_name(REVIEWED_PATH.name + f".{uuid4().hex}.tmp")
    try:
        temporary.write_text(text, encoding="utf8", newline="\n")
        if hashlib.sha256(REVIEWED_PATH.read_bytes()).hexdigest() != reviewed_hash:
            raise ValueError("Reviewed corpus changed before writing the merged batch")
        temporary.replace(REVIEWED_PATH)
    finally:
        temporary.unlink(missing_ok=True)
    print(json.dumps({"entries": len(merged_entries), "records": len(merged_records)}))
    return merged_entries, merged_records, hashlib.sha256(text.encode("utf8")).hexdigest()


def visible(text):
    text = unicodedata.normalize("NFC", html.unescape(text))
    return " ".join(DISPLAY_LINE_BREAK.sub(" ", DISPLAY_STYLE.sub("", text)).split())


MISSION_MARKUP = re.compile(r"\[(?:OBJECTIVE_KEYWORD|LOCKICON)\]")
OBJECTIVE_COUNTER = re.compile(r"\s*\(?\d+/\d+\)?$")


def mission_key(text):
    return review_match_text(text).strip(" .")


def review_match_text(text):
    return spelling_key(visible(MISSION_MARKUP.sub("", text)))


def equivalent_objective(db, matches, objective_places):
    if len(matches) < 2 or len(set(matches.values())) != 1:
        return None
    if any(len(objective_places[record_id]) != 1 for record_id in matches):
        return None
    following = {}
    for record_id in matches:
        row = db.execute("""
            SELECT current.source_line, next.english
            FROM record AS current JOIN record AS next ON next.source_line = current.source_line + 1
            WHERE current.id = ?
        """, (record_id,)).fetchone()
        if row is None or row[1].startswith("[") or len(row[1]) < 80:
            return None
        following[record_id] = row
    if len({text for _, text in following.values()}) != 1:
        return None
    return min(following, key=lambda record_id: following[record_id][0])


MISSING_OBJECTIVE_SLOT = re.compile(r"\[location\]|\[newrecruit\.first_name\] \[newrecruit\.last_name\]")
RECRUIT_LABEL = "[recruit's name]"
GUIDE_OBJECTIVE_CORRECTIONS = {
    ("#Justice4Claire", 6, "REACH Piccadilly Circus and Watch for Hamish's Suprise"):
        "REACH Piccadilly Circus and Watch for Hamish's Surprise",
}
GUIDE_OBJECTIVE_ALTERNATIVES = {
    ("Honey Trap", 5, "SWAP to Female / Male Operative / SEDUCE the Liaison"):
        ("SWAP to a Female Operative", "SWAP to a Male Operative", "SEDUCE the Liaison"),
}
# The following language-table descriptions independently name the place used by the guide.
REVIEWED_OBJECTIVE_LOCATIONS = {
    ("Defanging The Flock", 1, 683743): "Tower Bridge",
    ("#Justice4Claire", 6, 683744): "Piccadilly Circus",
}

REVIEWED_OBJECTIVE_TEMPLATES = {
    ("Digging Up the Past", 1, 671203): (671204, "TOAN bombing rubble"),
    ("Digging Up the Past", 6, 607004): (607005, "investigate Scotland Yard"),
    ("The Face of the Enemy", 2, 615085): (615086, "from the Stockwell War Bunker"),
    ("Hard Reset", 5, 673423): (673424, "infiltrate Broca Tech, locate Bagley's quantum core"),
}
# Match ambiguous prompts to an independently located block in language-table order.
# Witnesses are (stage, record ID, signed offset in source lines).
REVIEWED_OBJECTIVE_NEIGHBORS = {
    ("Restart DedSec", 6, 977681): ((5, 977680, -1),),
    ("Clarion Call", 1, 1069385): ((2, 1069388, 3), (3, 1069389, 4)),
    ("Reporting For Duty", 3, 1079340): ((1, 1079339, -1), (4, 1079341, 1)),
    ("Reporting For Duty", 7, 1087711): ((8, 1087712, 1),),
    ("Reporting For Duty", 11, 1067035): ((10, 1067034, -1), (12, 1067036, 1)),
    ("Clan Kelley's New Export", 2, 605277): ((1, 605273, -1), (4, 605280, 1)),
    ("Bloody Mary Kelley", 2, 723670): ((3, 723672, 2), (4, 723674, 3)),
    ("Into the Void", 2, 652563): ((1, 652543, -4), (3, 652572, 5)),
    ("Inside Albion", 4, 703677): ((3, 703675, -1), (5, 703678, 1)),
    ("Market Closing", 2, 646316): ((3, 646322, 2),),
    ("Market Closing", 2, 646317): ((3, 646322, 1),),
    ("In the Belly of the Beast", 1, 709236): ((6, 709304, 1),),
    ("Crashing the Auction", 5, 710553): ((1, 710534, -3), (7, 710563, 1)),
    ("Honey Trap", 1, 613009): ((2, 613015, 4),),
    ("Honey Trap", 3, 613018): ((2, 613015, -2),),
    ("The Malik Dossier", 2, 613230): ((4, 613234, 2), (8, 613243, 8)),
    ("The Malik Dossier", 5, 613239): ((4, 613234, -3), (8, 613243, 3)),
    ("The Malik Dossier", 7, 613240): ((4, 613234, -4), (8, 613243, 2)),
}
# A narrative in the same language-table block can distinguish identical prompts.
# Each witness is pinned to an exact record, signed offset and identifying phrase.
REVIEWED_OBJECTIVE_SCENES = {
    ("Digging Up the Past", 3, 648072): (648073, 1, "Return to the damaged spiderbot to launch it"),
    ("Digging Up the Past", 5, 619925): (619926, 1, "DedSec has recovered Dalton's hard drive"),
    ("Lost in the Process", 1, 604271): (604270, -1, "has gone missing at the European Processing Centre"),
    ("The Whistleblower", 5, 652307): (652310, 2, "follow the mercenaries' van and find the whistleblower"),
    ("The Whistleblower", 4, 809877): (809878, 1, "Analyse clues in the reconstructed AR scene"),
    ("Honey Trap", 4, 1017863): (1017864, 1, "with the liaison. Talk to them at [LOCATION]"),
    ("Hunting Zero-Day", 3, 613076): (613084, 1, "Observe the meeting and find the smoking gun"),
    ("Smoking Gun", 3, 1067926): (1067927, 1, "Hack into Malik's old safe house to leave him a message"),
    ("Smoking Gun", 5, 1067928): (1067929, 1, "But Malik has gone completely silent"),
    ("Kill Box", 2, 613130): (613142, 1, "Meet with Richard Malik to confirm it’s him"),
    ("Kill Box", 3, 649718): (649725, 2, "caught a glimpse of Malik"),
    ("The Malik Dossier", 9, 659100): (659102, 1, "Complete the reboot from the admin console"),
    ("#Justice4Claire", 2, 524243): (524249, 1, "#Justice4Claire"),
    ("The Face of the Enemy", 3, 668520): (668522, 1, "Infiltrate the bunker and locate Zero-Day"),
    ("The Face of the Enemy", 9, 614784): (614785, 1, "Survive the ambush until DedSec finds a place to meet"),
}
REVIEWED_UNSTYLED_OBJECTIVES = {
    ("Restart DedSec", 4, 1138274): "Select Your First Operative",
}
# Each description follows an independently located objective and explains its specific scene.
REVIEWED_MISSION_DESCRIPTIONS = {
    (604027, 604032): ("The Whistleblower · 7", "rescue the whistleblower"),
    (605233, 605234): ("404 Not Found · 1", "Go to Somerset House and talk to Nowt"),
    (605938, 605940): ("Defanging The Flock · 3", "destroy the THEMIS drones"),
    (607004, 607005): ("Digging Up the Past · 6", "investigate Scotland Yard"),
    (613009, 613011): ("Honey Trap · 1", "another face to face meeting at [LOCATION]"),
    (613015, 613017): ("Honey Trap · 2", "Get to Downing Street and track down the liaison"),
    (613018, 613020): ("Honey Trap · 3", "Hack the assistant and discover the liaison’s location"),
    (613040, 613048): ("Hunting Zero-Day · 1", "Go to Westminster Abbey and meet with him"),
    (613076, 613084): ("Hunting Zero-Day · 3", "Observe the meeting and find the smoking gun"),
    (613130, 613142): ("Kill Box · 2", "Meet with Richard Malik to confirm it’s him"),
    (613172, 613174): ("Kill Box · 4", "Acquire the dead drop"),
    (613230, 613232): ("The Malik Dossier · 2", "Break into SIRS HQ"),
    (613234, 613236): ("The Malik Dossier · 4", "taking the elevator in the SIRS lobby"),
    (613240, 613242): ("The Malik Dossier · 7", "Reboot the three server clusters"),
    (613243, 613245): ("The Malik Dossier · 8", "while Bagley steals the evidence"),
    (614784, 614785): ("The Face of the Enemy · 9", "Survive the ambush until DedSec finds a place to meet"),
    (614800, 614801): ("Hard Reset · 9", "trigger a maintenance request that unlocks a ladder"),
    (615085, 615086): ("The Face of the Enemy · 2", "from the Stockwell War Bunker"),
    (615128, 615130): ("The Face of the Enemy · 8", "Escape the bunker"),
    (618113, 618129): ("The Whistleblower · 2", "an in-person meeting at [LOCATION]"),
    (619891, 619892): ("Digging Up the Past · 2", "what the spiderbot observed"),
    (619909, 619910): ("Digging Up the Past · 4", "Navigate through rubble"),
    (619921, 619922): ("Digging Up the Past · 10", "trace the spiderbot back to a ground station"),
    (619925, 619926): ("Digging Up the Past · 5", "recovered Dalton's hard drive"),
    (623702, 623703): ("Hard Reset · 13", "Use a maintenance drone to reach Bagley's data containers"),
    (630310, 630311): ("Hard Reset · 14", "Disable Bagley's four data containers"),
    (636822, 636823): ("Hard Reset · 15", 'Destroy the final quantum core to "kill" Bagley'),
    (645840, 645841): ("404 Not Found · 3", "Erase the quantum computer at Nexus Tower"),
    (652543, 652544): ("Into the Void · 1", "Find Skye Larsen at Blume"),
    (652563, 652564): ("Into the Void · 2", "Take the elevator down to the Quantum Lab"),
    (652580, 652581): ("Into the Void · 6", "the door to Larsen’s chamber has opened"),
    (652584, 652585): ("Into the Void · 7", "up to DedSec to decide"),
    (659100, 659102): ("The Malik Dossier · 9", "Complete the reboot from the admin console"),
    (666587, 666588): ("404 Not Found · 4", "find Nowt’s highly dangerous contract"),
    (670476, 670477): ("Hard Reset · 2", "Blume Tower broadcasts the corrupted Bagley protocol"),
    (671203, 671204): ("Digging Up the Past · 1", "TOAN bombing rubble"),
    (672974, 672975): ("Into the Void · 1", "Hack the server at Blume"),
    (673423, 673424): ("Hard Reset · 5", "locate Bagley's quantum core and destroy his servers"),
    (710534, 710535): ("Crashing the Auction · 1", "Intercept a Kelley drone"),
    (710563, 710564): ("Crashing the Auction · 7", "from the sale supervisor"),
    (713588, 713589): ("Hunting Zero-Day · 4", "hack her car's comm"),
    (773771, 773772): ("Into the Void · 5", "Take care of the remaining guards"),
    (795741, 795742): ("Coming Home · 3", "the home of this generation's greatest mind"),
    (795759, 795760): ("Coming Home · 5", "as the AI that controls the house"),
    (809888, 809889): ("The Malik Dossier · 3", "Align the satellites on the roof of SIRS HQ"),
    (994900, 994901): ("Hard Reset · 10", "Sabine has sent a fleet of drones"),
    (1017863, 1017864): ("Honey Trap · 4", "Talk to them at [LOCATION]"),
    (1047833, 1047834): ("Initiate Sequence · 1", "Access the 404 hub to get closer to the group"),
    (1047835, 1047836): ("Initiate Sequence · 2", "Go there to receive further instructions"),
    (1047837, 1047838): ("Initiate Sequence · 3", "being used to profile club patrons"),
    (1047839, 1047840): ("Initiate Sequence · 5", "Go to Broca Tech HQ"),
    (1048852, 1048853): ("Hunting Zero-Day · 2", "her case server at MI:6"),
    (1069466, 1069467): ("Initiate Sequence · 4", "Leave the area while Bagley comes up with a diagnosis"),
    (1067920, 1067921): ("Smoking Gun · 2", "Find Malik's old safe house"),
    (1122510, 1122511): ("404 Not Found · 2", "Go to Nexus Tower and await further instruction from Nowt"),
}
COLLECTIBLE_TITLE_CORRECTIONS = {
    "Big Truth Transactions": "BigTruth Transactions",
    "The Marlet's Nest": "The Martlet's Nest",
    "Thorne's Felt": "Thorne's Felts",
    "Online Sale Catalougue": "Online Sale Catalogue",
    "Sicialian Avenue": "Sicilian Avenue",
    "Subject Prfoile DC4": "Subject Profile DC4",
    "UK Fibbrecomm Centre #2": "UK Fibrecomm Centre #2",
    "Parliment Square #2": "Parliament Square #2",
}
# These title records are corroborated by a distinct text-collectible body, not map labels.
REVIEWED_COLLECTIBLE_TITLE_ANCHORS = {
    ("Bricklayers Arms", 796039): (796040, "you know what leaving me waiting is going to mean, right?"),
    ("Email: Insider Info", 999531): (999532, "I have information that you need to know. About Albion. From the inside."),
    ("Fenchurch Place", 791962): (791963, "meet at Fenchurch Courtyard"),
    ("Guy's Hospital", 796066): (796067, "SUBJECT: Re: Guy’s Hospital"),
    ("Message History: Crypto", 789964): (789965, "tell me you looked at the numbers I sent out"),
    ("Online Sale Catalougue", 790228): (790229, "ONLINE SALE CATALOGUE"),
    ("Royal London Hospital", 791958): (791959, "the Royal London Hospital thanks you"),
    ("Sicialian Avenue", 815598): (815599, "the other bystanders who were not as lucky"),
    ("Solar Garden", 810015): (810016, "This Solar Garden Tower"),
    ("Tate Modern", 795755): (795756, "Tate Moderns newest exhibit: Regal Pop"),
    ("The Ascent", 810430): (810431, "expensive meal at the Ascent"),
    ("The Malik Dossier", 753651): (753652, "Malik had foreknowledge"),
    ("Thorne's Felt", 834279): (834280, "Thorne’s Warehouse for a building inspection"),
    ("US Embassy", 810011): (810012, "responsibility of the embassy and the US government"),
}
REVIEWED_COLLECTIBLE_TITLE_OFFSET_ANCHORS = {
    ("Liver ETO 350.000", 790222): (790227, 4, "Liver - 1.412Kg"),
}
# Titles without a surviving adjacent body need confirmed witnesses on both sides.
REVIEWED_COLLECTIBLE_TITLE_BETWEEN = {
    ("Albion Station Kennington", 810436): ((810430, -4), (810440, 1)),
}
# These title/body pairs belong to a block with an independently located collectible title.
# Each witness is (body ID, confirmed title ID, signed offset from the candidate in source lines).
REVIEWED_COLLECTIBLE_TITLE_BLOCKS = {
    ("AYW Imports", 796114): (796115, 796102, -8),
    ("Albion Drone Facility", 791977): (791978, 791982, 3),
    ("Albion Station Wapping", 791970): (791971, 791962, -3),
    ("Boxtown", 810440): (810441, 810430, -5),
    ("City Hall", 795751): (795752, 795755, 2),
    ("County Hall", 810061): (810062, 810063, 2),
    ("E-STROM", 810422): (810423, 810424, 2),
    ("GBB House", 815505): (815506, 815503, -2),
    ("Hardy Church", 815529): (815530, 815517, -4),
    ("Helmsmans Tracks", 791973): (791974, 791982, 5),
    ("Inspire Towers", 791907): (791908, 791946, 2),
    ("Lambeth Palace", 810057): (810058, 810049, -2),
    ("Lambeth Towers", 810039): (810040, 810043, 2),
    ("London Bridge Walk", 796058): (796059, 796062, 2),
    ("London Necropolis", 810454): (810455, 810430, -13),
    ("Old Bailey", 791804): (791805, 791797, -3),
    ("Queen's Walk", 796033): (796034, 796035, 2),
    ("Senate House Library", 815518): (815519, 815517, -1),
    ("Southbank Atrium", 810073): (810074, 810069, -2),
    ("St. Thomas Museum", 796056): (796057, 796062, 4),
    ("Thames Promenade", 810442): (810443, 810430, -7),
    ("The Marlet's Nest", 796112): (796113, 796102, -6),
    ("The Mix", 796124): (796125, 796102, -10),
    ("The Sanford Theatre", 828304): (828305, 828296, -2),
    ("The Three Hawker Boys", 796080): (796081, 796078, -2),
    ("United Souls Church", 815531): (815532, 815517, -6),
    ("Waxbey House", 826030): (826031, 826032, 2),
    ("Windrush Square", 936481): (936482, 936474, -3),
}
# These bodies corroborate their catalogue location in the actual scene, alongside the title ID.
REVIEWED_COLLECTIBLE_BODY_ANCHORS = {
    (791953, 791954): "use the Tower of London as their base of Operations",
    (791804, 791805): "They want grist for the mill",
    (791962, 791963): "meet at Fenchurch Courtyard",
    (792007, 792008): "The Tainting of Finsbury Circus Gardens",
    (796088, 796089): "TIDIS-EMPLOYEES-ALL",
    (796090, 796091): "Director, Bankside Playhouse",
    (796092, 796093): "you have mandated for the Bankside Playhouse this season",
    (795683, 795684): "getting stationed at the Nexus",
    (796066, 796067): "SUBJECT: Re: Guy’s Hospital",
    (796078, 796079): "What happened to pubs",
    (796114, 796115): "Assorted pieces by Hagar",
    (795755, 795756): "Tate Moderns newest exhibit: Regal Pop",
    (810019, 810020): "Parcel Fox Customer Service",
    (810021, 810022): "loss of your {ENTER_PRODUCT_NAME_HERE}",
    (810039, 810040): "I know you are looking for a new flat for me",
    (810069, 810070): "at The London Lens, located at the intersection of Waterloo Road and Stamford Street",
    (810430, 810431): "a rather expensive meal at the Ascent",
    (810422, 810423): "using a utility closet as his home",
    (810454, 810455): "Nikolai’s Bangers n’ Mash",
    (815509, 815510): "After SIRS purges the library’s archives",
    (815529, 815530): "Seekers of Greater Mysteries Society",
    (825866, 825867): "the third week of protests at Trafalgar Square",
    (825882, 825883): "the previous National Gallery director, Sophia Apesteguy",
    (825884, 825885): "hosting its unveiling at the National Gallery",
    (825862, 825863): "sources close to the Royal Family report that she has fallen ill",
    (825864, 825865): "Your Royal Highnesses",
    (825908, 825909): "IT Support Manager London Underground",
    (825942, 825943): "APPLICATION FOR WORK VISA TO COMMONWEALTH OF CANADA",
    (826188, 826189): "you’re planning to repaint Lambeth Bridge",
    (826209, 826210): "Our ongoing exhibit at Somerset House",
    (828304, 828305): "Not since The Jammy Goits gave their famously singular performance",
}


def objective_pattern(english):
    normalized = mission_key(english)
    slots = list(MISSING_OBJECTIVE_SLOT.finditer(normalized))
    if len(slots) != 1:
        return None
    slot, = slots
    prefix, suffix = normalized[:slot.start()], normalized[slot.end():]
    literal = prefix + suffix
    if len(tuple(forms(literal))) < 3:
        return None
    if "[" in literal or "]" in literal:
        return None
    pattern = r"[^\[\]]+?" if slot[0] == "[location]" else re.escape(RECRUIT_LABEL)
    return re.compile(re.escape(prefix) + pattern + re.escape(suffix))


def guide_objectives(mission, stage, label):
    return GUIDE_OBJECTIVE_ALTERNATIVES.get((mission, stage, label), label.split(" / "))


def text_leads(directory, db):
    def evidence(name):
        raw = (directory / name).read_bytes()
        data = json.loads(raw)
        if data["sha256"] != SHA256:
            raise ValueError(f"{name} does not match the LOC snapshot")
        return data, hashlib.sha256(raw).hexdigest()

    missions, mission_hash = evidence("mission-evidence.json")
    collectibles, collectible_hash = evidence("collectible-evidence.json")
    templates = []
    for record_id, english in db.execute("SELECT id, english FROM record "
                                         "WHERE instr(english, '[OBJECTIVE_KEYWORD]') > 0 ORDER BY id"):
        pattern = objective_pattern(english)
        templates.append((record_id, english, mission_key(english), pattern))

    missing = []
    for mission in missions["missions"]:
        for stage in mission["goals"]:
            if stage["records"]:
                continue
            proposals = {}
            for label in guide_objectives(mission["name"], stage["stage"], stage["guideLabel"]):
                match_label = GUIDE_OBJECTIVE_CORRECTIONS.get((mission["name"], stage["stage"], label), label)
                key = mission_key(OBJECTIVE_COUNTER.sub("", match_label))
                for record_id, english, normalized, pattern in templates:
                    if normalized.replace("'", "") == key.replace("'", ""):
                        reason = "punctuation"
                    elif pattern and pattern.fullmatch(key):
                        reason = "template-slot"
                    else:
                        continue
                    proposal = {"english": english, "reason": reason}
                    if match_label != label:
                        proposal["matchedLabel"] = match_label
                    proposals[record_id] = proposal
            missing.append({"mission": mission["name"], "stage": stage["stage"], "source": mission["url"],
                            "label": stage["guideLabel"], "proposals": proposals})

    taken = {row["id"] for candidate in collectibles["titles"] for row in candidate["records"]}
    known_body = {row["id"] for row in collectibles["body"]["records"]}
    bodies = []
    for row in collectibles["titles"]:
        for title in row["records"]:
            title_record = title["id"]
            next_id = title_record + 1
            independent = next_id in known_body
            title_key = row["title"], title_record
            reviewed_title = title_key in REVIEWED_COLLECTIBLE_TITLE_ANCHORS or title_key in REVIEWED_COLLECTIBLE_TITLE_BLOCKS
            if next_id in taken or (len(row["records"]) != 1 and not independent and not reviewed_title):
                continue
            record = db.execute("SELECT english FROM record WHERE id = ?", (next_id,)).fetchone()
            if not record:
                continue
            english, = record
            if "[LF]" not in english or "[OBJECTIVE_KEYWORD]" in english:
                continue
            bodies.append({"title": row["title"], "titleRecord": title_record, "place": row["place"],
                           "bodyRecord": next_id, "english": english,
                           "status": "independently-matched" if independent else "adjacency-lead"})

    summary = {"unmatchedObjectives": len(missing),
               "objectivesWithLeads": sum(bool(row["proposals"]) for row in missing),
               "objectiveLeadRecords": len({rid for row in missing for rid in row["proposals"]}),
               "collectibleBodyLeads": len(bodies),
               "independentlyMatchedBodies": sum(row["status"] == "independently-matched" for row in bodies)}
    write_json(directory / "text-location-leads.json",
               {"sha256": SHA256, "missionEvidenceSha256": mission_hash, "collectibleEvidenceSha256": collectible_hash,
                "summary": summary, "objectives": missing, "collectibleBodies": bodies})
    print(json.dumps(summary))


def text_anchors(directory, db, reviewed_records):
    snapshots = {}

    def load(filename):
        raw = (directory / filename).read_bytes()
        data = json.loads(raw)
        if data["sha256"] != SHA256:
            raise ValueError(f"{filename} does not match the LOC snapshot")
        snapshots[filename] = hashlib.sha256(raw).hexdigest()
        return data

    anchors = defaultdict(list)

    def add(record_id, english, *context):
        actual = db.execute("SELECT english FROM record WHERE id = ?", (record_id,)).fetchone()
        if actual != (english,):
            raise ValueError(f"Context does not match LOC record {record_id}")
        anchors[record_id].append(context)

    def relative_text(record_id, neighbor_id, offset):
        row = db.execute("""
            SELECT next.english FROM record AS current JOIN record AS next
            ON next.source_line = current.source_line + ?
            WHERE current.id = ? AND next.id = ?
        """, (offset, record_id, neighbor_id)).fetchone()
        return row[0] if row else None

    def ambiguous_stage(record_id, place):
        matches = [(index, source) for index, (kind, state, location, source)
                   in enumerate(anchors.get(record_id, ()))
                   if (kind, state, location) == ("mission-objective", "ambiguous", place)]
        if len(matches) != 1:
            raise ValueError(f"Objective {record_id} is missing its reviewed candidate stage: {place}")
        return matches[0]

    missions = load("mission-evidence.json")["missions"]
    objective_places = defaultdict(set)
    for mission in missions:
        for step in mission["goals"]:
            place = mission["name"], step["stage"]
            for record in step["records"]:
                objective_places[record["id"]].add(place)
    for mission in missions:
        title, source = mission["name"], mission["url"]
        for record in mission["titleRecords"]:
            status = "located" if len(mission["titleRecords"]) == 1 else "ambiguous"
            add(record["id"], record["text"], "mission-title", status, title, source)
        for step in mission["goals"]:
            place = f'{title} · {step["stage"]}'
            variants = defaultdict(dict)
            for record in step["records"]:
                key = mission_key(OBJECTIVE_COUNTER.sub("", record["text"]))
                variants[key][record["id"]] = record["text"]
            for matches in variants.values():
                equivalent = equivalent_objective(db, matches, objective_places)
                for record_id, english in matches.items():
                    unique = len(matches) == 1 and len(objective_places[record_id]) == 1
                    styled = "[OBJECTIVE_KEYWORD]" in english
                    confirmed_ui = REVIEWED_UNSTYLED_OBJECTIVES.get((title, step["stage"], record_id)) == english
                    if (styled or confirmed_ui) and (unique or record_id == equivalent):
                        status = "located"
                    elif equivalent is not None:
                        status = "equivalent-copy"
                    else:
                        status = "ambiguous"
                    add(record_id, english, "mission-objective", status, place, source)

    leads = None
    if (directory / "text-location-leads.json").exists():
        leads = load("text-location-leads.json")
        if leads["missionEvidenceSha256"] != snapshots["mission-evidence.json"]:
            raise ValueError("Regenerate text-location-leads.json against the current mission evidence")
        confirmed_templates = set()
        for step in leads["objectives"]:
            proposals = step["proposals"]
            place = f'{step["mission"]} · {step["stage"]}'
            for record_id, match in proposals.items():
                record_id = int(record_id)
                key = step["mission"], step["stage"], record_id
                exact_text = match["reason"] == "punctuation" and "matchedLabel" not in match
                status = "located" if len(proposals) == 1 and exact_text else "ambiguous"
                if key in REVIEWED_OBJECTIVE_LOCATIONS:
                    template = match["english"]
                    label = GUIDE_OBJECTIVE_CORRECTIONS.get((*key[:2], step["label"]), step["label"])
                    filled = template.replace("[LOCATION]", REVIEWED_OBJECTIVE_LOCATIONS[key])
                    if (len(proposals) != 1 or template.count("[LOCATION]") != 1
                            or mission_key(filled) != mission_key(label)):
                        raise ValueError(f"Objective {record_id} no longer matches its reviewed guide label")
                    status = "located"
                if key in REVIEWED_OBJECTIVE_TEMPLATES:
                    neighbor_id, phrase = REVIEWED_OBJECTIVE_TEMPLATES[key]
                    neighbor = relative_text(record_id, neighbor_id, 1)
                    if match["reason"] != "template-slot" or neighbor is None or phrase not in visible(neighbor):
                        raise ValueError(f"Objective {record_id} no longer matches its reviewed location evidence")
                    status = "located"
                    confirmed_templates.add(key)
                add(record_id, match["english"], "mission-objective", status, place, step["source"])
        if confirmed_templates != REVIEWED_OBJECTIVE_TEMPLATES.keys():
            raise ValueError("The text report is missing reviewed mission templates")

    reviewed_neighbors = []
    for (mission, stage, record_id), witnesses in REVIEWED_OBJECTIVE_NEIGHBORS.items():
        place = f"{mission} · {stage}"
        index, source = ambiguous_stage(record_id, place)
        for witness_stage, witness_id, offset in witnesses:
            known = ("mission-objective", "located", f"{mission} · {witness_stage}", source)
            if known not in anchors.get(witness_id, ()) or relative_text(record_id, witness_id, offset) is None:
                raise ValueError(f"Objective {record_id} no longer matches its stage witness {witness_id}")
        reviewed_neighbors.append((record_id, index, place, source))
    for record_id, index, place, source in reviewed_neighbors:
        anchors[record_id][index] = ("mission-objective", "located", place, source)

    for (mission, stage, record_id), (witness_id, offset, phrase) in REVIEWED_OBJECTIVE_SCENES.items():
        place = f"{mission} · {stage}"
        index, source = ambiguous_stage(record_id, place)
        neighbor = relative_text(record_id, witness_id, offset)
        if neighbor is None or phrase not in visible(neighbor):
            raise ValueError(f"Objective {record_id} no longer matches its scene witness {witness_id}")
        anchors[record_id][index] = ("mission-objective", "located", place, source)

    for (objective_id, description_id), (place, phrase) in REVIEWED_MISSION_DESCRIPTIONS.items():
        sources = {source for kind, state, location, source in anchors.get(objective_id, ())
                   if (kind, state, location) == ("mission-objective", "located", place)}
        description = relative_text(objective_id, description_id, 1)
        if len(sources) != 1 or description is None or phrase not in visible(description):
            raise ValueError(f"Description {description_id} no longer matches its reviewed mission stage")
        add(description_id, description, "mission-description", "located", f"{place} · description", sources.pop())

    prologue = load("prologue-evidence.json")
    if prologue.get("tokenizerVersion") != TOKENIZER_VERSION:
        raise ValueError("Regenerate prologue-evidence.json with the current tokenizer")
    for paragraph in prologue["records"]:
        for record_id in paragraph["recordIds"]:
            english, = db.execute("SELECT english FROM record WHERE id = ?", (record_id,)).fetchone()
            text_matches = spelling_key(visible(english)) == spelling_key(visible(paragraph["transcriptText"]))
            status = "located" if len(paragraph["recordIds"]) == 1 and text_matches else "ambiguous"
            place = f'{paragraph["speaker"]} · {paragraph["position"]}'
            add(record_id, english, "prologue", status, place, prologue["source"])

    profiles = load("profile-evidence.json")
    for record_id, profile in profiles["records"].items():
        if profile["locText"] is not None:
            add(int(record_id), profile["locText"], "profile", profile["status"], profile["category"], profile["source"])

    if (directory / "collectible-evidence.json").exists():
        collectibles = load("collectible-evidence.json")
        collectible_source = collectibles["source"]
        title_witnesses = {key: (body_id, 1, phrase)
                           for key, (body_id, phrase) in REVIEWED_COLLECTIBLE_TITLE_ANCHORS.items()}
        title_witnesses.update(REVIEWED_COLLECTIBLE_TITLE_OFFSET_ANCHORS)

        def located_collectible_title(record_id):
            return any(kind == "collectible-title" and state == "located" and source == collectible_source
                       for kind, state, _, source in anchors.get(record_id, ()))

        confirmed_titles = set()
        confirmed_blocks = {}
        between_titles = {}
        for row in collectibles["titles"]:
            has_place = row["place"].casefold() not in {"", "tba", "tbd", "n/a", "unknown"}
            for record in row["records"]:
                key = row["title"], record["id"]
                confirmed = len(row["records"]) == 1 and has_place
                if key in title_witnesses:
                    body_id, offset, phrase = title_witnesses[key]
                    body_text = relative_text(record["id"], body_id, offset)
                    if body_text is None or phrase not in visible(body_text):
                        raise ValueError(f"Collectible title {record['id']} no longer matches its body witness")
                    confirmed = True
                    confirmed_titles.add(key)
                status = "located" if confirmed else "ambiguous"
                add(record["id"], record["text"], "collectible-title", status, row["place"], collectibles["source"])
                if key in REVIEWED_COLLECTIBLE_TITLE_BLOCKS:
                    if confirmed or not has_place:
                        raise ValueError(f"Unexpected block candidate for collectible title {record['id']}")
                    confirmed_blocks[key] = len(anchors[record["id"]]) - 1, row["place"]
                if key in REVIEWED_COLLECTIBLE_TITLE_BETWEEN:
                    if confirmed or not has_place:
                        raise ValueError(f"Unexpected unpaired title candidate for {record['id']}")
                    between_titles[key] = len(anchors[record["id"]]) - 1, row["place"]
        if confirmed_titles != title_witnesses.keys():
            raise ValueError("The catalogue is missing reviewed collectible titles")
        if confirmed_blocks.keys() != REVIEWED_COLLECTIBLE_TITLE_BLOCKS.keys():
            raise ValueError("The catalogue is missing reviewed collectible title blocks")
        for key, (body_id, witness_id, offset) in REVIEWED_COLLECTIBLE_TITLE_BLOCKS.items():
            _, record_id = key
            body_text = relative_text(record_id, body_id, 1)
            if (body_id != record_id + 1 or body_text is None or len(body_text) < 100 or "[LF]" not in body_text
                    or "[OBJECTIVE_KEYWORD]" in body_text or not located_collectible_title(witness_id)
                    or relative_text(record_id, witness_id, offset) is None):
                raise ValueError(f"Collectible title {record_id} no longer matches its block witness {witness_id}")
        for (_, record_id), (index, place) in confirmed_blocks.items():
            anchors[record_id][index] = ("collectible-title", "located", place, collectible_source)
        if between_titles.keys() != REVIEWED_COLLECTIBLE_TITLE_BETWEEN.keys():
            raise ValueError("The catalogue is missing reviewed unpaired collectible titles")
        for key, (before, after) in REVIEWED_COLLECTIBLE_TITLE_BETWEEN.items():
            _, record_id = key
            if (not before[1] < 0 < after[1]
                    or any(not located_collectible_title(witness_id) or relative_text(record_id, witness_id, offset) is None
                           for witness_id, offset in (before, after))):
                raise ValueError(f"Unpaired title {record_id} no longer lies between its confirmed catalogue witnesses")
            index, place = between_titles[key]
            anchors[record_id][index] = ("collectible-title", "located", place, collectible_source)
        for record in collectibles["body"]["records"]:
            status = "located" if len(collectibles["body"]["records"]) == 1 else "ambiguous"
            add(record["id"], record["text"], "collectible-text", status, collectibles["body"]["place"],
                collectibles["body"]["source"])
        if leads is not None:
            if leads["collectibleEvidenceSha256"] != snapshots["collectible-evidence.json"]:
                raise ValueError("Regenerate text-location-leads.json against the current collectible evidence")
            confirmed = set()
            for row in leads["collectibleBodies"]:
                key = row["titleRecord"], row["bodyRecord"]
                if key not in REVIEWED_COLLECTIBLE_BODY_ANCHORS:
                    continue
                phrase = REVIEWED_COLLECTIBLE_BODY_ANCHORS[key]
                if phrase not in visible(row["english"]):
                    raise ValueError(f"Body {key[1]} no longer matches its reviewed location phrase")
                add(key[1], row["english"], "collectible-text", "located", row["title"], collectibles["source"])
                confirmed.add(key)
            if confirmed != REVIEWED_COLLECTIBLE_BODY_ANCHORS.keys():
                raise ValueError("The text report is missing reviewed collectible bodies")

    for record_id, (english, _, place, category, source) in reviewed_records.items():
        add(int(record_id), english, category, "reviewed", place, source)
    return anchors, snapshots


def evidence_status(contexts):
    states = {context[1] for context in contexts}
    if states & {"demo", "premium-or-post-launch"}:
        return "excluded-or-later"
    if states & {"reviewed", "located"}:
        return "text-located"
    if "profile-template-match" in states:
        return "profile-template"
    return "context-pending" if states else "no-text-anchor"


RECORD_MARKER = re.compile(r"\[([A-Z][A-Z0-9_.]+)\]")
MESSAGE_HEADER = re.compile(r"^\s*FROM:\s*.*\[LF\](?:TO|SUBJECT):", re.I | re.S)
PROFILE_SLOTS = ("RELATION.", "MEMORY_INSTIGATOR.", "LEVERAGETARGET.", "ACTION_DESCRIPTION_")
ONLINE_MARKERS = {"COLOR_ONLINE_PLAYER", "CURRENCY_ONLINE_TOKEN"}


def record_shape(english):
    markers = set(RECORD_MARKER.findall(english))
    if markers & ONLINE_MARKERS:
        return "online-marker"
    if "OBJECTIVE_KEYWORD" in markers:
        return "objective-marker"
    if any(marker.startswith(PROFILE_SLOTS) for marker in markers):
        return "profile-slot"
    if MESSAGE_HEADER.search(english):
        return "message-headers"
    if markers & {"LF", "CR"}:
        return "multiline"
    return "unmarked"


def record_triage(directory, output, db, entries, records, reviewed_hash):
    anchors, snapshots = text_anchors(directory, db, records)
    if output.exists():
        raise FileExistsError(output)
    temporary = output.with_name(output.name + f".{uuid4().hex}.tmp")
    leaders = {}
    status_counts = Counter()
    shape_counts = Counter()

    def rows():
        for record_id, english in db.execute("SELECT id, english FROM record ORDER BY id"):
            # Keep punctuation and case. Equality suggests shared review work, not shared scene provenance.
            normalized = unicodedata.normalize("NFC", english).strip()
            first = leaders.setdefault(normalized, record_id)
            status = evidence_status(anchors.get(record_id, ()))
            shape = record_shape(english)
            status_counts[status] += 1
            shape_counts[shape] += 1
            yield record_id, first, shape, status

    try:
        with closing(sqlite3.connect(temporary, uri=True)) as index, index:
            index.execute("ATTACH DATABASE ? AS source", ((directory / "scan.sqlite3").resolve().as_uri() + "?mode=ro",))
            index.executescript("""
                CREATE TABLE metadata (key TEXT PRIMARY KEY, value TEXT NOT NULL);
                CREATE TABLE triage (
                    id INTEGER PRIMARY KEY, same_text_id INTEGER NOT NULL, shape TEXT NOT NULL, scope TEXT NOT NULL
                );
                CREATE TABLE form_scope (
                    word TEXT NOT NULL, scope TEXT NOT NULL, occurrences INTEGER NOT NULL, records INTEGER NOT NULL,
                    PRIMARY KEY (word, scope)
                ) WITHOUT ROWID;
                CREATE TABLE published_form (word TEXT PRIMARY KEY) WITHOUT ROWID;
            """)
            index.executemany("INSERT INTO triage VALUES (?, ?, ?, ?)", rows())
            index.execute("CREATE INDEX by_text ON triage(same_text_id)")
            index.execute("CREATE INDEX by_scope_and_shape ON triage(scope, shape)")
            count = sum(status_counts.values())
            adjacent = index.execute("""
                SELECT COUNT(*) FROM triage AS pending WHERE pending.scope = 'no-text-anchor'
                AND EXISTS (SELECT 1 FROM triage AS known WHERE known.same_text_id = pending.same_text_id
                            AND known.scope IN ('text-located', 'profile-template'))
            """).fetchone()[0]
            if count != RECORDS:
                raise ValueError(f"Unexpected record triage coverage: {count}")
            index.execute("""
                INSERT INTO form_scope
                SELECT occurrence.word, triage.scope, SUM(occurrence.count), COUNT(*)
                FROM source.occurrence JOIN triage ON triage.id = occurrence.record_id
                GROUP BY occurrence.word, triage.scope
            """)
            index.executemany("INSERT INTO published_form VALUES (?)", ((spelling_key(row[0]),) for row in entries))
            form_counts = dict(index.execute("""
                SELECT state, COUNT(*) FROM (
                    SELECT form_scope.word, CASE
                        WHEN published_form.word IS NOT NULL THEN 'published'
                        WHEN MAX(scope = 'text-located') THEN 'text-located'
                        WHEN MAX(scope = 'profile-template') THEN 'profile-template'
                        WHEN MAX(scope <> 'excluded-or-later') THEN 'pending'
                        ELSE 'excluded-or-later'
                    END AS state
                    FROM form_scope LEFT JOIN published_form USING (word)
                    GROUP BY form_scope.word
                ) GROUP BY state
            """))
            forms_total, occurrences_total = db.execute("SELECT COUNT(*), SUM(count) FROM frequency").fetchone()
            counted_occurrences, = index.execute("SELECT SUM(occurrences) FROM form_scope").fetchone()
            if sum(form_counts.values()) != forms_total or counted_occurrences != occurrences_total:
                raise ValueError("Record triage did not cover the whole form index")
            summary = {"records": count, "textFamilies": len(leaders), "exactTextLeads": adjacent,
                       "scope": dict(status_counts), "shape": dict(shape_counts), "formScope": form_counts}
            metadata = {"sha256": SHA256, "tokenizerVersion": TOKENIZER_VERSION,
                        "reviewedSha256": reviewed_hash, "sourceReports": snapshots,
                        "summary": summary}
            index.executemany("INSERT INTO metadata VALUES (?, ?)",
                              ((key, json.dumps(value, ensure_ascii=False)) for key, value in metadata.items()))
        temporary.replace(output)
    finally:
        temporary.unlink(missing_ok=True)
    print(json.dumps(summary))


def context_queue(directory, output, db, entries, records, reviewed_hash):
    anchors, snapshots = text_anchors(directory, db, records)
    published = {spelling_key(entry[0]) for entry in entries}
    wanted = defaultdict(list)
    scope = Counter()
    batch_records = {}
    for rid, contexts in sorted(anchors.items()):
        ranking = evidence_status(contexts)
        scope[ranking] += 1
        english, = db.execute("SELECT english FROM record WHERE id = ?", (rid,)).fetchone()
        batch_records[rid] = {"english": english, "status": ranking, "contexts": contexts}
        if ranking in {"text-located", "profile-template"}:
            for word, count in db.execute("SELECT word, count FROM occurrence WHERE record_id = ?", (rid,)):
                if word not in published:
                    wanted[word].append((rid, count))

    def priority(word):
        hits = wanted[word]
        located = sum(count for rid, count in hits if batch_records[rid]["status"] == "text-located")
        return (-located, -sum(count for _, count in hits), word)

    order = sorted(wanted, key=priority)
    output.mkdir(parents=True, exist_ok=False)
    header = {"sha256": SHA256, "tokenizerVersion": TOKENIZER_VERSION,
              "reviewedSha256": reviewed_hash, "sources": snapshots}
    for start in range(0, len(order), 1000):
        words = order[start:start+1000]
        local_ids = {rid for word in words for rid, _ in wanted[word]}
        payload = {"candidates": [{"word": word, "occurrences": wanted[word]} for word in words],
                   "records": {rid: batch_records[rid] for rid in sorted(local_ids)}}
        write_json(output / f"candidates-{start//1000+1:03}.json", {**header, **payload})
    summary = {"scope": dict(scope), "withoutTextAnchor": RECORDS - len(anchors),
               "candidateForms": len(order), "batches": (len(order)+999)//1000}
    write_json(output / "manifest.json", {**header, **summary})
    print(json.dumps(summary))


def occurrence_gaps(directory, output, db, entries, records, reviewed_hash):
    anchors, snapshots = text_anchors(directory, db, records)
    by_first_word = defaultdict(list)
    for word, _, _, _, _, sources in entries:
        key = spelling_key(word)
        first_word = next(forms(key), None)
        by_first_word[first_word].append((word, exact_spelling(key), {int(record_id) for record_id, _ in sources}))

    missing = defaultdict(list)
    source_rows = {}
    status_counts = Counter()
    for record_id, contexts in sorted(anchors.items()):
        status = evidence_status(contexts)
        if status not in {"text-located", "profile-template"}:
            continue
        english, = db.execute("SELECT english FROM record WHERE id = ?", (record_id,)).fetchone()
        text = review_match_text(english)
        literal = spelling_key(visible(CONTROL.sub(" ", html.unescape(english))))
        first_words = sorted(set(forms(english)) & by_first_word.keys())
        if None in by_first_word:
            first_words.append(None)
        for first_word in first_words:
            for word, matcher, published_ids in by_first_word[first_word]:
                if record_id in published_ids:
                    continue
                hits = len(matcher.findall(text))
                if hits and hits == len(matcher.findall(literal)):
                    missing[word].append([record_id, hits])
                    source_rows[record_id] = {"status": status, "english": english, "contexts": contexts}
                    status_counts[status] += 1

    summary = {"publishedEntries": len(entries), "termsWithGaps": len(missing), "candidateRecords": len(source_rows),
               "linksByEvidence": dict(status_counts)}
    write_json(output, {"sha256": SHA256, "tokenizerVersion": TOKENIZER_VERSION, "reviewedSha256": reviewed_hash,
                        "sources": snapshots, "summary": summary, "terms": missing, "records": source_rows})
    print(json.dumps(summary))


def mission_coverage(directory, output, db, reviewed_records, reviewed_hash):
    anchors, snapshots = text_anchors(directory, db, reviewed_records)
    stages = defaultdict(dict)
    for record_id, contexts in anchors.items():
        for kind, state, place, source in contexts:
            if kind == "mission-objective":
                stages[source, place][record_id] = state
    document = json.loads((directory / "mission-evidence.json").read_bytes())
    result = []
    counts = Counter()
    for mission in document["missions"]:
        title, source = mission["name"], mission["url"]
        goals = []
        for step in mission["goals"]:
            place = f'{title} · {step["stage"]}'
            candidates = stages[source, place]
            located = sorted(record_id for record_id, state in candidates.items() if state == "located")
            published = [record_id for record_id in located
                         if (record := reviewed_records.get(str(record_id))) and record[3:] == ["任务目标", source]]
            if published:
                state = "referenced"
            elif located:
                state = "located-unpublished"
            else:
                state = "context-pending" if candidates else "no-record"
            goals.append({"stage": step["stage"], "guideLabel": step["guideLabel"], "status": state,
                          "candidateIds": candidates, "publishedIds": published})
            counts[state] += 1
        result.append({"mission": title, "stages": goals})
    summary = {"stages": dict(counts), "missionsWithSource": sum(
        any(step["status"] == "referenced" for step in row["stages"]) for row in result)}
    write_json(output, {"sha256": SHA256, "reviewedSha256": reviewed_hash,
                        "sources": snapshots, "summary": summary, "missions": result})
    print(json.dumps(summary))


def mission_descriptions(directory, output, db, reviewed_records, reviewed_hash):
    anchors, snapshots = text_anchors(directory, db, reviewed_records)
    objectives = {record_id: [context for context in contexts if context[:2] == ("mission-objective", "located")]
                  for record_id, contexts in anchors.items()}
    common = {"the", "to", "and", "for", "with", "at", "from", "into", "in", "of", "an", "a"}
    groups = {}
    previous_id, previous_text = None, ""
    for record_id, english in db.execute("SELECT id, english FROM record ORDER BY source_line"):
        contexts = objectives.get(previous_id)
        if contexts and len(english) >= 100 and not english.startswith("["):
            narrative = set(forms(english))
            overlap = sorted(narrative & (set(forms(previous_text)) - common))
            if overlap and len(narrative) >= 15:
                row = groups.setdefault(english, {"english": english, "records": []})
                row["records"].append({"id": record_id, "precedingObjective": previous_id,
                                       "matchingWords": overlap, "contexts": contexts})
        previous_id, previous_text = record_id, english

    rows = sorted(groups.values(), key=lambda row: row["records"][0]["id"])
    summary = {"distinctDescriptions": len(rows), "candidateRecords": sum(len(row["records"]) for row in rows)}
    write_json(output, {"sha256": SHA256, "reviewedSha256": reviewed_hash, "sources": snapshots,
                        "summary": summary, "descriptions": rows})
    print(json.dumps(summary))


def collectible_coverage(directory, output, db, reviewed_records, reviewed_hash):
    anchors, snapshots = text_anchors(directory, db, reviewed_records)
    evidence = json.loads((directory / "collectible-evidence.json").read_bytes())
    leads = json.loads((directory / "text-location-leads.json").read_bytes())

    def coverage(record_ids, kind, place=None):
        located = {record_id: {source for anchor_kind, state, location, source in anchors.get(record_id, ())
                               if anchor_kind == kind and state == "located" and (place is None or location == place)}
                   for record_id in record_ids}
        published = sorted(record_id for record_id, sources in located.items()
                           if (record := reviewed_records.get(str(record_id)))
                           and record[3] == "文字收集品" and record[4] in sources)
        if published:
            state = "referenced"
        elif any(located.values()):
            state = "located-unpublished"
        else:
            state = "context-pending" if record_ids else "no-record"
        return {"status": state, "candidateIds": record_ids, "publishedIds": published}

    titles = [{"title": row["title"], "place": row["place"],
               **coverage([record["id"] for record in row["records"]], "collectible-title", row["place"])}
              for row in evidence["titles"]]
    bodies = [{"title": row["title"], "place": row["place"], "titleId": row["titleRecord"],
               **coverage([row["bodyRecord"]], "collectible-text")} for row in leads["collectibleBodies"]]
    summary = {"titles": dict(Counter(row["status"] for row in titles)),
               "bodies": dict(Counter(row["status"] for row in bodies))}
    write_json(output, {"sha256": SHA256, "reviewedSha256": reviewed_hash, "sources": snapshots,
                        "summary": summary, "titles": titles, "bodies": bodies})
    print(json.dumps(summary))


CONTEXT_CATEGORIES = {
    ("prologue", "located"): "对白",
    ("mission-title", "located"): "任务标题",
    ("mission-objective", "located"): "任务目标",
    ("mission-description", "located"): "任务说明",
    ("collectible-title", "located"): "文字收集品",
    ("collectible-text", "located"): "文字收集品",
    ("profile", "profile-template-match"): "人物档案",
}
HAN_CHARACTER = re.compile(r"[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\U00020000-\U000323af]")


def prepare_context_batch(source_directory, directory, db, entries, published_records, reviewed_hash, extend_existing):
    manifest = json.loads((directory / "manifest.json").read_bytes())
    if (manifest["sha256"] != SHA256 or manifest.get("tokenizerVersion") != TOKENIZER_VERSION
            or manifest["reviewedSha256"] != reviewed_hash):
        raise ValueError("Prepare a fresh context queue against the current reviewed corpus")
    context = {}
    for number in range(1, manifest["batches"] + 1):
        batch = json.loads((directory / f"candidates-{number:03}.json").read_bytes())
        if any(batch[key] != manifest[key] for key in ("sha256", "tokenizerVersion", "reviewedSha256", "sources")):
            raise ValueError(f"Unexpected context queue batch {number}")
        for key, row in batch["records"].items():
            if context.setdefault(key, row) != row:
                raise ValueError(f"Conflicting context for record {key}")

    source_anchors = None
    locations = json.loads((directory / "locations.json").read_bytes())
    published_words = {spelling_key(row[0]): row for row in entries}
    drafted_words = set()
    draft_entries, draft_records, imports = [], {}, []
    for line, row in enumerate((directory / "terms.tsv").read_text(encoding="utf8").splitlines(), 1):
        ids, translations, word, ipa, meaning, en, zh = row.split("\t")
        key = spelling_key(word)
        matcher = exact_spelling(key)
        draft = [word, ipa, meaning, en, zh]
        existing = published_words.get(key)
        if key in drafted_words or not all((ipa, HAN_CHARACTER.search(meaning), HAN_CHARACTER.search(zh),
                                             matcher.search(spelling_key(en)))):
            raise ValueError(f"Duplicate or incomplete draft on line {line}: {word}")
        if existing is not None and (not extend_existing or existing[:5] != draft):
            raise ValueError(f"Existing entry text cannot change in the batch: {word}")
        drafted_words.add(key)
        references = []
        for record_id, translation in zip(ids.split(","), translations.split("|"), strict=True):
            english, = db.execute("SELECT english FROM record WHERE id = ?", (int(record_id),)).fetchone()
            count = len(matcher.findall(review_match_text(english)))
            if count < 1 or HAN_CHARACTER.search(translation) is None:
                raise ValueError(f"Missing exact term or Chinese translation: {word}, record {record_id}")
            if record_id not in published_records:
                row = context.get(record_id)
                if row is None:
                    # A spelling queue can omit titles whose components are all already in the dictionary.
                    if source_anchors is None:
                        source_anchors, snapshots = text_anchors(source_directory, db, published_records)
                        if snapshots != manifest["sources"]:
                            raise ValueError("Source evidence changed since the context queue was prepared")
                    contexts = source_anchors.get(int(record_id), ())
                    row = {"english": english, "status": evidence_status(contexts), "contexts": contexts}
                if row["english"] != english or row["status"] not in {"text-located", "profile-template"}:
                    raise ValueError(f"Unconfirmed context: {record_id}")
                usable = {(kind, state, place, source) for kind, state, place, source in row["contexts"]
                          if (kind, state) in CONTEXT_CATEGORIES and place in locations}
                if len(usable) != 1:
                    raise ValueError(f"Select a unique local context for {record_id}: {usable}")
                kind, state, place, source = usable.pop()
                record = [english, translation, locations[place], CONTEXT_CATEGORIES[kind, state], source]
                if draft_records.setdefault(record_id, record) != record:
                    raise ValueError(f"Conflicting draft translation or context: {record_id}")
            elif published_records[record_id][1] != translation:
                raise ValueError(f"Use the reviewed translation for {record_id}")
            references.append([record_id, count])
        record_ids = {record_id for record_id, _ in references}
        if len(record_ids) != len(references):
            raise ValueError(f"Repeated record ID for {word}")
        if existing is not None and record_ids & {record_id for record_id, _ in existing[5]}:
            raise ValueError(f"Already cited record ID for {word}")
        draft_entries.append([*draft, references])
        imports.append([word, sum(count for _, count in references), ipa, meaning,
                        [[record_id, *((draft_records.get(record_id) or published_records[record_id])[:2])]
                         for record_id, _ in references]])
    write_json(directory / "reviewed.json",
               {"sha256": SHA256, "tokenizerVersion": TOKENIZER_VERSION, "reviewedSha256": reviewed_hash,
                "extendExisting": extend_existing, "records": draft_records, "entries": draft_entries})
    write_json(directory / "import.json", imports)
    print(json.dumps({"entries": len(draft_entries), "newRecords": len(draft_records)}))


def mission_evidence(directory, db):
    raw = (directory / "mission-sources" / "english-launch-missions.json").read_bytes()
    evidence = json.loads(raw)
    missions = evidence["missions"]
    if len({mission_key(mission["name"]) for mission in missions}) != len(missions) or len(missions) != 36:
        raise ValueError("Expected 36 distinct launch missions")
    wanted = set()
    for mission in missions:
        wanted.add(mission_key(mission["name"]))
        for order, label in mission["goals"]:
            wanted.update(mission_key(OBJECTIVE_COUNTER.sub("", value))
                          for value in guide_objectives(mission["name"], order, label))
    matches = {key: [] for key in wanted}
    for record_id, text in db.execute("SELECT id, english FROM record ORDER BY id"):
        key = mission_key(OBJECTIVE_COUNTER.sub("", text))
        if key in matches:
            matches[key].append({"id": record_id, "text": text})
    summary = Counter()
    for mission in missions:
        mission["titleRecords"] = matches[mission_key(mission["name"])]
        summary["titlesMatched" if mission["titleRecords"] else "titlesUnmatched"] += 1
        goals = []
        for order, label in mission["goals"]:
            candidates = []
            for value in guide_objectives(mission["name"], order, label):
                key = mission_key(OBJECTIVE_COUNTER.sub("", value))
                candidates.extend(matches[key])
            summary["objectivesMatched" if candidates else "objectivesUnmatched"] += 1
            goals.append({"stage": order, "guideLabel": label, "records": candidates})
        mission["goals"] = goals
    write_json(directory / "mission-evidence.json",
               {"sha256": SHA256, "guideSha256": hashlib.sha256(raw).hexdigest(),
                "roster": evidence["roster"], "summary": dict(summary), "missions": missions})
    print(json.dumps(summary))


ARTICLE_TABLE = re.compile(r'<table class="article-table".*?</table>', re.S)
BRICKLAYERS_BODY = re.compile(r'<td><b>Text</b><br\s*/?>Bricklayers Arms\s*</td>.*?<table\b[^>]*>.*?<td>(.*?)</td>', re.S)


def collectible_evidence(directory, db):
    catalogue_raw = (directory / "fandom-data-drive-index.json").read_bytes()
    body_raw = (directory / "fandom-bricklayers-arms.json").read_bytes()
    catalogue, bricklayers = (json.loads(raw)["parse"] for raw in (catalogue_raw, body_raw))
    if (catalogue["revid"], bricklayers["revid"]) != (102367, 83858):
        raise ValueError("Unexpected collectible wiki revisions")
    tables = ARTICLE_TABLE.findall(catalogue["text"]["*"])
    titles = []
    for table in tables:
        for row in PROFILE_ROW.findall(table):
            cells = [visible(HTML_TAG.sub("", cell)) for cell in PROFILE_CELL.findall(row)]
            if len(cells) >= 3 and cells[1].casefold() == "text" and cells[0]:
                titles.append({"title": cells[0], "place": cells[2]})
    if not titles:
        raise ValueError("No text collectibles in local catalogue")
    body = BRICKLAYERS_BODY.search(bricklayers["text"]["*"])
    if not body:
        raise ValueError("No text collectible transcript at Bricklayers Arms")
    excerpt = visible(HTML_TAG.sub(" ", re.sub(r"<br\s*/?>", " ", body[1])))
    # This caption is long enough to identify the exchange without relying on the wiki's spelling of speaker labels.
    lead = "you know what leaving me waiting is going to mean, right?"
    if lead not in excerpt.casefold():
        raise ValueError("The Bricklayers Arms transcript no longer contains its match anchor")
    matches = {mission_key(COLLECTIBLE_TITLE_CORRECTIONS.get(row["title"], row["title"])): [] for row in titles}
    body_matches = []
    for record_id, english in db.execute("SELECT id, english FROM record ORDER BY id"):
        key = mission_key(english)
        if key in matches:
            matches[key].append({"id": record_id, "text": english})
        if "interest rate" in english.casefold() and lead in visible(english).casefold():
            body_matches.append({"id": record_id, "text": english})
    for row in titles:
        lookup_title = COLLECTIBLE_TITLE_CORRECTIONS.get(row["title"], row["title"])
        row["records"] = matches[mission_key(lookup_title)]
    summary = {"titles": len(titles), "matched": sum(bool(row["records"]) for row in titles),
               "unique": sum(len(row["records"]) == 1 for row in titles),
               "bodyMatches": len(body_matches)}
    write_json(directory / "collectible-evidence.json",
               {"sha256": SHA256, "wikiSha256": [hashlib.sha256(raw).hexdigest() for raw in (catalogue_raw, body_raw)],
                "source": WIKI + "Data_Drive_Entry", "summary": summary, "titles": titles,
                "body": {"place": "Bricklayers Arms", "source": WIKI + "Bricklayers_Arms", "records": body_matches}})
    print(json.dumps(summary))


def prologue_evidence(directory, db):
    raw = (directory / "fandom-operation-westminster-transcript.json").read_bytes()
    page = json.loads(raw)["parse"]
    if page["revid"] != 95791:
        raise ValueError("Unexpected Operation Westminster transcript revision")
    matches = {}
    passages = []
    for speaker, fragment in TRANSCRIPT_LINE.findall(page["text"]["*"]):
        text = visible(HTML_TAG.sub("", fragment))
        passages.append((visible(HTML_TAG.sub("", speaker)), text))
        matches.setdefault(tuple(forms(text)), [])
    for record_id, english in db.execute("SELECT id, english FROM record ORDER BY source_line"):
        key = tuple(forms(english))
        if key and key in matches:
            matches[key].append(record_id)
    rows = []
    for position, (speaker, text) in enumerate(passages, 1):
        words = tuple(forms(text))
        hits = matches[words]
        # Short captions recur throughout the corpus and cannot locate a scene alone.
        if len(words) < 5:
            status = "short-caption"
        elif len(hits) == 1:
            status = "unique-word-sequence"
        elif hits:
            status = "shared-word-sequence"
        else:
            status = "no-whole-record-match"
        rows.append({"position": position, "speaker": speaker, "transcriptText": text,
                     "recordIds": hits, "status": status})
    summary = dict(Counter(row["status"] for row in rows))
    write_json(directory / "prologue-evidence.json",
               {"sha256": SHA256, "tokenizerVersion": TOKENIZER_VERSION,
                "wikiRevision": page["revid"], "wikiSha256": hashlib.sha256(raw).hexdigest(),
                "source": WIKI + "Operation_Westminster/Transcript", "summary": summary, "records": rows})
    print(json.dumps(summary))


def profile_evidence(directory, db):
    raw = (directory / "fandom-character-metadata.json").read_bytes()
    page = json.loads(raw)["parse"]
    revision = page["revid"]
    if revision != 90699:
        raise ValueError("Unexpected character profile revision")
    source = WIKI + quote(page["title"].replace(" ", "_"), safe="()_")
    document = page["text"]["*"]
    sections = list(PROFILE_SECTION.finditer(document))
    rows = {}
    for index, heading in enumerate(sections):
        section = html.unescape(heading[1])
        end = sections[index+1].start() if index+1 < len(sections) else len(document)
        for row in PROFILE_ROW.findall(document, heading.end(), end):
            cells = PROFILE_CELL.findall(row)
            if len(cells) < 3:
                continue
            key, template, body = (HTML_TAG.sub("", cell).strip() for cell in cells[:3])
            if not key.isascii() or not key.isdecimal() or not visible(body):
                continue
            record_id = int(key)
            record = db.execute("SELECT english FROM record WHERE id = ?", (record_id,)).fetchone()
            if section == "E3_Overrides":
                status = "demo"
            elif section == "Premium_&_Post-Launch_Metadata":
                status = "premium-or-post-launch"
            elif not record:
                status = "absent-from-snapshot"
            elif visible(body) != visible(record[0]):
                status = "text-mismatch"
            else:
                status = "profile-template-match"
            if record_id in rows:
                raise ValueError(f"Duplicate profile ID {record_id}")
            rows[record_id] = {"category": section, "template": visible(template), "status": status,
                               "source": source + "#" + quote(section),
                               "wikiText": visible(body), "locText": record[0] if record else None}
    summary = dict(Counter(row["status"] for row in rows.values()))
    write_json(directory / "profile-evidence.json",
               {"sha256": SHA256, "wikiRevision": revision, "wikiSha256": hashlib.sha256(raw).hexdigest(),
                "summary": summary, "records": rows})
    print(json.dumps(summary))


if __name__ == "__main__":
    main()
