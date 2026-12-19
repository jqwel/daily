"""Generate broad American dictionary readings for the GTA VI index."""
import argparse
import ctypes
import hashlib
import json
import re
import subprocess
from functools import lru_cache
from pathlib import Path

import espeakng_loader
from verify_lexicon import load


# Some game chat spellings and letter names have a different reading in ordinary prose.
READINGS = {"kk": "keɪ keɪ", "kers": "kɝz", "hed": "hid", "hol": "hoʊl", "yur": "jɚ",
            "doms": "dɑmz", "flexin": "ˈflɛksɪn", "pickin": "ˈpɪkɪn", "upp": "ʌp",
            "tfl": "ti ɛf ɛl", "bjs": "ˈbiˌdʒeɪz", "record": "ˈrɛkɚd, rɪˈkɔrd",
            "ofm": "ˌoʊ ɛf ˈɛm", "ers": "ɚz", "thole": "θoʊl"}
READINGS.update({"megamundo": "ˌmɛgəˈmundoʊ", "waink": "weɪŋk", "vcpd": "vi si pi di", "vc": "vi si", "dwnply": "ˈdaʊnpleɪ", "dna": "di ɛn eɪ", "ai": "eɪ aɪ", "atm": "eɪ ti ɛm", "dm": "di ɛm", "vip": "vi aɪ pi", "tv": "ti vi", "fyi": "ɛf waɪ aɪ"})
READINGS.update({
    "hard pass": "ˌhɑrd ˈpæs",
    "nosey": "ˈnoʊzi",
    "striped bass": "straɪpt bæs", "largemouth bass": "ˈlɑrdʒmaʊθ bæs",
    "rock sea bass": "rɑk si bæs", "sea bass": "si bæs",
    "bruh": "brʌ", "brah": "brɑ", "bruv": "brʌv",
    "mutha": "ˈmʌðə",
    "jits": "dʒɪts", "cuh": "kʌ", "finna": "ˈfɪnə",
    "lowkey": "ˌloʊˈki", "low-key": "ˌloʊˈki", "highkey": "ˌhaɪˈki",
    "sus": "sʌs", "rizz": "rɪz", "fr": "fɔr ˈriəl",
    "frfr": "fɔr ˈriəl fɔr ˈriəl", "bussin": "ˈbʌsɪn", "stan": "stæn",
    "brodie": "ˈbroʊdi", "af": "ˌeɪ ˈɛf", "ong": "ɑn ɡɑd",
    "rn": "raɪt naʊ", "no cap": "noʊ kæp", "on god": "ɑn ɡɑd",
    "a": "ə, eɪ", "the": "ðə, ði", "around": "əˈraʊnd", "amusement": "əˈmjuzmənt",
    "here": "hɪr", "near": "nɪr", "market": "ˈmɑrkɪt", "yourself": "jərˈsɛlf",
    "grocery": "ˈɡroʊsəri", "uneaten": "ʌnˈitən", "permit": "pɚˈmɪt, ˈpɝmɪt",
    "lead": "lid, lɛd", "read": "rid, rɛd", "live": "lɪv, laɪv", "wind": "wɪnd, waɪnd",
    "bass": "beɪs, bæs", "minute": "ˈmɪnɪt, maɪˈnut", "tear": "tɪr, tɛr",
    "pfft": "pft", "pff": "pf",
    "mmm": "m̩", "hmm": "hm̩", "ick": "ɪk", "ew": "iu", "eww": "iu",
    "cha": "tʃə", "ka": "kɑ", "ta": "tə, tɑ", "ching": "tʃɪŋ", "pow": "paʊ, pi oʊ ˈdʌbəlju",
    "aaah": "ɑ", "abt": "əˈbaʊt", "acct": "əˈkaʊnt", "aite": "aɪt", "appt": "əˈpɔɪntmənt",
    "augh": "ɑɡ", "aww": "ɔ", "bpm": "bi pi ɛm", "buh": "bə", "cld": "kʊd", "cockapoo": "ˈkɑkəpu",
    "cpt": "ˈkæptən", "cya": "si jə", "djs": "di dʒeɪz", "eeh": "eɪ", "ehm": "əm", "emo": "ˈimoʊ",
    "empath": "ˈɛmpæθ", "emps": "i ɛm piz", "ey": "eɪ", "faqs": "ɛf eɪ kjuz", "feb": "ˈfɛbjuˌɛri",
    "ftw": "ɛf ti ˈdʌbəlju", "fw": "fʌk wɪð", "goin": "ˈɡoʊɪn", "grl": "ɡɝl", "grr": "ɡr̩",
    "gud": "ɡʊd", "gwan": "ɡwɑn", "hoss": "hɔs", "hrm": "hɝm", "hte": "ðə", "hve": "hæv",
    "hwy": "ˈhaɪweɪ", "idec": "aɪ doʊnt ˈivən kɛr", "ieds": "aɪ i diz", "isnt": "ˈɪzənt",
    "jpeg": "ˈdʒeɪpɛɡ", "maga": "məˈɡɑ", "min": "ˈmɪnɪt", "mmh": "m̩", "ndas": "ɛn di eɪz",
    "nfts": "ɛn ɛf tiz", "nvm": "ˌnɛvɚ ˈmaɪnd", "nxt": "nɛkst", "oct": "ɑkˈtoʊbɚ", "ods": "oʊ diz",
    "ou": "oʊ", "petri": "ˈpitri", "pfp": "pi ɛf pi", "pft": "pft", "plz": "pliz",
    "polytech": "ˈpɑliˌtɛk", "ppl": "ˈpipəl", "rando": "ˈrændoʊ", "rnr": "ɑr ən ɑr", "rog": "rɑdʒ",
    "rvs": "ɑr viz", "smth": "ˈsʌmθɪŋ", "srs": "ˈsɪriəs", "stis": "ɛs ti aɪz", "tada": "təˈdɑ",
    "tbf": "tə bi fɛr", "tha": "ðə", "ther": "ðɛr", "thur": "ˈθɝzdeɪ", "tvs": "ti viz", "uch": "ʌx",
    "vips": "vi aɪ piz", "wats": "wʌts", "wh": "w", "wld": "wʊd", "wth": "wʌt ðə hɛl",
    "xo": "ɛks oʊ", "yd": "jɑrd", "ym": "maɪ", "yrs": "jɪrz",
})

DICTIONARY_HASH = "2af6f154a5c363275f052d1f85acedef38ed185ca9745aa4314be77f6b70de67"
# Preserve word stress, compound syllable boundaries, and the contextual reading of lead.
DICTIONARY_READINGS = {
    "effective": "ɪˈfɛktɪv",
    "effectively": "ɪˈfɛktɪvli",
    "effectiveness": "ɪˈfɛktɪvnəs",
    "impress upon": "ɪmˈprɛs əˈpɑn",
    "lead singer": "lid ˈsɪŋɚ",
    "nightshade": "ˈnaɪtˌʃeɪd",
}
VOWELS = "aeiouæɑɔəɛɚɝɪʊʌ"
NUCLEUS = re.compile(r"aɪ|aʊ|eɪ|oʊ|ɔɪ|[" + VOWELS + "]")
STRESS = str.maketrans("", "", "ˈˌ")
# Legal multi-consonant syllable onsets for placing the synthesizer's vowel-level stress.
ONSETS = set("bl br bj dr dw dj fl fr fj ɡl ɡr ɡw ɡj hj kl kr kw kj mj nj pl pr pj "
             "sk sl sm sn sp st sw sf sj skr skw skl spl spr str stj tr tw tj θr θw vj lj "
             "tʃ dʒ ʃr".split())


def unmark_monosyllable(value):
    return value.translate(STRESS) if len(NUCLEUS.findall(value)) == 1 else value


def intervocalic_r(value):
    return re.sub(r"ɚ([ˈˌ]?)(?=[" + VOWELS + "])", r"ə\1r", value)


def dictionary_reading(value):
    # ipa-dict uses one symbol each for ARPABET AH and ER, regardless of stress.
    value = value.replace("ɹ", "r").replace("ɫ", "l")
    def vowel(match):
        stress, onset, sound = match.groups()
        if sound == "ə" and stress:
            sound = "ʌ"
        elif sound == "ɝ" and not stress:
            sound = "ɚ"
        return stress + onset + sound
    value = re.sub(r"([ˈˌ]?)([^ˈˌ" + VOWELS + r"]*)([" + VOWELS + "])", vowel, value)
    value = re.sub(r"ir(?=$|[^" + VOWELS + "ˈˌ])", "ɪr", value)
    first, mark, rest = value.partition("ˈ")
    return unmark_monosyllable(intervocalic_r(first + mark + rest.replace("ˈ", "ˌ")))


def load_dictionary(path):
    raw = path.read_bytes()
    if hashlib.sha256(raw).hexdigest() != DICTIONARY_HASH:
        raise ValueError("Unexpected en_US.txt snapshot; see SOURCES.md")
    entries = {}
    for line in raw.decode("utf8").splitlines():
        word, variants = line.split("\t")
        entries[word] = list(dict.fromkeys(dictionary_reading(v) for v in re.findall(r"/([^/]+)/", variants)))
    entries.update({word: [ipa] for word, ipa in DICTIONARY_READINGS.items()})
    return entries


def reference_reading(display, dictionary, speak):
    """Read social punctuation and embedded ordinals as spoken words, preserving the displayed identifier."""
    if not display.startswith(("@", "#")):
        key = display.casefold().replace("’", "'")
        if key.endswith("in'") and key not in dictionary:
            variants = [re.sub(r"[ɪi]ŋ$", "ɪn", ipa) for ipa in dictionary.get(key[:-1] + "g", ())
                        if ipa.endswith(("ɪŋ", "iŋ"))]
            if variants:
                return ", ".join(dict.fromkeys(variants))
        return ", ".join(dictionary.get(display.casefold()) or [" ".join(speak(display))])
    symbol = "at" if display.startswith("@") else "hashtag"
    body = re.sub(r"(?<=[a-z])(?=[A-Z])|(?<=[A-Z])(?=[A-Z][a-z])", " ", display[1:])
    parts = re.findall(r"\d+(?:st|nd|rd|th)|\d+|[^\W\d_]+", body, re.I)
    spoken = []
    for part in [symbol, *parts]:
        if part.isupper() and part.lower() not in dictionary:
            spoken.extend(speak(" ".join(part)))
        else:
            spoken.extend((dictionary.get(part.lower()) or [" ".join(speak(part))])[:1])
    return " ".join(spoken)


def broad_fallback(value):
    value = (value.replace("ɹ", "r").replace("ɜː", "ɝ").replace("ɾ", "t")
             .replace("ʔn̩", "tən").replace("ᵻ", "ɪ").replace("ɐ", "ə").replace("ː", ""))
    # The en-US voice can give both a rhotic vowel and an intervening r before another vowel.
    value = re.sub("([ɚɝ])r", r"\1", value)
    plain = value.translate(STRESS)
    nuclei = list(NUCLEUS.finditer(plain))
    if len(nuclei) <= 1:
        return plain
    marks = {}
    offset = 0
    for char in value:
        if char in "ˈˌ":
            marks[offset] = char
        else:
            offset += 1
    inserts = {}
    previous = 0
    for nucleus in nuclei:
        start = nucleus.start()
        if start in marks:
            onset = min((i for i in range(previous, start) if plain[i:start] in ONSETS), default=max(previous, start - 1))
            if previous == 0:
                onset = 0
            inserts[onset] = marks[start]
        previous = nucleus.end()
    return intervocalic_r("".join(inserts.get(i, "") + char for i, char in enumerate(plain)))


def transcriber():
    api = espeakng_loader.load_library()
    if not api or api.espeak_Initialize(2, 0, espeakng_loader.get_data_path().encode(), 0) <= 0:
        raise ValueError("eSpeak NG data unavailable")
    if api.espeak_SetVoiceByName(b"en-us") != 0:
        raise ValueError("en-US voice unavailable")
    api.espeak_TextToPhonemes.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_int, ctypes.c_int]
    api.espeak_TextToPhonemes.restype = ctypes.c_char_p

    @lru_cache(maxsize=None)
    def read(word):
        data = ctypes.create_string_buffer(word.encode())
        ptr = ctypes.cast(data, ctypes.c_void_p)
        parts = []
        while ptr.value:
            result = api.espeak_TextToPhonemes(ctypes.byref(ptr), 1, 2)
            if result:
                parts.append(result.decode())
        value = " ".join(" ".join(parts).split())
        if not value:
            raise ValueError("No reading for " + word)
        return [broad_fallback(part) for part in value.split()]
    return read


def scene_readings(root):
    source = "\n".join((root / name).read_text("utf8") for name in ("lessons.js", "missions.js"))
    source += "\nconsole.log(JSON.stringify(Object.fromEntries([...miamiScenes, ...gameScenes]" \
              ".flatMap(scene => scene.terms.map(word => [word.en, word.ipa])))));"
    result = subprocess.run(["node"], input=source, encoding="utf8", capture_output=True, check=True)
    return json.loads(result.stdout)


def readings(rows, dictionary, speak, curated):
    def preferred(word, spoken):
        choices = dictionary.get(word)
        if not choices:
            return spoken
        return next((v for v in choices if v.translate(STRESS) == spoken.translate(STRESS)), choices[0])

    for row in rows:
        word = row[0]
        if word in curated:
            yield word, curated[word]
        elif word in dictionary and len(dictionary[word]) == 1:
            yield word, dictionary[word][0]
        else:
            parts = word.split()
            spoken = speak(word)
            if len(parts) != len(spoken):
                spoken = [" ".join(speak(part)) for part in parts]
            reading = []
            for part, hint in zip(parts, spoken, strict=True):
                if part in curated:
                    options = curated[part].split(", ")
                    reading.append(hint if hint in options else options[0])
                else:
                    reading.append(preferred(part, hint))
            yield word, " ".join(reading)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("dictionary", type=Path, help="pinned ipa-dict en_US.txt")
    args = parser.parse_args()
    folder = Path(__file__).resolve().parents[1] / "lexicon"
    from build_lexicon import corpus_forms, frequency_review
    curated = {**{w: entry[1] for w, entry in corpus_forms().items()}, **scene_readings(folder.parent), **READINGS,
               **{w: item["ipa"] for w, item in frequency_review().items() if "ipa" in item}}
    result = readings(load(folder / "data.js")["rows"], load_dictionary(args.dictionary), transcriber(), curated)
    pairs = [json.dumps(key) + ":" + json.dumps(value, ensure_ascii=False) for key, value in result]
    (folder/"pronunciations.js").write_text("const gameReadings = {\n" + ",\n".join(pairs) + "\n};\n", encoding="utf8", newline="\n")
    print(len(pairs), "reference pronunciations")
