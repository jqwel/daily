"""Word boundaries shared by the source scanner and exact-spelling checks."""

import re


def bounded(body, blocked=r"[\w']", *, quoted=False):
    """Keep single hyphens within spellings. Two or more mark a break in speech."""
    ordinary = rf"(?<!{blocked})(?:(?<!-)|(?<=--))(?:{body})(?!{blocked}|-(?!-))"
    if not quoted:
        return ordinary
    # A matched pair around a whole utterance is punctuation, even with ! or ? inside.
    wrapped = rf"(?<=')(?<![\w']')(?:{body})(?=[.!?,:;…]*'(?!\w))"
    return rf"(?:{ordinary}|{wrapped})"


def exact_spelling(word):
    body = re.escape(word).replace(r"\ ", r"[ \t]+")
    if word[:1].isdigit():
        body = r"(?<!\d[,.])" + body
    return re.compile(bounded(body, quoted=True), re.IGNORECASE)
