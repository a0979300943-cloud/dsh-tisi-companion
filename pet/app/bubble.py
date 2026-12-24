"""对话气泡：一个独立的透明小窗口。

为什么单独开窗口？因为主窗口只要够包住角色就行，
气泡浮在外面，不会挡住桌面上的点击（它自己设置了点击穿透）。
"""
from __future__ import annotations

from PySide6.QtCore import QPointF, QRect, QRectF, Qt, QTimer
from PySide6.QtGui import (QColor, QFont, QFontMetrics, QGuiApplication, QPainter,
                           QPainterPath, QPen)
from PySide6.QtWidgets import QWidget

BG = QColor(255, 248, 231, 248)
BORDER = QColor(207, 135, 76, 235)
TEXT = QColor("#3e2c26")
TAIL_H = 12
PAD_X = 14
PAD_Y = 11


class SpeechBubble(QWidget):
    def __init__(self) -> None:
        super().__init__(
            None,
            Qt.FramelessWindowHint
            | Qt.WindowStaysOnTopHint
            | Qt.Tool
            | Qt.WindowTransparentForInput
            | Qt.NoDropShadowWindowHint,
        )
        self.setAttribute(Qt.WA_TranslucentBackground, True)
        self.setAttribute(Qt.WA_ShowWithoutActivating, True)
        self.setAttribute(Qt.WA_TransparentForMouseEvents, True)
        self._text = ""
        self._opacity = 0.0
        self._target = 0.0
        self._font = QFont("Microsoft YaHei UI", 10)

        self._fade = QTimer(self)
        self._fade.setInterval(16)
        self._fade.timeout.connect(self._on_fade)

        self._hide_timer = QTimer(self)
        self._hide_timer.setSingleShot(True)
        self._hide_timer.timeout.connect(self.dismiss)

        self.resize(10, 10)
        self.hide()

    # ---------------- 对外接口 ----------------
    def show_text(self, text: str, anchor: QRect, hold_ms: int = 3200) -> None:
        self._text = text
        fm = QFontMetrics(self._font)
        max_text_w = 216
        bound = fm.boundingRect(QRect(0, 0, max_text_w, 1200),
                                Qt.TextWordWrap | Qt.AlignHCenter, text)
        w = max(96, min(max_text_w, bound.width())) + PAD_X * 2
        h = bound.height() + PAD_Y * 2 + TAIL_H
        self.resize(int(w), int(h))
        self.place_near(anchor)
        self._target = 1.0
        self._fade.start()
        self.show()
        self.raise_()
        self.update()
        self._hide_timer.start(hold_ms)

    def dismiss(self) -> None:
        self._target = 0.0
        self._fade.start()

    def place_near(self, anchor: QRect) -> None:
        screen = QGuiApplication.screenAt(anchor.center()) or QGuiApplication.primaryScreen()
        area = screen.availableGeometry()
        x = anchor.center().x() - self.width() // 2
        y = anchor.top() - self.height() + 34
        if y < area.top() + 4:
            y = anchor.bottom() - 34
        x = max(area.left() + 4, min(x, area.right() - self.width() - 4))
        self.move(int(x), int(y))

    # ---------------- 动画 ----------------
    def _on_fade(self) -> None:
        speed = 0.14 if self._target > self._opacity else 0.2
        if self._opacity < self._target:
            self._opacity = min(self._target, self._opacity + speed)
        else:
            self._opacity = max(self._target, self._opacity - speed)
        self.update()
        if self._opacity <= 0.01 and self._target == 0.0:
            self._fade.stop()
            self.hide()

    # ---------------- 绘制 ----------------
    def paintEvent(self, event) -> None:  # noqa: N802
        if self._opacity <= 0.01:
            return
        p = QPainter(self)
        p.setRenderHint(QPainter.Antialiasing, True)
        p.setOpacity(self._opacity)

        w = float(self.width())
        h = float(self.height())
        body = QRectF(1.0, 1.0, w - 2.0, h - TAIL_H - 2.0)

        path = QPainterPath()
        path.addRoundedRect(body, 12.0, 12.0)
        # 尾巴
        cx = w / 2.0
        tail = QPainterPath()
        tail.moveTo(cx - 8.0, body.bottom() - 1.0)
        tail.lineTo(cx, body.bottom() + TAIL_H - 1.0)
        tail.lineTo(cx + 8.0, body.bottom() - 1.0)
        tail.closeSubpath()
        path = path.united(tail)

        p.setPen(QPen(BORDER, 1.6))
        p.setBrush(BG)
        p.drawPath(path)

        p.setPen(TEXT)
        p.setFont(self._font)
        p.drawText(QRectF(PAD_X, PAD_Y, w - PAD_X * 2, h - PAD_Y * 2 - TAIL_H),
                   Qt.TextWordWrap | Qt.AlignHCenter | Qt.AlignVCenter, self._text)
        p.end()
