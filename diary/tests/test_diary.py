import importlib.util
import os
import sys
import tempfile
import time
import unittest
from pathlib import Path


ROOT = Path(__file__).resolve().parents[1]


def load_diary():
    spec = importlib.util.spec_from_file_location("tisi_public_diary", ROOT / "wechat_diary.py")
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class DiaryTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="tisi-diary-py-")
        os.environ["TISI_DIARY_DATA_DIR"] = self.temp.name
        self.mod = load_diary()

    def tearDown(self):
        self.temp.cleanup()

    def test_default_config_and_output_directory_stay_in_data_dir(self):
        cfg = self.mod.load_config()
        self.assertTrue(cfg["日记"])
        self.assertEqual(self.mod.diary_dir(cfg), os.path.join(self.temp.name, "diary"))
        self.assertEqual(len(cfg["屏蔽"]), 6)
        self.assertIn("微信团队", cfg["屏蔽"])

    def test_relative_output_directory_is_resolved_under_data_dir(self):
        cfg = dict(self.mod.DEFAULT_CONFIG, 日记目录="private-diary")
        self.assertEqual(self.mod.diary_dir(cfg), os.path.join(self.temp.name, "private-diary"))

    def test_group_message_is_added_to_a_daily_markdown_file(self):
        stamp = time.mktime((2026, 12, 24, 9, 5, 0, 0, 0, -1))
        self.mod.diary_append("测试群", stamp, "小明", "测试消息")
        path = os.path.join(self.temp.name, "diary", "2026-12-24", "测试群.md")
        text = Path(path).read_text(encoding="utf-8")
        self.assertIn("# 测试群 · 2026-12-24", text)
        self.assertIn("- 09:05 小明：测试消息", text)

    def test_message_extraction_and_blocking(self):
        self.assertEqual(self.mod.extract_content("文本", "wxid_demo 你好"), "你好")
        self.assertEqual(self.mod.extract_content("图片", ""), "（发来一张图片）")
        self.assertEqual(self.mod.extract_content("动画表情", ""), "（发来一个表情包）")
        self.assertIsNone(self.mod.extract_content("语音", ""))
        self.assertTrue(self.mod.is_blocked("微信团队", "", "", self.mod.DEFAULT_CONFIG["屏蔽"]))
        self.assertFalse(self.mod.is_blocked("朋友群", "", "", self.mod.DEFAULT_CONFIG["屏蔽"]))
        self.assertEqual(self.mod.safe_group_name('a/b:c*?"<>|'), "a_b_c")


if __name__ == "__main__":
    unittest.main()
