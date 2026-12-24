"""桌宠点击与拖动：即时反馈、离线兜底、独立互动请求和透明立绘。"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import time
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from PySide6.QtCore import QRectF
from PySide6.QtGui import QImage, QPainter
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QWidget

from bridge import Bridge
from character import Character
from pet_window import PET_LINES, PetWindow


app = QApplication.instance() or QApplication([])
app.setQuitOnLastWindowClosed(False)


def wait_until(check, timeout_ms=4000):
    elapsed = 0
    while not check() and elapsed < timeout_ms:
        QTest.qWait(10)
        elapsed += 10
    return check()


class CharacterInteractionTests(unittest.TestCase):
    def setUp(self):
        self.character = Character()

    def test_drag_art_loads_transparent_and_can_be_painted(self):
        self.assertEqual((self.character.drag.width(), self.character.drag.height()), (400, 400))
        self.assertTrue(self.character.drag.hasAlphaChannel())
        self.character.set_state("drag")
        canvas = QImage(220, 240, QImage.Format_ARGB32_Premultiplied)
        canvas.fill(0)
        painter = QPainter(canvas)
        self.character.paint(painter, QRectF(0, 0, 220, 240))
        painter.end()
        self.assertEqual(canvas.pixelColor(0, 0).alpha(), 0)
        self.assertTrue(any(canvas.pixelColor(x, 120).alpha() > 0 for x in range(canvas.width())))

    def test_drag_follows_direction_without_flipping_on_jitter_and_settles(self):
        self.character.set_state("drag")
        self.character.drag_horizontal(9)
        self.assertFalse(self.character.drag_flipped)
        self.assertAlmostEqual(self.character.drag_wobble, 0.5)
        self.character.drag_horizontal(10)
        self.assertTrue(self.character.drag_flipped)
        self.character.drag_horizontal(-1)
        self.assertTrue(self.character.drag_flipped)
        self.character.drag_horizontal(-20)
        self.assertFalse(self.character.drag_flipped)
        before = self.character.drag_wobble
        self.character.update(0.1)
        self.assertLess(self.character.drag_wobble, before)
        self.character.set_state("idle")
        self.assertFalse(self.character.drag_flipped)
        self.assertEqual(self.character.drag_wobble, 0.0)

    def test_drag_motion_animates_the_rendered_character_and_settles(self):
        def render():
            canvas = QImage(220, 240, QImage.Format_ARGB32_Premultiplied)
            canvas.fill(0)
            painter = QPainter(canvas)
            self.character.paint(painter, QRectF(0, 0, 220, 240))
            painter.end()
            return canvas.constBits().tobytes()

        self.character.set_state("drag")
        self.character.update(0.03)
        still = render()
        self.character.drag_horizontal(9)
        first = render()
        self.character.update(0.03)
        second = render()
        self.assertNotEqual(first, second, "拖动时实际画出的帧必须随时间变化")
        self.assertNotEqual(first, still, "有速度时拖动立绘应倾斜晃动")

        for _ in range(24):
            self.character.update(0.1)
        self.assertLess(self.character.drag_wobble, 0.001)


class StubPet:
    def __init__(self):
        self.state = None
        self.heart = False

    def set_state(self, state):
        self.state = state

    def spawn_heart(self):
        self.heart = True


class StubChat:
    ready = True

    def __init__(self):
        self.calls = []

    def interact(self, kind="pat"):
        self.calls.append(kind)


class StubWindow(QWidget):
    def __init__(self):
        super().__init__()
        self.pet = StubPet()
        self.chat = StubChat()
        self.lines = []
        self.fallbacks = []
        self._walk_target = 10

    def isVisible(self):
        return True

    def _say(self, text, hold_ms=3200):
        self.lines.append(text)

    def _back_to_idle(self):
        if self.pet.state == "happy":
            self.pet.set_state("idle")

    def receive(self, text, state="idle"):
        self.received = (text, state)

    def pat_fallback(self, count=1):
        self.fallbacks.append(count)


class WindowDelegateTests(unittest.TestCase):
    def test_click_reacts_immediately_and_also_requests_a_short_ai_reply(self):
        window = StubWindow()
        PetWindow.react(window, "pat")
        self.assertEqual(window.pet.state, "happy")
        self.assertTrue(window.pet.heart)
        self.assertIn(window.lines[0], PET_LINES)
        self.assertEqual(window.chat.calls, ["pat"])
        self.assertIsNone(window._walk_target)
        QTest.qWait(950)
        self.assertEqual(window.pet.state, "idle")

    def test_local_fallback_keeps_the_same_sticker_voice(self):
        window = StubWindow()
        window.pet.state = "happy"
        PetWindow.pat_fallback(window, 3)
        self.assertEqual(window.pet.state, "idle")
        self.assertIn(window.lines[-1], PET_LINES)


class BridgeInteractionTests(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                size = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(size))
                self.server.requests.append((self.path, body))
                ok = self.path != "/interact" or body.get("count") != 99
                if ok:
                    text = f"互动回：{body.get('kind')}×{body.get('count')}"
                else:
                    text = ""
                payload = {"ok": ok, "text": text} if ok else {"ok": False, "error": "暂时没空"}
                raw = json.dumps(payload, ensure_ascii=False).encode("utf8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, fmt, *args):
                pass

        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.server.requests = []
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()
        cls.counter = 0

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)

    def setUp(self):
        self.server.requests.clear()
        self.temp = tempfile.TemporaryDirectory()
        self.endpoint_file = Path(self.temp.name) / "chat.json"
        self.window = StubWindow()
        self.window.show()

    def tearDown(self):
        self.window.close()
        self.window.deleteLater()
        QTest.qWait(20)
        self.temp.cleanup()

    def bridge(self, endpoint=True):
        type(self).counter += 1
        if endpoint:
            self.endpoint_file.write_text(json.dumps({
                "host": "127.0.0.1",
                "port": self.server.server_port,
                "token": "a" * 64,
                "interactionTimeoutMs": 1200,
            }), encoding="utf8")
        bridge = Bridge(self.window, name=f"TisiPetInteractionTest_{os.getpid()}_{self.counter}",
                        endpoint_file=self.endpoint_file)
        self.assertTrue(bridge.ready)
        bridge.interaction_debounce_ms = 30
        return bridge

    def test_rapid_clicks_coalesce_and_success_becomes_a_happy_reply(self):
        bridge = self.bridge()
        bridge.interact("pat")
        bridge.interact("pat")
        bridge.interact("pat")
        self.assertTrue(wait_until(lambda: hasattr(self.window, "received")))
        self.assertEqual(self.server.requests, [("/interact", {"kind": "pat", "count": 3})])
        self.assertEqual(self.window.received, ("互动回：pat×3", "happy"))
        self.assertEqual(self.window.fallbacks, [])
        self.assertEqual(bridge.interaction_pending, 0)
        self.assertIsNone(bridge.interaction_reply)
        QTest.qWait(80)
        self.assertEqual(len(self.server.requests), 1)

    def test_background_refusal_or_rounding_never_blocks_the_sticker(self):
        server_result = self.bridge()
        server_result.interact("pat")
        self.assertTrue(wait_until(lambda: server_result.interaction_pending == 0
                                  and server_result.interaction_reply is None))
        self.assertEqual(self.window.received, ("互动回：pat×1", "happy"))

        self.window.received = None
        server_result.interaction_debounce.stop()
        server_result._fallback_interaction(2)
        self.assertEqual(self.window.fallbacks, [2])

    def test_missing_backend_falls_back_with_the_merged_click_count(self):
        bridge = self.bridge(endpoint=False)
        bridge.interact("pat")
        bridge.interact("pat")
        self.assertTrue(wait_until(lambda: self.window.fallbacks == [2]))
        self.assertEqual(self.server.requests, [])
        self.assertIsNone(bridge.interaction_reply)


if __name__ == "__main__":
    unittest.main(verbosity=2)
