#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""独立微信日记记录器（公共版）。

只读微信 4.x 本地数据库，把群聊消息追加到：
    <TISI_DIARY_DATA_DIR>/diary/<YYYY-MM-DD>/<群名>.md

不发消息、不连 DSH、不依赖个人微信桥插件。需要本机已安装
wechatauto-replica（Apache-2.0）和 Windows 微信 4.x；本仓库不打包该依赖。
config.json、diary.log、watermark.json、runner.lock 与日记输出都放在
TISI_DIARY_DATA_DIR（默认是本目录的 data/）里，不要把运行数据提交到公开仓库。
"""

import html
import json
import os
import re
import sys
import threading
import time
import traceback

HERE = os.path.dirname(os.path.abspath(__file__))

DEFAULT_CONFIG = {
    "日记": True,
    "日记目录": "",
    "屏蔽": [
        "微信运动", "微信团队", "微信支付", "服务通知",
        "订阅号消息", "折叠的群聊",
    ],
}


def data_dir():
    """运行数据目录。默认在脚本旁的 data/，可用环境变量改到私有目录。"""
    configured = os.environ.get("TISI_DIARY_DATA_DIR") or os.path.join(HERE, "data")
    return os.path.abspath(os.path.expanduser(configured))


def _data_file(name):
    return os.path.join(data_dir(), name)

_MENTION_ID = re.compile(r"wxid_[0-9a-zA-Z_-]+[:：]?")
_AT_TAG = re.compile(r"@[^\s@]{1,24}\s?")
_TOPIC = re.compile(r"<title>(.*?)</title>", re.S)
_QUOTE = re.compile(r"<refermsg>.*?<content>(.*?)</content>", re.S)

_config_cache = {"path": None, "mtime": None, "value": dict(DEFAULT_CONFIG)}
_config_lock = threading.Lock()
_name_cache = {}
_name_lock = threading.Lock()
_write_lock = threading.Lock()


def log(*parts):
    line = "%s %s" % (
        time.strftime("%Y-%m-%d %H:%M:%S"),
        " ".join(str(x) for x in parts),
    )
    try:
        if sys.stdout is not None:
            print(line, flush=True)
    except Exception:
        pass
    try:
        os.makedirs(data_dir(), exist_ok=True)
        log_path = _data_file("diary.log")
        if os.path.exists(log_path) and os.path.getsize(log_path) > 2 * 1024 * 1024:
            os.replace(log_path, log_path + ".old")
        with open(log_path, "a", encoding="utf-8") as f:
            f.write(line + "\n")
    except Exception:
        pass


def load_config():
    config_path = _data_file("config.json")
    try:
        mtime = os.path.getmtime(config_path)
    except OSError:
        with _config_lock:
            _config_cache.update(path=config_path, mtime=None, value=dict(DEFAULT_CONFIG))
        return dict(DEFAULT_CONFIG)
    with _config_lock:
        if _config_cache["path"] == config_path and _config_cache["mtime"] == mtime:
            return _config_cache["value"]
        try:
            with open(config_path, encoding="utf-8") as f:
                raw = json.load(f)
            cfg = dict(DEFAULT_CONFIG)
            cfg.update(raw if isinstance(raw, dict) else {})
            cfg["屏蔽"] = [
                str(x).strip() for x in (cfg.get("屏蔽") or []) if str(x).strip()
            ]
            _config_cache["value"] = cfg
            _config_cache["mtime"] = mtime
            _config_cache["path"] = config_path
        except Exception as exc:
            log("读取配置失败，继续用旧配置：", repr(exc))
        return _config_cache["value"]


def clean_text(text):
    t = _MENTION_ID.sub("", text or "")
    t = _AT_TAG.sub("", t)
    return " ".join(t.split()).strip()


def diary_dir(cfg):
    custom = os.path.expanduser(str(cfg.get("日记目录") or "").strip())
    if custom:
        return custom if os.path.isabs(custom) else os.path.join(data_dir(), custom)
    return os.path.join(data_dir(), "diary")


def safe_group_name(name):
    safe = re.sub(r'[\\/:*?"<>|\s]+', "_", str(name or "")).strip("_")[:60]
    return safe or "群"


def diary_append(chat, ts, who, content):
    cfg = load_config()
    if not cfg.get("日记", True):
        return
    try:
        ts = float(ts or time.time())
    except (TypeError, ValueError):
        ts = time.time()
    day = time.strftime("%Y-%m-%d", time.localtime(ts))
    path = os.path.join(diary_dir(cfg), day, safe_group_name(chat) + ".md")
    try:
        with _write_lock:
            os.makedirs(os.path.dirname(path), exist_ok=True)
            new = not os.path.exists(path)
            with open(path, "a", encoding="utf-8") as f:
                if new:
                    f.write("# %s · %s\n\n" % (chat, day))
                clock = time.strftime("%H:%M", time.localtime(ts))
                f.write("- %s %s：%s\n" % (clock, who or "某人", content))
    except Exception as exc:
        log("写日记失败：", repr(exc))


def display_group(db, username):
    with _name_lock:
        cached = _name_cache.get(username)
    if cached:
        return cached
    try:
        name = db.group_id_to_name(username) or ""
    except Exception:
        name = ""
    if name:
        with _name_lock:
            _name_cache[username] = name
    return name


def sender_nickname(db, sender):
    key = "u:" + str(sender or "")
    with _name_lock:
        cached = _name_cache.get(key)
    if cached is not None:
        return cached
    try:
        nick = db.get_nickname(sender) or ""
    except Exception:
        nick = ""
    with _name_lock:
        _name_cache[key] = nick
    return nick


def is_blocked(chat, nickname, cid, blocked):
    for item in blocked:
        if item and (item == chat or item == nickname or item == cid):
            return True
    return False


def extract_content(mtype, raw):
    if mtype == "图片":
        return "（发来一张图片）"
    if mtype == "动画表情":
        return "（发来一个表情包）"
    if mtype == "文本":
        return clean_text(raw)
    if mtype == "文件/链接/卡片":
        title = _TOPIC.search(raw or "")
        body = clean_text(html.unescape(title.group(1))) if title else ""
        quoted_match = _QUOTE.search(raw or "")
        if quoted_match:
            quoted = clean_text(html.unescape(quoted_match.group(1)))
            return ("（引用：%s）%s" % (quoted, body) if quoted else body).strip()
        return body
    return None


def make_on_message(db):
    me = getattr(db, "wxid", "") or ""

    def on_message(msg, _listener):
        try:
            username = msg.get("username") or ""
            if not username.endswith("@chatroom"):
                return
            mtype = msg.get("type") or ""
            content = extract_content(mtype, msg.get("content") or "")
            if not content or content.startswith("<"):
                return

            sender = msg.get("sender_username") or msg.get("sender_id") or ""
            if me and sender == me:
                return

            nickname = sender_nickname(db, sender)
            chat = display_group(db, username) or username
            cfg = load_config()
            if is_blocked(chat, nickname, username, cfg.get("屏蔽") or []):
                return
            if not cfg.get("日记", True):
                return

            diary_append(chat, msg.get("create_time"), nickname or "某人", content)
        except Exception:
            log("处理消息出错：", traceback.format_exc(limit=2))

    return on_message


def ensure_single_instance():
    """Windows 上用文件锁保证只有一个记录器在跑。"""
    os.makedirs(data_dir(), exist_ok=True)
    lock_path = _data_file("runner.lock")
    try:
        import msvcrt
    except ImportError:
        return open(lock_path, "a+")
    fp = open(lock_path, "a+")
    try:
        fp.seek(0)
        msvcrt.locking(fp.fileno(), msvcrt.LK_NBLCK, 1)
    except OSError:
        fp.close()
        return None
    return fp


def main():
    lock = ensure_single_instance()
    if lock is None:
        return 0
    if hasattr(sys.stdout, "reconfigure"):
        try:
            sys.stdout.reconfigure(encoding="utf-8", errors="replace")
        except Exception:
            pass

    watermark_path = _data_file("watermark.json")
    log("独立微信日记已启动")
    from wechatauto import WeChatDB
    from wechatauto.db import Listener

    while True:
        try:
            db = WeChatDB()
            info = {}
            try:
                info = db.get_self_info() or {}
            except Exception:
                pass
            log("已连上微信数据库：", info.get("nick_name") or "?")
            listener = Listener(db, interval=1.0, watermark_file=watermark_path)
            listener.add_all(make_on_message(db), discover=True)
            listener.start()
            log("开始监听群消息；日记目录：", diary_dir(load_config()))

            while True:
                time.sleep(30)
                thread = getattr(listener, "_thread", None)
                if thread is None or not thread.is_alive():
                    log("监听线程掉了，重新拉起")
                    try:
                        listener.stop()
                    except Exception:
                        pass
                    listener = Listener(db, interval=1.0, watermark_file=watermark_path)
                    listener.add_all(make_on_message(db), discover=True)
                    listener.start()
        except Exception:
            log("运行出错，30 秒后重试：", traceback.format_exc(limit=3))
            time.sleep(30)


if __name__ == "__main__":
    try:
        sys.exit(main() or 0)
    except KeyboardInterrupt:
        sys.exit(0)
