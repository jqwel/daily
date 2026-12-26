"""Publish versioned browser copies after an offline corpus build."""

import json
import subprocess
from pathlib import Path


def shard_files(folder):
    """按逻辑文件名枚举待发布的改动和当前清单中已核对的分片。"""
    root = Path(__file__).resolve().parents[3]
    folder = folder.resolve()
    if not folder.is_dir():
        return {}
    if not folder.is_relative_to(root) or not (folder / "hashed").exists() or "local-source" in folder.parts:
        return {file.name: file for file in sorted(folder.glob("*.js"))}
    entries = subprocess.check_output(["node", str(root / "shared/shard-store.mjs"), str(folder)])
    return {name: Path(file) for name, file in json.loads(entries)}


def retain_shards(folder, names):
    """完整重建时登记保留名单，切换成功后再回收旧哈希文件。"""
    root = Path(__file__).resolve().parents[3]
    folder = folder.resolve()
    if folder.is_relative_to(root) and "local-source" not in folder.parts:
        subprocess.run(["node", str(root / "shared/shard-store.mjs"), str(folder), "--keep"],
                       input=json.dumps(sorted(names)).encode(), check=True)


def library_rows(name):
    """按原顺序还原全部词条或例句词形，复用发布工具的格式校验。"""
    root = Path(__file__).resolve().parents[3]
    return json.loads(subprocess.check_output(["node", str(root / "shared/library-data.mjs"), name]))


def publish_shards(*areas):
    root = Path(__file__).resolve().parents[3]
    subprocess.run(["node", str(root / "shared/publish-content-shards.mjs"), *areas], check=True)
