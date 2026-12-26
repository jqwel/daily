"""Publish a generated text file only after its complete contents have been written."""
from contextlib import contextmanager
from pathlib import Path
from tempfile import NamedTemporaryFile
from time import monotonic, sleep


@contextmanager
def atomic_text(path, encoding="utf8"):
    output = NamedTemporaryFile("w", dir=path.parent, suffix=".tmp", encoding=encoding,
                                newline="", delete=False)
    temporary = Path(output.name)
    try:
        with output:
            yield output
        # Windows readers can briefly hold the destination without delete sharing.
        deadline = monotonic() + 3
        while True:
            try:
                temporary.replace(path)
                break
            except PermissionError as error:
                if getattr(error, "winerror", None) not in (5, 32) or monotonic() >= deadline:
                    raise
                sleep(0.1)
    finally:
        temporary.unlink(missing_ok=True)
