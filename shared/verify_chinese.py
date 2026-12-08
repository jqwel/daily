"""Check the site's published Chinese text for traditional characters after rebuilding."""
from pathlib import Path
import json
import re
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT / "games/gta-vi/tools"))
from chinese_text import simplified

TEXT = {".css", ".html", ".js", ".json", ".md", ".mjs", ".pairs", ".svg", ".txt"}
HAN = re.compile(r"[\u3400-\u9fff\uf900-\ufaff]+")
LOCALIZED_CREDIT = re.compile(r'"credit"\s*:\s*"[^"\\]*"(?=\s*,\s*"creditZh"\s*:)')
SEARCH_ALIASES = re.compile(r'"aliases"\s*:\s*(\[[^\]]*\])')


def display_aliases(match):
    aliases = json.loads(match[1])
    return " ".join(alias for alias in aliases if simplified(alias) == alias or simplified(alias) not in aliases)


def check():
    # Include ambiguous characters and text that is already in simplified script.
    for source, expected in (
        ("什麼雜誌", "什么杂志"),
        ("什麽雜誌", "什么杂志"),
        ("他騎著車，車門開著。", "他骑着车，车门开着。"),
        ("她以著作聞名。", "她以著作闻名。"),
        ("杯口覆上金箔。", "杯口覆上金箔。"),
        ("乾隆", "乾隆"),
    ):
        if simplified(source) != expected or simplified(expected) != expected:
            raise ValueError(f"Unexpected Chinese conversion for {source!r}; expected {expected!r}")
    files = subprocess.check_output(
        ["git", "ls-files", "--cached", "--others", "--exclude-standard", "-z"], cwd=ROOT
    ).decode().split("\0")
    problems = 0
    checked = 0
    for name in files:
        path = ROOT / name
        if path.suffix.lower() not in TEXT or not path.is_file():
            continue
        text = path.read_text(encoding="utf-8-sig")
        if not HAN.search(text):
            continue
        checked += 1
        if name == "meridian-atlas/supplement-media.js":
            text = LOCALIZED_CREDIT.sub("", text)
        if name in {"meridian-atlas/geo-book-1.0.8.0.json", "meridian-atlas/installed-data.js"}:
            # This Japanese photographer's name is a source attribution, not Chinese copy.
            text = re.sub(r'"credit"\s*:\s*"松岡明芳"', "", text)
        if name == "meridian-atlas/places.js":
            # These keys allow searches using either writing system.
            text = SEARCH_ALIASES.sub(display_aliases, text)
        deviations = {}
        for match in HAN.finditer(text):
            original = match[0]
            converted = simplified(original)
            if original != converted:
                deviations[original] = converted
        if deviations:
            problems += len(deviations)
            print(name, len(deviations), list(deviations.items())[:3])
    print(f"{checked} files with Chinese text checked; {problems} outstanding differences")
    return bool(problems)


if __name__ == "__main__":
    raise SystemExit(check())
