"""Publish versioned browser copies after an offline corpus build."""

import subprocess
from pathlib import Path


def publish_shards(*areas):
    root = Path(__file__).resolve().parents[3]
    subprocess.run(["node", str(root / "shared/publish-content-shards.mjs"), *areas], check=True)
