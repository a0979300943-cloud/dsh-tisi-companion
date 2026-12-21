"""User-local Qt IPC for speech and motion, plus the loopback DSH chat link."""
import json, sys, os
from pathlib import Path
from PySide6.QtCore import QCoreApplication, QTimer, QUrl
from PySide6.QtNetwork import QLocalServer, QLocalSocket
from PySide6.QtNetwork import QNetworkAccessManager, QNetworkRequest

from chat_window import ChatWindow, MAX_MESSAGE_CHARS

NAME = os.environ.get('TISI_PET_IPC', 'TisiBody_v1')
STATES = ('idle','walk','sleep','happy','thinking')
MAX_CHAT_CHARS = MAX_MESSAGE_CHARS
MAX_VISIBLE_CHARS = 320
DEFAULT_ENDPOINT = Path(os.environ.get('TISI_CHAT_ENDPOINT') or Path(os.environ.get('LOCALAPPDATA') or Path.home()) / 'Tisi' / 'pet' / 'runtime' / 'chat.json')

def send(state, text):
    if state not in STATES or len(text)>120:
        raise ValueError('动作不支持或超过120字')
    sock=QLocalSocket()
    sock.connectToServer(NAME)
    if not sock.waitForConnected(1000):
        return False
    sock.write(json.dumps([state,text],ensure_ascii=False).encode()+b'\n')
    sock.flush()
    return sock.waitForReadyRead(2000) and bytes(sock.readAll())==b'ok'

class Bridge:
    def __init__(self,win,name=NAME,endpoint_file=None):
        self.win=win
        self.server=QLocalServer(win)
        self.server.setSocketOptions(QLocalServer.UserAccessOption)
        self.server.newConnection.connect(self.accept)
        self.ready=self.server.listen(name)
        self.endpoint_file=Path(endpoint_file or os.environ.get('TISI_CHAT_ENDPOINT') or DEFAULT_ENDPOINT)
        self.network=QNetworkAccessManager(win)
        self.reply=None
        self.chat_window=None
        self.timeout=QTimer(win)
        self.timeout.setSingleShot(True)
        self.timeout.timeout.connect(self._timeout_chat)

    def accept(self):
        sock=self.server.nextPendingConnection()
        sock.setReadBufferSize(2049)
        def read():
            if sock.bytesAvailable()>2048:
                sock.abort(); return
            if not sock.canReadLine(): return
            try:
                state,text=json.loads(bytes(sock.readLine()))
                if state in STATES and isinstance(text,str) and len(text)<=120 and self.win.isVisible():
                    self.win.receive(text,state)
                    sock.write(b'ok')
            except (ValueError,TypeError,RecursionError):
                pass
            sock.disconnectFromServer()
        sock.disconnected.connect(sock.deleteLater)
        sock.readyRead.connect(read)
        QTimer.singleShot(3000,sock,sock.abort)
        read()

    def ask(self):
        if self.chat_window is None:
            self.chat_window=ChatWindow(self.win,max_chars=MAX_CHAT_CHARS)
            self.chat_window.submitted.connect(self.start)
        self.chat_window.open_chat()

    def start(self,text):
        text=text.strip()
        if not text: return False
        if len(text)>MAX_CHAT_CHARS:
            self._fail_chat('这句太长了，分两条说。'); return False
        if self.reply is not None:
            self.win._say('还在等上一条回复。'); return False
        try:
            endpoint=json.loads(self.endpoint_file.read_text(encoding='utf8'))
            port=endpoint['port']; token=endpoint['token']
            if endpoint.get('host')!='127.0.0.1' or not isinstance(port,int) or not 1<=port<=65535 or not isinstance(token,str) or len(token)<32:
                raise ValueError('bad endpoint')
        except (OSError, ValueError, KeyError, TypeError):
            self._fail_chat('还没连上后台，等 DSH 的蒂西插件加载好再试。'); return False
        request=QNetworkRequest(QUrl(f'http://127.0.0.1:{port}/chat'))
        request.setRawHeader(b'Authorization',f'Bearer {token}'.encode('ascii'))
        request.setHeader(QNetworkRequest.ContentTypeHeader,'application/json')
        request.setRawHeader(b'Cache-Control',b'no-store')
        data=json.dumps({'text':text},ensure_ascii=False).encode('utf8')
        self.win.receive('','thinking')
        self.reply=self.network.post(request,data)
        self.timeout.start(195000)
        self.reply.finished.connect(self._finish_chat)
        return True

    def _timeout_chat(self):
        reply=self.reply
        self.reply=None
        if reply is not None:
            self._fail_chat('等太久了，这条没等到回复。再问一次？')
            reply.abort()
            reply.deleteLater()

    def _fail_chat(self,message):
        if self.chat_window is not None:
            self.chat_window.add_message('error',message)
            self.chat_window.set_waiting(False)
        self._show_chat_text(message,'idle')

    def _show_chat_text(self,text,state):
        if len(text)>MAX_VISIBLE_CHARS:
            text=text[:MAX_VISIBLE_CHARS].rstrip()+'…'
        self.win.receive(text,state)

    def _finish_chat(self):
        reply=self.reply
        if reply is None: return
        self.reply=None
        self.timeout.stop()
        raw=bytes(reply.readAll())
        reply.deleteLater()
        try:
            result=json.loads(raw.decode('utf8'))
        except (UnicodeDecodeError, ValueError):
            result=None
        if isinstance(result,dict) and result.get('ok') is True and isinstance(result.get('text'),str) and result['text'].strip():
            answer=result['text'].strip()
            if self.chat_window is not None:
                self.chat_window.add_message('reply',answer)
                self.chat_window.set_waiting(False)
            self._show_chat_text(answer,'idle')
        elif isinstance(result,dict) and isinstance(result.get('error'),str) and result['error']:
            self._fail_chat('没聊成：'+result['error'])
        else:
            self._fail_chat('聊天没连上，后台可能正在重载。等会儿再试，桌面动作还能用。')

if __name__=='__main__':
    app=QCoreApplication(sys.argv)
    if not send(sys.argv[1], ' '.join(sys.argv[2:])):
        sys.exit('蒂西未启动、已隐藏或未确认')
    print('OK')
