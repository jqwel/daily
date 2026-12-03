"""Read artist and writer names from English music credits in the Sims 4 string table."""
import re
from functools import lru_cache


TITLE = re.compile(r'^\s*["“]([^"”]+)["”]\s+', re.I)
ROLE = re.compile(r"\b(Written and Performed by|Performed by|Written by|Publish(?:ed|er|ing)\b(?: by)?|"
                  r"Recording courtesy of|(?:and )?recorded by|Produced by|Additional Guitar by|All rights|"
                  r"Under (?:exclusive )?licen[cs]e|Copyright Control|Courtesy of)(?:\s*:\s*|\s+|$)", re.I)
ROLES = {"performed by": "表演", "written by": "创作", "written and performed by": "创作及表演"}
TITLE_READINGS = {"9-5": "naɪn tə faɪv", "me vs. us": "mi ˈvɝsəs ʌs"}
SOCIETY = re.compile(r"\(\s*[A-Z][A-Z /.-]{1,24}\s*\)")
NAME = re.compile(r"[^\W\d_][\w’'.&-]*(?: [\w’'.&-]+){0,7}\Z")
ALIAS = re.compile(r"\s+\(?[pa]/?k/?a/?\s+", re.I)
WRITER_SEPARATOR = re.compile(r"\s*,\s*(?:and\s+)?|\s*/\s*|\s+(?:and|&)\s+", re.I)


@lru_cache(maxsize=2048)
def parse_credit(text):
    title = TITLE.match(text)
    if not title:
        return None
    if re.search(r'["“][^"”]+["”]\s+(?:written|performed)\b', text[title.end():], re.I):
        return None
    roles = list(ROLE.finditer(text, title.end()))
    if not roles or roles[0].start() != title.end():
        return None
    names = []
    for i, role in enumerate(roles):
        kind = ROLES.get(role[1].lower())
        if not kind:
            break
        end = roles[i + 1].start() if i + 1 < len(roles) else len(text)
        field = ALIAS.sub(" | ", SOCIETY.sub("", text[role.end():end])).strip()
        parts = WRITER_SEPARATOR.split(field) if kind == "创作" else [field]
        for part in parts:
            name, sep, alias = part.partition(" | ")
            name = " ".join(name.strip().split())
            if NAME.fullmatch(name):
                names.append((kind, name))
                alias = alias.strip(' ”“"()')
                if sep and kind == "创作" and NAME.fullmatch(alias):
                    names.append(("创作者艺名", alias))
    return (title[1], tuple(names)) if names else None
