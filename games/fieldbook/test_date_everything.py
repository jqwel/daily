"""Regression checks for examples in the Date Everything! export."""

from contextlib import closing
import json
from pathlib import Path
import sqlite3
import unittest
from unittest.mock import patch

from date_everything import attach_reviewed_entries


class DateEverythingExamplesTest(unittest.TestCase):
    def test_reviewed_rebuild_keeps_shared_sentence_correction_and_english_credit(self):
        entries = [
            {"word": "bird", "ipa": "/bɝd/", "meaning": "鸟", "example": ["A bird sang.", "一只鸟唱歌。"],
             "credit": [42, "author", 0, 43, "translator", 0]},
            {"word": "dog", "ipa": "/dɑɡ/", "meaning": "狗", "example": ["A dog barked.", "一只狗叫了。"],
             "credit": [44, "author", 0, 45, "translator", 0]},
            {"word": "cat", "ipa": "/kæt/", "meaning": "猫", "example": ["A cat slept.", "一只猫睡着了。"]},
        ]
        files = {
            "date-everything-reviewed.json": json.dumps(entries),
            "example-translations.json": json.dumps({"42": "有只鸟鸣叫起来。"}),
        }
        with closing(sqlite3.connect(":memory:")) as db:
            db.execute("CREATE TABLE frequency (word TEXT PRIMARY KEY)")
            db.execute("CREATE TABLE occurrence (word TEXT, path TEXT, count INTEGER)")
            db.executemany("INSERT INTO frequency VALUES (?)", ((entry["word"],) for entry in entries))
            with patch.object(Path, "read_text", autospec=True, side_effect=lambda source, **_: files[source.name]):
                self.assertEqual(attach_reviewed_entries(db), 3)
            stored = {
                word: (chinese, json.loads(credit) if credit else None)
                for word, chinese, credit in db.execute(
                    "SELECT word, example_zh, example_attribution FROM reviewed_entry"
                )
            }
        self.assertEqual(stored["bird"], ("有只鸟鸣叫起来。", [42, "author", 0]))
        self.assertEqual(stored["dog"], ("一只狗叫了。", [44, "author", 0, 45, "translator", 0]))
        self.assertEqual(stored["cat"], ("一只猫睡着了。", None))
