"""读写 config.json：把用户的选择存在用户数据目录里。"""
from __future__ import annotations

import json
import os
import sys

DEFAULTS = {
    "scale": 1.0,          # 1.0 = 100%
    "auto_walk": True,     # 自己散步
    "always_on_top": True, # 窗口置顶
}


def app_dir() -> str:
    """打包成 exe 后 sys.frozen 为真，两种情况下都能找到程序目录。"""
    if getattr(sys, "frozen", False):
        return os.path.dirname(sys.executable)
    return os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def data_dir() -> str:
    """运行数据和插件源码分开，升级插件不会丢掉位置和大小设置。"""
    override = os.environ.get("TISI_PET_DATA_DIR", "").strip()
    if override:
        return os.path.abspath(override)
    base = os.environ.get("LOCALAPPDATA") or os.path.expanduser("~")
    return os.path.join(base, "Tisi", "pet")


def config_path() -> str:
    return os.path.join(data_dir(), "config.json")


def load() -> dict:
    data = dict(DEFAULTS)
    try:
        with open(config_path(), "r", encoding="utf-8") as f:
            data.update(json.load(f))
    except Exception:
        pass
    return data


def save(data: dict) -> None:
    try:
        os.makedirs(data_dir(), exist_ok=True)
        with open(config_path(), "w", encoding="utf-8") as f:
            json.dump(data, f, ensure_ascii=False, indent=2)
    except Exception:
        pass
