"""桌宠聊天窗口：发送后保留、可连续聊，只有点退出或关窗才隐藏。"""
from __future__ import annotations

import json
import os
import sys
import tempfile
import threading
import unittest
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

os.environ.setdefault("QT_QPA_PLATFORM", "offscreen")
sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "app"))

from PySide6.QtCore import Qt
from PySide6.QtTest import QTest
from PySide6.QtWidgets import QApplication, QLabel, QPushButton, QTextBrowser, QWidget

from bridge import Bridge
from chat_window import ChatWindow


app = QApplication.instance() or QApplication([])
app.setQuitOnLastWindowClosed(False)


def wait_until(check, timeout_ms=5000):
    elapsed = 0
    while not check() and elapsed < timeout_ms:
        QTest.qWait(10)
        elapsed += 10
    return check()


class ChatWindowTests(unittest.TestCase):
    def setUp(self):
        self.window = ChatWindow()
        self.window.show()
        QTest.qWait(10)

    def tearDown(self):
        self.window.close()
        self.window.deleteLater()
        QTest.qWait(10)

    def test_is_a_normal_resizable_window_with_explicit_exit_button(self):
        self.assertEqual(self.window.windowTitle(), "和蒂西聊天")
        self.assertFalse(bool(self.window.windowFlags() & Qt.FramelessWindowHint))
        history = self.window.findChild(QTextBrowser, "chatHistory")
        field = self.window.findChild(QWidget, "chatInput")
        self.assertIs(self.window.history, history)
        self.assertIs(self.window.input, field)
        self.assertEqual(self.window.send_button.objectName(), "sendButton")
        self.assertEqual(self.window.exit_button.objectName(), "exitButton")
        self.assertTrue(self.window.send_button.isEnabled())
        self.assertTrue(self.window.exit_button.isVisible())
        self.assertEqual(self.window.history.toPlainText().strip(), "")
        labels = [label.text() for label in self.window.findChildren(QLabel)]
        self.assertNotIn("小提示", labels)
        self.assertNotIn("桌面聊天 · 和微信共用上下文", labels)

    def test_send_keeps_window_open_and_input_clear_for_next_message(self):
        received = []
        self.window.submitted.connect(received.append)
        self.window.input.setText("  第一句  ")
        self.window.send_button.click()
        self.assertEqual(received, ["第一句"])
        self.assertEqual(self.window.input.text(), "")
        self.assertTrue(self.window.isVisible())
        self.assertFalse(self.window.send_button.isEnabled())
        self.assertIn("第一句", self.window.history.toPlainText())
        self.assertIn("正在想", self.window.status.text())

        # 等待时可以先打草稿；回车不会清掉草稿或重复提交。
        self.window.input.setText("第二句")
        QTest.keyClick(self.window.input, Qt.Key_Return)
        self.assertEqual(received, ["第一句"])
        self.assertEqual(self.window.input.text(), "第二句")

        self.window.add_message("reply", "第一条回复")
        self.window.set_waiting(False)
        self.assertTrue(self.window.send_button.isEnabled())
        QTest.keyClick(self.window.input, Qt.Key_Return)
        self.assertEqual(received, ["第一句", "第二句"])
        self.assertEqual(self.window.input.text(), "")
        self.assertTrue(self.window.isVisible())

    def test_exit_button_hides_but_keeps_history_for_reopen(self):
        received = []
        self.window.submitted.connect(received.append)
        self.window.input.setText("记住这句")
        self.window.send_button.click()
        self.window.set_waiting(False)
        self.window.add_message("reply", "记着呢")
        self.window.exit_button.click()
        QTest.qWait(10)
        self.assertFalse(self.window.isVisible())
        self.assertTrue(self.window.isHidden())
        self.window.open_chat()
        self.assertTrue(self.window.isVisible())
        text = self.window.history.toPlainText()
        self.assertIn("记住这句", text)
        self.assertIn("记着呢", text)
        self.assertEqual(received, ["记住这句"])

    def test_long_reply_and_error_are_shown_in_full_and_window_can_retry(self):
        long_reply = "长" * 500 + "结尾"
        self.window.add_message("reply", long_reply)
        self.assertIn(long_reply, self.window.history.toPlainText())
        self.window.set_waiting(True)
        self.window.add_message("error", "没聊成：<断线> & 重试")
        self.window.set_waiting(False)
        text = self.window.history.toPlainText()
        self.assertIn("没聊成：<断线> & 重试", text)
        self.assertTrue(self.window.send_button.isEnabled())
        self.assertTrue(self.window.isVisible())


class ChatBridgeTests(unittest.TestCase):
    class Win(QWidget):
        def __init__(self):
            super().__init__()
            self.replies = []

        def receive(self, text, state="idle"):
            if text:
                self.replies.append((state, text))

        def _say(self, text, hold_ms=3200):
            self.replies.append(("say", text))

    @classmethod
    def setUpClass(cls):
        class Handler(BaseHTTPRequestHandler):
            def do_POST(self):
                size = int(self.headers.get("Content-Length", "0"))
                body = json.loads(self.rfile.read(size))
                time_to_wait = 0.15 if body["text"] == "等一等" else 0
                if time_to_wait:
                    import time
                    time.sleep(time_to_wait)
                raw = json.dumps({"ok": True, "text": "答：" + body["text"]},
                                 ensure_ascii=False).encode("utf8")
                self.send_response(200)
                self.send_header("Content-Type", "application/json; charset=utf-8")
                self.send_header("Content-Length", str(len(raw)))
                self.end_headers()
                self.wfile.write(raw)

            def log_message(self, fmt, *args):
                pass

        cls.server = ThreadingHTTPServer(("127.0.0.1", 0), Handler)
        cls.thread = threading.Thread(target=cls.server.serve_forever, daemon=True)
        cls.thread.start()

    @classmethod
    def tearDownClass(cls):
        cls.server.shutdown()
        cls.server.server_close()
        cls.thread.join(timeout=3)

    def test_two_messages_use_same_open_window_and_same_bridge(self):
        endpoint = {
            "host": "127.0.0.1",
            "port": self.server.server_port,
            "token": "a" * 64,
        }
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory) / "chat.json"
            path.write_text(json.dumps(endpoint), encoding="utf8")
            win = self.Win()
            bridge = Bridge(win, name=f"TisiBodyChatTest_{os.getpid()}", endpoint_file=path)
            self.assertTrue(bridge.ready)
            win.receive("借我一个角落待会儿。")
            bridge.ask()
            window = bridge.chat_window
            self.assertIsInstance(window, ChatWindow)
            self.assertTrue(window.isVisible())

            window.input.setText("等一等")
            window.send_button.click()
            QTest.qWait(20)
            self.assertTrue(window.isVisible())
            self.assertFalse(window.send_button.isEnabled())
            # 模型仍在想时，窗口的输入框还可以先打下一条草稿。
            window.input.setText("第二句")
            QTest.keyClick(window.input, Qt.Key_Return)
            self.assertEqual(window.input.text(), "第二句")
            self.assertTrue(wait_until(lambda: "答：等一等" in window.history.toPlainText()))
            self.assertTrue(window.send_button.isEnabled())
            self.assertTrue(window.isVisible())

            window.send_button.click()
            self.assertEqual(window.input.text(), "")
            self.assertTrue(wait_until(lambda: "答：第二句" in window.history.toPlainText()))
            history = window.history.toPlainText()
            self.assertIn("等一等", history)
            self.assertIn("答：等一等", history)
            self.assertIn("答：第二句", history)
            self.assertTrue(window.isVisible())
            self.assertTrue(any("答：第二句" == text for _state, text in win.replies))

            # 右键聊天只重新显示已有窗口，不会新建一个或清空对话。
            bridge.ask()
            self.assertIs(bridge.chat_window, window)
            self.assertIn("答：等一等", window.history.toPlainText())
            window.exit_button.click()
            QTest.qWait(10)
            self.assertFalse(window.isVisible())
            self.assertFalse(any("thinking" == state for state, _text in win.replies[-1:]))
            window.deleteLater()
            QTest.qWait(10)


if __name__ == "__main__":
    unittest.main(verbosity=2)
