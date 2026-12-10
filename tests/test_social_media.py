"""Tests for social_media.py. Rendering tests run only where ffmpeg is installed."""
import json
import os
import shutil
import tempfile
import unittest
from pathlib import Path

import social_media


class Helpers(unittest.TestCase):
    def test_srt_time(self):
        self.assertEqual(social_media.srt_time(3661.5), "01:01:01,500")

    def test_wrap_keeps_words(self):
        self.assertEqual(social_media.wrap("eins zwei drei vier", 9), ["eins zwei", "drei vier"])

    def test_empty_script_fails_with_status(self):
        with tempfile.TemporaryDirectory() as tmp:
            spec = Path(tmp, "spec.json")
            spec.write_text(json.dumps({"lines": []}), encoding="utf-8")
            out = Path(tmp, "short.mp4")
            self.assertEqual(social_media.main(["video", "--spec", str(spec), "--output", str(out)]), 1)
            self.assertFalse(json.loads(Path(f"{out}.json").read_text(encoding="utf-8"))["ok"])


@unittest.skipUnless(shutil.which("ffmpeg") or os.environ.get("FFMPEG"), "ffmpeg not installed")
class Rendering(unittest.TestCase):
    def test_image_and_silent_video(self):
        with tempfile.TemporaryDirectory() as tmp:
            spec = Path(tmp, "img.json")
            spec.write_text(json.dumps({"headline": "Kurze Frage: (Test) 100% \"sicher\"?", "points": ["Eins", "Zwei"]}), encoding="utf-8")
            card = Path(tmp, "card.png")
            self.assertEqual(social_media.main(["image", "--spec", str(spec), "--output", str(card)]), 0)
            self.assertTrue(card.read_bytes().startswith(b"\x89PNG"))
            spec.write_text(json.dumps({"lines": ["Erste Zeile.", "Zweite Zeile mit: Doppelpunkt"], "language": "de"}), encoding="utf-8")
            video = Path(tmp, "short.mp4")
            self.assertEqual(social_media.main(["video", "--spec", str(spec), "--output", str(video), "--no-voice"]), 0)
            self.assertGreater(video.stat().st_size, 1000)
            self.assertIn("Zweite Zeile", video.with_suffix(".srt").read_text(encoding="utf-8"))
            status = json.loads(Path(f"{video}.json").read_text(encoding="utf-8"))
            self.assertEqual(status["voice"], False)


if __name__ == "__main__":
    unittest.main()
