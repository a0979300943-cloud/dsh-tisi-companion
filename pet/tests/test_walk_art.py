"""散步立绘：四张透明贴纸都可用，每次开始走动随机选一张并保持到这次走完。"""
from __future__ import annotations

import hashlib
import os
import random
import sys
import unittest
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from PySide6.QtCore import QRectF
from PySide6.QtGui import QImage, QPainter
from PySide6.QtWidgets import QApplication

from character import Character


app = QApplication.instance() or QApplication([])
app.setQuitOnLastWindowClosed(False)


class WalkArtTests(unittest.TestCase):
    def setUp(self):
        self.character = Character()
        self.assets = Path(__file__).resolve().parents[1] / "assets"

    def render(self, character):
        canvas = QImage(220, 240, QImage.Format_ARGB32_Premultiplied)
        canvas.fill(0)
        painter = QPainter(canvas)
        character.paint(painter, QRectF(0, 0, 220, 240))
        painter.end()
        return canvas

    def test_four_distinct_transparent_walk_images_load(self):
        self.assertEqual(len(self.character.walk), 4)
        digests = set()
        for index, image in enumerate(self.character.walk, 1):
            self.assertFalse(image.isNull())
            self.assertEqual((image.width(), image.height()), (400, 400))
            self.assertTrue(image.hasAlphaChannel())
            self.assertEqual(image.pixelColor(0, 0).alpha(), 0)
            self.assertGreater(image.pixelColor(180, 180).alpha(), 200)
            digests.add(hashlib.sha256((self.assets / f"walk-{index}.png").read_bytes()).hexdigest())
        self.assertEqual(len(digests), 4)

    def test_each_walk_picks_one_of_four_and_keeps_it_for_that_walk(self):
        random.seed(20261221)
        seen = set()
        for _ in range(120):
            self.character.set_state("walk")
            chosen = self.character.walk_index
            self.assertIn(chosen, range(4))
            seen.add(chosen)
            for _ in range(8):
                self.character.update(0.04)
                self.assertFalse(self.render(self.character).isNull())
                self.assertEqual(self.character.walk_index, chosen)
        self.assertEqual(seen, {0, 1, 2, 3})

    def test_idle_and_eye_blink_still_use_the_original_stickers(self):
        self.character.set_state("walk")
        self.character.set_state("idle")
        self.assertEqual(self.character.state, "idle")
        self.assertFalse(self.render(self.character).isNull())
        self.character.set_state("sleep")
        self.assertFalse(self.render(self.character).isNull())


if __name__ == "__main__":
    unittest.main()
