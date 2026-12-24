"""程序入口：创建托盘图标 + 桌宠窗口。

运行方式：由 DSH 的蒂西桌面插件启动，也可以自行用安装了 PySide6 的 pythonw 运行。
"""
from __future__ import annotations

import os
import sys

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))

from PySide6.QtCore import QRectF, Qt, QTimer, QLockFile
from PySide6.QtGui import QIcon, QPainter, QPixmap
from PySide6.QtWidgets import QApplication, QMenu, QSystemTrayIcon

from character import Character
from bridge import Bridge
from config import data_dir
from pet_window import MENU_QSS, PetWindow


def make_icon(size: int = 64) -> QIcon:
    """把角色直接画成托盘图标，不用额外的图片资源。"""
    pm = QPixmap(size, size)
    pm.fill(Qt.transparent)
    p = QPainter(pm)
    Character().paint(p, QRectF(0.0, 0.0, float(size), float(size)))
    p.end()
    return QIcon(pm)


def main() -> int:
    app = QApplication(sys.argv)
    app.setApplicationName("Tisi")
    app.setQuitOnLastWindowClosed(False)
    os.makedirs(data_dir(), exist_ok=True)
    lock = QLockFile(os.path.join(data_dir(), 'tisi.lock'))
    lock.setStaleLockTime(0)
    if not lock.tryLock(0):
        return 0

    win = PetWindow()
    win.chat = Bridge(win)
    if not win.chat.ready:
        return 1
    win.show()

    tray = QSystemTrayIcon(make_icon(), app)
    tray.setToolTip("蒂西 · 左键拖动 / 右键菜单")

    menu = QMenu()
    menu.setStyleSheet(MENU_QSS)

    def toggle_visible() -> None:
        if win.isVisible():
            win.hide()
        else:
            win.show()
            win.raise_()

    act_toggle = menu.addAction("显示 / 隐藏")
    act_toggle.triggered.connect(toggle_visible)
    act_talk = menu.addAction("说句话")
    act_talk.triggered.connect(lambda: win.say_random())
    act_center = menu.addAction("回到屏幕中央")
    act_center.triggered.connect(lambda: win.recenter())
    menu.addSeparator()
    act_quit = menu.addAction("退出")
    act_quit.triggered.connect(app.quit)

    tray.setContextMenu(menu)

    def on_activated(reason) -> None:
        if reason in (QSystemTrayIcon.Trigger, QSystemTrayIcon.DoubleClick):
            toggle_visible()

    tray.activated.connect(on_activated)
    tray.show()

    app.aboutToQuit.connect(win._save_position)
    win._say("借我一个角落待会儿。")
    return app.exec()


if __name__ == "__main__":
    raise SystemExit(main())
