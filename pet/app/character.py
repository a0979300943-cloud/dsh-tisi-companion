from math import exp, pi, sin
from pathlib import Path
import random
from PySide6.QtGui import QImage, QColor, QPainter, QFont
from PySide6.QtCore import Qt, QRectF

class Character:
    DRAG_FLIP_DISTANCE = 18

    def __init__(self):
        assets = Path(__file__).resolve().parents[1] / 'assets'
        def load(name):
            return QImage(str(assets / name)).scaledToWidth(400, Qt.SmoothTransformation)

        self.open, self.closed = [load(name) for name in ('idle.png', 'blink.png')]
        self.walk = [load(f'walk-{index}.png') for index in range(1, 5)]
        self.drag = load('drag.png')
        if any(image.isNull() for image in (self.open, self.closed, self.drag, *self.walk)):
            raise RuntimeError('缺少蒂西立绘')
        self.facing = -1
        self.drag_flipped = False
        self._drag_travel = 0.0
        self._drag_direction = 0
        self.drag_wobble = 0.0
        self.squash = 0
        self.heart = 0
        self.walk_index = 0
        self.set_state('idle')

    def set_state(self, state):
        self.state, self.t = state, 0
        if state == 'drag':
            self.drag_flipped = False
            self._drag_travel = 0.0
            self._drag_direction = 0
            self.drag_wobble = 0.0
        else:
            self.drag_flipped = False
            self._drag_travel = 0.0
            self._drag_direction = 0
            self.drag_wobble = 0.0
        if state == 'walk':
            self.walk_index = random.randrange(len(self.walk))

    def spawn_heart(self):
        self.heart = 1

    def drag_horizontal(self, dx):
        """Accumulate horizontal travel and mirror after a real direction change."""
        if self.state != 'drag' or dx == 0:
            return
        dx = float(dx)
        self._drag_travel += dx
        self.drag_wobble = min(1.0, self.drag_wobble + abs(dx) / 18.0)
        if abs(self._drag_travel) < self.DRAG_FLIP_DISTANCE:
            return
        direction = 1 if self._drag_travel > 0 else -1
        self._drag_travel = 0.0
        if direction != self._drag_direction:
            self._drag_direction = direction
            # 向右拖时身子落在后面，原画已经向右倾斜，所以用镜像让它甩向左边。
            self.drag_flipped = direction > 0

    def update(self, dt):
        self.t += dt
        self.heart = max(0, self.heart-dt)
        self.squash = max(0, self.squash-1.2*dt)
        if self.state == 'drag':
            self.drag_wobble *= exp(-3.8 * dt)

    def paint(self, p, rect):
        t, state = self.t, self.state
        p.save()
        p.setRenderHint(QPainter.SmoothPixmapTransform)
        p.translate(rect.center().x(), rect.bottom())
        k = min(rect.width()/200, rect.height()/220)
        p.scale(k,k)
        p.save()
        tilt, lift = 0, 0
        if state == 'walk':
            tilt, lift = 4*sin(t*10), 9*abs(sin(t*10))
            p.scale(-self.facing,1)
        elif state == 'happy':
            lift = 21*sin(pi*min(1,t/.6))
        elif state == 'drag':
            tilt, lift = 11 * self.drag_wobble * sin(t*18), 9
            if self.drag_flipped:
                p.scale(-1, 1)
        elif state == 'sleep':
            tilt = -5
        elif state == 'thinking':
            tilt = 4+sin(3*t)
        p.translate(0,-5-lift)
        p.rotate(tilt)
        p.scale(1+self.squash, 1-self.squash+.013*sin(2.7*t))
        closed = state in ('sleep','happy') or t%4.1>3.94
        if state == 'drag':
            image = self.drag
        elif state == 'walk':
            image = self.walk[self.walk_index]
        else:
            image = self.closed if closed else self.open
        p.drawImage(QRectF(-94,-188,188,188), image)
        p.restore()
        font=QFont('Segoe UI'); font.setBold(True); font.setPixelSize(20); p.setFont(font)
        label={'sleep':'z Z','thinking':'·'*(1+int(t*3)%3),'happy':'♥'}.get(state,'')
        if label:
            p.setPen(QColor('#f36764' if state=='happy' else '#f6ac57'))
            p.drawText(QRectF(46,-210+8*self.heart+3*sin(t*4),50,32),Qt.AlignCenter,label)
        p.restore()
