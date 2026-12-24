"""可反复聊天的桌宠窗口：保留对话，等回复时还能先打下一条草稿。"""
from __future__ import annotations

import html

from PySide6.QtCore import Qt, Signal
from PySide6.QtGui import QGuiApplication
from PySide6.QtWidgets import (
    QHBoxLayout,
    QLabel,
    QLineEdit,
    QPushButton,
    QTextBrowser,
    QVBoxLayout,
    QWidget,
)

MAX_MESSAGE_CHARS = 2000
DEFAULT_HINT = "Enter 发送 · 回复会留在这里，可以接着聊"

CHAT_QSS = """
QWidget#chatWindow { background: #FFF9EE; }
QLabel#chatTitle { color: #3E2C26; font-family: "Microsoft YaHei UI"; font-size: 20px; font-weight: 600; }
QTextBrowser#chatHistory {
    background: #FFFDF8; color: #3E2C26; border: 1px solid #E6D6BC; border-radius: 12px;
    padding: 10px; font-family: "Microsoft YaHei UI"; font-size: 14px;
    selection-background-color: #F4D9B9; selection-color: #3E2C26;
}
QLineEdit#chatInput {
    background: #FFFFFF; color: #3E2C26; border: 1px solid #D8C6A8; border-radius: 9px;
    padding: 9px 11px; font-family: "Microsoft YaHei UI"; font-size: 14px;
}
QLineEdit#chatInput:focus { border: 1px solid #409B8D; }
QLabel#chatStatus { color: #8A7464; font-family: "Microsoft YaHei UI"; font-size: 12px; }
QPushButton {
    font-family: "Microsoft YaHei UI"; font-size: 13px; border-radius: 9px;
    padding: 8px 15px; min-height: 18px;
}
QPushButton#sendButton { background: #2F9D8D; color: white; border: 1px solid #2F9D8D; }
QPushButton#sendButton:hover { background: #27887A; }
QPushButton#sendButton:disabled { background: #CEDDD8; color: #F7FBFA; border-color: #CEDDD8; }
QPushButton#exitButton { background: #F5E9D8; color: #725440; border: 1px solid #E1CDB1; }
QPushButton#exitButton:hover { background: #EFE0CB; }
"""


class ChatWindow(QWidget):
    """会话窗口由 Bridge 持有；关窗只是隐藏，再次打开仍看得到之前的记录。"""

    submitted = Signal(str)

    def __init__(self, parent: QWidget | None = None, max_chars: int = MAX_MESSAGE_CHARS) -> None:
        super().__init__(parent, Qt.Window)
        self.setObjectName("chatWindow")
        self.setWindowTitle("和蒂西聊天")
        self.setAttribute(Qt.WA_StyledBackground, True)
        self.setStyleSheet(CHAT_QSS)
        self.setMinimumSize(360, 360)
        self.resize(480, 560)
        self._waiting = False
        self._placed = False

        layout = QVBoxLayout(self)
        layout.setContentsMargins(18, 14, 18, 16)
        layout.setSpacing(9)

        heading = QHBoxLayout()
        title = QLabel("蒂西")
        title.setObjectName("chatTitle")
        heading.addWidget(title)
        heading.addStretch(1)
        layout.addLayout(heading)

        self.history = QTextBrowser()
        self.history.setObjectName("chatHistory")
        self.history.setReadOnly(True)
        self.history.setOpenLinks(False)
        self.history.setOpenExternalLinks(False)
        self.history.setFocusPolicy(Qt.NoFocus)
        layout.addWidget(self.history, 1)

        composer = QHBoxLayout()
        composer.setSpacing(8)
        self.input = QLineEdit()
        self.input.setObjectName("chatInput")
        self.input.setPlaceholderText("跟蒂西说点什么…")
        self.input.setMaxLength(max_chars)
        self.input.setClearButtonEnabled(True)
        self.input.returnPressed.connect(self._submit)
        self.send_button = QPushButton("发送")
        self.send_button.setObjectName("sendButton")
        self.send_button.setDefault(True)
        self.send_button.clicked.connect(self._submit)
        composer.addWidget(self.input, 1)
        composer.addWidget(self.send_button)
        layout.addLayout(composer)

        footer = QHBoxLayout()
        self.status = QLabel(DEFAULT_HINT)
        self.status.setObjectName("chatStatus")
        self.exit_button = QPushButton("退出聊天")
        self.exit_button.setObjectName("exitButton")
        self.exit_button.clicked.connect(self.close)
        footer.addWidget(self.status, 1)
        footer.addWidget(self.exit_button)
        layout.addLayout(footer)

    def open_chat(self) -> None:
        if not self._placed and isinstance(self.parentWidget(), QWidget):
            anchor = self.parentWidget().frameGeometry()
            screen = QGuiApplication.screenAt(anchor.center()) or QGuiApplication.primaryScreen()
            if screen is not None:
                area = screen.availableGeometry()
                x = anchor.right() - self.width() + 40
                y = anchor.top() - self.height() + 100
                x = max(area.left() + 16, min(x, area.right() - self.width() - 16))
                y = max(area.top() + 24, min(y, area.bottom() - self.height() - 16))
                self.move(int(x), int(y))
            self._placed = True
        self.show()
        self.raise_()
        self.activateWindow()
        self.input.setFocus()

    def _submit(self) -> None:
        text = self.input.text().strip()
        if not text:
            self.input.setFocus()
            return
        if self._waiting:
            # 不清空草稿；等这条回复回来，直接再按一次 Enter 就能发。
            self.status.setText("上一条还在想，等它回来再发下一句。草稿给你留着。")
            self.input.setFocus()
            return
        self.input.clear()
        self.add_message("user", text)
        self.set_waiting(True)
        self.submitted.emit(text)

    def set_waiting(self, waiting: bool) -> None:
        self._waiting = bool(waiting)
        self.send_button.setEnabled(not self._waiting)
        if self._waiting:
            self.status.setText("蒂西正在想… 下一句可以先打在框里。")
        else:
            self.status.setText(DEFAULT_HINT)
            if self.isVisible():
                self.input.setFocus()

    def add_message(self, role: str, text: str) -> None:
        label, color = {
            "user": ("你", "#9A5A2E"),
            "reply": ("蒂西", "#237B70"),
            "error": ("没送到", "#B24747"),
            "notice": ("小提示", "#8A7464"),
        }.get(role, ("蒂西", "#3E2C26"))
        safe = html.escape(str(text)).replace("\n", "<br>")
        # 历史窗口不截字；320 字上限只管桌宠旁边的短气泡。
        self.history.append(
            f'<p style="margin: 0 0 14px 0; color: {color};">'
            f'<span style="font-size: 12px; font-weight: 600;">{label}</span><br>'
            f'<span style="font-size: 14px;">{safe}</span></p>'
        )
        scrollbar = self.history.verticalScrollBar()
        scrollbar.setValue(scrollbar.maximum())

    def closeEvent(self, event) -> None:  # noqa: N802
        # 关闭按钮和“退出聊天”都只收起窗口，不退出桌宠，也不丢对话。
        event.ignore()
        self.hide()
