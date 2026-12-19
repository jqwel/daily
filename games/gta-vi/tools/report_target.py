"""Keep local TSV reviews under the repository's ignored report directory."""
import re
from pathlib import Path


def validate_name(name):
    if (not re.fullmatch(r"\w[\w.-]*", name) or name.endswith(".")
            or re.match(r"(?i)(con|prn|aux|nul|com[1-9]|lpt[1-9])(\.|$)", name)):
        raise ValueError("请提供单个文件名或目录名")


def report_directory(name=None):
    parts = [".local-game-inputs", "reports"]
    if name is not None:
        validate_name(name)
        parts.append(name)
    directory = Path(__file__).resolve().parents[3]
    for part in parts:
        directory /= part
        directory.mkdir(exist_ok=True)
        if directory.resolve() != directory:
            raise ValueError("报告目录不能重定向")
    return directory


def report_file(name):
    validate_name(name)
    if not name.endswith(".tsv"):
        raise ValueError("请提供文件名.tsv")
    target = report_directory() / name
    if target.exists() or target.is_symlink():
        raise ValueError(f"报告已存在，请更换文件名 {target}")
    return target
