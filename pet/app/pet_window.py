"""桌宠主窗口：透明无边框、可拖动、会自己走动。

结构：
  PetWindow  —— 透明窗口 + 物理（下落/走路）+ 交互（拖拽/点击/菜单）
  Character  —— 只管长什么样、现在是什么状态
  SpeechBubble —— 独立的对话气泡窗口
"""
from __future__ import annotations

import random
import time

from PySide6.QtCore import QPoint, QRectF, QSize, Qt, QTimer
from PySide6.QtGui import QActionGroup, QColor, QGuiApplication, QPainter
from PySide6.QtWidgets import QMenu, QWidget

from bubble import SpeechBubble
from character import Character
from config import save as save_config

TALK_LINES = [
    "关东煮还热着。分你一串？",
    "等会儿听首老歌吧。你挑。",
    "我就靠在这儿，不挡你写作业。",
    "突然想看公路片了。最好是一路开进山里的那种。",
]
PET_LINES = ["嗯？叫我啊。", "别压我呆毛，刚翘起来的。", "小心，汤要洒了。"]
WAKE_LINES = ["没睡，闭眼听歌呢。", "嗯……我在。"]

MENU_QSS = """
QMenu {
    background: #FFFFFF;
    border: 1px solid #D8E9E4;
    border-radius: 10px;
    padding: 6px;
    font-family: "Microsoft YaHei UI";
    font-size: 13px;
    color: #3D3752;
}
QMenu::item { padding: 6px 26px 6px 18px; border-radius: 6px; }
QMenu::item:selected { background: #E8F7F2; }
QMenu::separator { height: 1px; background: #EDEDED; margin: 4px 8px; }
QMenu::indicator { width: 12px; height: 12px; }
"""


class PetWindow(QWidget):
    BASE_W = 200
    BASE_H = 220

    def __init__(self) -> None:
        super().__init__(
            None,
            Qt.FramelessWindowHint
            | Qt.WindowStaysOnTopHint
            | Qt.Tool
            | Qt.NoDropShadowWindowHint,
        )
        self.setAttribute(Qt.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WA_ShowWithoutActivating, True)
        self.setMouseTracking(True)
        self.setWindowTitle("蒂西")

        from config import load as load_config
        self.cfg = load_config()
        self.setWindowFlag(Qt.WindowStaysOnTopHint, self.cfg['always_on_top'])
        self.pet = Character()
        self.bubble = SpeechBubble()

        self._dragging = False
        self._drag_origin = QPoint()
        self._press_pos = QPoint()
        self._drag_last_x = 0
        self._moved = False
        self._vy = 0.0
        self._walk_target: int | None = None
        self._walk_speed = 74.0
        self._last_interact = time.time()
        self._last = time.perf_counter()

        self._apply_size()

        self._menu = self._build_menu()

        self._tick = QTimer(self)
        self._tick.setInterval(32)
        self._tick.timeout.connect(self._on_tick)
        self._tick.start()

        self._behave = QTimer(self)
        self._behave.setInterval(2200)
        self._behave.timeout.connect(self._on_behavior)
        self._behave.start()

        self._restore_position()

    # ---------------- 尺寸与位置 ----------------
    def _apply_size(self) -> None:
        s = float(self.cfg.get("scale", 1.0))
        self.setFixedSize(QSize(int(self.BASE_W * s), int(self.BASE_H * s)))

    def _screen(self):
        scr = QGuiApplication.screenAt(self.geometry().center())
        return scr or QGuiApplication.primaryScreen()

    def _ground_y(self) -> int:
        area = self._screen().availableGeometry()
        return area.bottom() - self.height() + 1

    def _restore_position(self) -> None:
        area = self._screen().availableGeometry()
        x = self.cfg.get("x")
        y = self.cfg.get("y")
        if not isinstance(x, int) or not isinstance(y, int):
            x = area.center().x() - self.width() // 2
            y = self._ground_y()
        x = max(area.left() - 30, min(x, area.right() - self.width() + 30))
        y = max(area.top(), min(y, self._ground_y()))
        self.move(int(x), int(y))

    def _save_position(self) -> None:
        self.cfg["x"] = int(self.x())
        self.cfg["y"] = int(self.y())
        save_config(self.cfg)

    # ---------------- 每帧 ----------------
    def _on_tick(self) -> None:
        now = time.perf_counter()
        dt = min(0.05, now - self._last)
        self._last = now
        self.pet.update(dt)
        if not self._dragging:
            self._step_motion(dt)
        if self.bubble.isVisible():
            self.bubble.place_near(self.frameGeometry())
        self.update()

    def _step_motion(self, dt: float) -> None:
        ground = self._ground_y()

        # 落地/下落
        if self.y() > ground:
            self.move(self.x(),ground)
        if self.y() < ground or self._vy < 0:
            self._vy += 2200.0 * dt
            ny = self.y() + self._vy * dt
            if ny >= ground:
                ny = ground
                if self._vy > 300:
                    self._vy = -self._vy * 0.32
                    self.pet.squash = 0.16
                else:
                    self._vy = 0.0
                    if self.pet.state in ("drag", "happy"):
                        self.pet.set_state("idle")
            self.move(int(self.x()), int(ny))
            return

        # 散步
        if self.pet.state == "walk" and self._walk_target is not None:
            dx = self._walk_target - self.x()
            if abs(dx) <= self._walk_speed * dt + 2:
                self.move(int(self._walk_target), self.y())
                self._walk_target = None
                self.pet.set_state("idle")
            else:
                self.pet.facing = 1 if dx > 0 else -1
                self.move(int(self.x() + self.pet.facing * self._walk_speed * dt), self.y())

    # ---------------- 随机行为 ----------------
    def _on_behavior(self) -> None:
        if self._dragging or self._walk_target is not None:
            return
        if self.pet.state == "sleep":
            return
        idle_for = time.time() - self._last_interact
        if idle_for > 90 and self.pet.state == "idle":
            self.sleep()
            return
        if self.pet.state != "idle":
            return
        r = random.random()
        if self.cfg.get("auto_walk", True) and r < 0.14:
            self.start_walk()

    def start_walk(self) -> None:
        self.wake()
        area = self._screen().availableGeometry()
        lo = area.left() - 20
        hi = area.right() - self.width() + 20
        delta = random.choice((-1, 1)) * random.randint(120, 420)
        target = max(lo, min(hi, self.x() + delta))
        if abs(target - self.x()) < 60:
            target = max(lo, min(hi, self.x() - delta))
        self._walk_target = int(target)
        self.pet.set_state("walk")
        self._last_interact = time.time()

    def sleep(self) -> None:
        self._walk_target = None
        self.pet.set_state("sleep")

    def wake(self) -> None:
        if self.pet.state == "sleep":
            self.pet.set_state("idle")
            self._say(random.choice(WAKE_LINES), 1800)
        self._last_interact = time.time()

    # ---------------- 对话 ----------------
    def _say(self, text: str, hold_ms: int = 3200) -> None:
        if self.isVisible():
            self.bubble.show_text(text, self.frameGeometry(), hold_ms)

    def receive(self, text, state='idle'):
        self._walk_target = None
        self._last_interact = time.time()
        if state == 'walk':
            self.start_walk()
        else:
            self.pet.set_state(state)
            if state == 'happy':
                self.pet.spawn_heart()
                QTimer.singleShot(900, self._back_to_idle)
        if text:
            self._say(text, max(4000,len(text)*200))

    def hideEvent(self, event):
        self.bubble.hide()
        super().hideEvent(event)

    def say_random(self) -> None:
        self._say(random.choice(TALK_LINES))

    def recenter(self) -> None:
        area = self._screen().availableGeometry()
        self._vy = 0.0
        self.move(area.center().x() - self.width() // 2, self._ground_y())

    def react(self, kind: str = 'pat') -> None:
        self._walk_target = None
        self._last_interact = time.time()
        self.pet.set_state("happy")
        self.pet.spawn_heart()
        # 等回复时仍照原来的方式即时反应，不额外显示占位的思考气泡。
        self._say(random.choice(PET_LINES), 2000)
        bridge = getattr(self, "chat", None)
        if bridge is not None and bridge.ready:
            bridge.interact(kind)
        QTimer.singleShot(900, self._back_to_idle)

    def pat_fallback(self, count: int = 1) -> None:
        self.pet.set_state("idle")
        line = random.choice(PET_LINES)
        self._say(line, max(2000, len(line) * 220))

    def _back_to_idle(self) -> None:
        if self.pet.state == "happy":
            self.pet.set_state("idle")

    # ---------------- 鼠标交互 ----------------
    def mousePressEvent(self, e) -> None:  # noqa: N802
        if e.button() == Qt.LeftButton:
            self.wake()
            self._dragging = True
            self._moved = False
            self._press_pos = e.globalPosition().toPoint()
            self._drag_last_x = self._press_pos.x()
            self._drag_origin = self._press_pos - self.pos()
            self._walk_target = None
            self.pet.set_state("drag")
            e.accept()

    def mouseMoveEvent(self, e) -> None:  # noqa: N802
        if self._dragging:
            pos = e.globalPosition().toPoint()
            dx = pos.x() - self._drag_last_x
            self._drag_last_x = pos.x()
            self.pet.drag_horizontal(dx)
            if (pos - self._press_pos).manhattanLength() > 4:
                self._moved = True
            self.move(pos - self._drag_origin)
            self._vy = 0.0
            e.accept()

    def mouseReleaseEvent(self, e) -> None:  # noqa: N802
        if e.button() == Qt.LeftButton and self._dragging:
            self._dragging = False
            self.pet.set_state("idle")
            if not self._moved:
                self.react()
            else:
                self._save_position()
            e.accept()

    def mouseDoubleClickEvent(self, e) -> None:  # noqa: N802
        if e.button() == Qt.LeftButton:
            self.react()
            e.accept()

    def contextMenuEvent(self, e) -> None:  # noqa: N802
        self._last_interact = time.time()
        self._sync_menu()
        self._menu.popup(e.globalPos())

    # ---------------- 右键菜单 ----------------
    def _build_menu(self) -> QMenu:
        menu = QMenu(self)
        menu.setStyleSheet(MENU_QSS)

        menu.addAction('和蒂西聊天…', lambda: self.chat.ask())
        act_talk = menu.addAction("随口一句（本地）")
        act_talk.triggered.connect(lambda: self._say(random.choice(TALK_LINES)))
        act_pet = menu.addAction("摸摸头")
        act_pet.triggered.connect(lambda _checked=False: self.react('pat'))
        menu.addSeparator()

        act_walk = menu.addAction("散散步")
        act_walk.triggered.connect(self.start_walk)
        act_sleep = menu.addAction("去睡觉")
        act_sleep.triggered.connect(self.sleep)
        act_wake = menu.addAction("叫醒蒂西")
        act_wake.triggered.connect(self.wake)
        menu.addSeparator()

        self.act_top = menu.addAction("窗口置顶")
        self.act_top.setCheckable(True)
        self.act_top.triggered.connect(self._toggle_top)

        self.act_walk_auto = menu.addAction("自动散步")
        self.act_walk_auto.setCheckable(True)
        self.act_walk_auto.triggered.connect(self._toggle_auto_walk)

        size_menu = menu.addMenu("大小")
        group = QActionGroup(size_menu)
        group.setExclusive(True)
        for label, s in (("100%", 1.0), ("125%", 1.25), ("150%", 1.5)):
            act = size_menu.addAction(label)
            act.setCheckable(True)
            act.setData(s)
            act.triggered.connect(lambda _checked=False, s=s: self.set_scale(s))
            group.addAction(act)
            if abs(float(self.cfg.get("scale", 1.0)) - s) < 0.01:
                act.setChecked(True)

        menu.addSeparator()
        act_quit = menu.addAction("退出")
        act_quit.triggered.connect(lambda: QGuiApplication.instance().quit())
        return menu

    def _sync_menu(self) -> None:
        self.act_top.setChecked(bool(self.cfg.get("always_on_top", True)))
        self.act_walk_auto.setChecked(bool(self.cfg.get("auto_walk", True)))

    def _toggle_top(self, checked: bool) -> None:
        self.cfg["always_on_top"] = checked
        flags = self.windowFlags()
        if checked:
            flags |= Qt.WindowStaysOnTopHint
        else:
            flags &= ~Qt.WindowStaysOnTopHint
        self.setWindowFlags(flags)
        self.show()
        save_config(self.cfg)

    def _toggle_auto_walk(self, checked: bool) -> None:
        self.cfg["auto_walk"] = checked
        save_config(self.cfg)

    def set_scale(self, s: float) -> None:
        bottom = self.geometry().bottom()
        self.cfg["scale"] = s
        self._apply_size()
        self.move(self.x(), bottom - self.height() + 1)
        save_config(self.cfg)

    # ---------------- 绘制 ----------------
    def paintEvent(self, event) -> None:  # noqa: N802
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing, True)
        self.pet.paint(p, QRectF(self.rect()))
        p.end()
