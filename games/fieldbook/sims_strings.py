"""Read the pinned English Sims 4 string table, including multiline entries."""
import re
from functools import lru_cache

SOURCE = ("sims-strings.txt", "1bfe5269a524f49d7092cbeedc39eacdd94f405752d3d9e71a31118a1c30bc10")
VISIBLE_VARIANT = re.compile(r"\{(?:[MFPS]\d+|[SP])\.([^{}|]+)\}")
RECORD = re.compile(r"^(0x[0-9A-F]{8})\t(.*?)(?=^0x[0-9A-F]{8}\t|\Z)", re.M | re.S)
LETTER_ART = str.maketrans(dict(zip("ØŘ€¥ŞΔƤŇΜŦĦĐβŴŁĆǤĴƗ₣ŽҜ","OREYSAPNMTHDBWLCGJIFZK",strict=True)))


@lru_cache(maxsize=8192)
def stylized_words(text):
    """Preserve StrangerVille's displayed glyphs and recover their ordinary English spelling."""
    if "€" not in text or not any(c in text for c in "ØŦΔβ"):
        return ()
    decoded = text.translate(LETTER_ART)
    if not re.fullmatch("[A-Z ]+", decoded):
        return ()
    if re.fullmatch("(?:BEAUTY|BELLA){2,}",decoded):
        return tuple((text[m.start():m.end()],m[0]) for m in re.finditer("BEAUTY|BELLA",decoded))
    return tuple(zip(text.split(), decoded.split(), strict=True))


def records(raw):
    for match in RECORD.finditer(raw.decode("utf-8-sig")):
        key, text = match.groups()
        yield key, re.sub(r"\\[nrt]", " ", text).strip()
