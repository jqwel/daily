"""Read the English side of the subtitle directives in the pinned WolvenKit export."""
import re


KIROSHI = re.compile(r'<kiroshi l="[^"]*" o=".*?" t="(.*?)" b="(.*?)" a="(.*?)"\s*/>', re.S)
MOTHER_TONGUE = re.compile(r'<mothertongue l="[^"]*" m="(.*?)" b="(.*?)" a="(.*?)"\s*/>', re.S)
HIGHLIGHT = re.compile(r"<Rich\b[^>]*>(.*?)</>", re.S)


def subtitle_text(raw):
    """Return the English subtitle excerpt; the ellipsis marks an omitted foreign expression."""
    if raw.startswith("<kiroshi "):
        match = KIROSHI.fullmatch(raw)
        if not match:
            raise ValueError("Unrecognized Kiroshi subtitle directive")
        translation, before, after = match.groups()
        return before + translation + after
    if raw.startswith("<mothertongue "):
        match = MOTHER_TONGUE.fullmatch(raw)
        if not match:
            raise ValueError("Unrecognized mother-tongue subtitle directive")
        foreign, before, after = match.groups()
        english = HIGHLIGHT.sub("…", before) + ("…" if foreign else "") + HIGHLIGHT.sub("…", after)
        return english if re.search(r"[A-Za-z]", english) else ""
    return raw
