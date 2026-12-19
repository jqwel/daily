"""The word key used by the game inventories; displayed spellings retain their original punctuation."""

NORMAL = str.maketrans({"’": "'", "‘": "'", "‐": "-", "‑": "-"})


def spelling_key(text):
    return text.translate(NORMAL).casefold()
