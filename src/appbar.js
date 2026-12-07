// Stick Pick — закрепление окна у края экрана.
// На Windows окно регистрируется как «панель рабочего стола» (AppBar, как панель задач):
// система резервирует под него полосу, и развёрнутые окна занимают оставшееся место.
// На других системах окно просто встаёт к краю поверх остальных (для проверки).
const { screen } = require('electron');

const ABM_NEW = 0, ABM_REMOVE = 1, ABM_QUERYPOS = 2, ABM_SETPOS = 3;
const ABN_POSCHANGED = 1, ABN_FULLSCREENAPP = 2;
const ABE = { left: 0, right: 2 };
const CALLBACK_MSG = 0x0400 + 0x5A; // WM_USER + 90

let native = null;
function loadNative() {
  if (native !== null) return native;
  native = false;
  if (process.platform !== 'win32') return native;
  try {
    const koffi = require('koffi');
    const RECT = koffi.struct('SP_RECT', { left: 'int32', top: 'int32', right: 'int32', bottom: 'int32' });
    const APPBARDATA = koffi.struct('SP_APPBARDATA', {
      cbSize: 'uint32', hWnd: 'intptr', uCallbackMessage: 'uint32', uEdge: 'uint32', rc: RECT, lParam: 'intptr',
    });
    const shell32 = koffi.load('shell32.dll');
    const SHAppBarMessage = shell32.func('uintptr_t __stdcall SHAppBarMessage(uint32 dwMessage, _Inout_ SP_APPBARDATA *pData)');
    native = { SHAppBarMessage, size: koffi.sizeof(APPBARDATA) };
  } catch (err) {
    console.error('AppBar недоступен:', err);
  }
  return native;
}

function hwndOf(win) {
  const buf = win.getNativeWindowHandle();
  return buf.length >= 8 ? Number(buf.readBigUInt64LE(0)) : buf.readUInt32LE(0);
}

class AppBar {
  constructor(win, { onFullscreen } = {}) {
    this.win = win;
    this.registered = false;
    this.edge = 'right';
    this.width = 360;
    this.onFullscreen = onFullscreen;
    this.hooked = false;
  }

  get supported() { return !!loadNative(); }

  msg(code, rc = { left: 0, top: 0, right: 0, bottom: 0 }) {
    const n = loadNative();
    const abd = {
      cbSize: n.size, hWnd: hwndOf(this.win), uCallbackMessage: CALLBACK_MSG,
      uEdge: ABE[this.edge], rc, lParam: 0,
    };
    n.SHAppBarMessage(code, abd);
    return abd.rc;
  }

  display() {
    return screen.getDisplayMatching(this.win.getBounds());
  }

  // Встать к краю (и зарезервировать полосу на Windows)
  dock(edge, width) {
    this.edge = edge;
    this.width = width;
    const win = this.win;

    if (this.supported) {
      if (!this.registered) {
        this.msg(ABM_NEW);
        this.registered = true;
        if (!this.hooked) {
          win.hookWindowMessage(CALLBACK_MSG, (wParam, lParam) => {
            const code = wParam.length >= 8 ? Number(wParam.readBigUInt64LE(0)) : wParam.readUInt32LE(0);
            if (code === ABN_POSCHANGED && this.registered) this.place();
            if (code === ABN_FULLSCREENAPP && this.registered) {
              const on = lParam.length >= 8 ? Number(lParam.readBigUInt64LE(0)) : lParam.readUInt32LE(0);
              this.onFullscreen?.(!!on);
            }
          });
          this.hooked = true;
        }
      }
    }
    this.place();
  }

  // Посчитать и занять полосу у края
  place() {
    const win = this.win;
    const disp = this.display();
    const work = disp.workArea;
    const w = Math.round(Math.min(Math.max(this.width, 260), disp.bounds.width * 0.6));

    if (this.supported && this.registered) {
      // AppBar работает в физических пикселях
      const b = screen.dipToScreenRect(win, disp.bounds);
      const wPx = Math.round(w * disp.scaleFactor);
      let rc = { left: b.x, top: b.y, right: b.x + b.width, bottom: b.y + b.height };
      if (this.edge === 'right') rc.left = rc.right - wPx; else rc.right = rc.left + wPx;
      rc = this.msg(ABM_QUERYPOS, rc);
      if (this.edge === 'right') rc.left = rc.right - wPx; else rc.right = rc.left + wPx;
      rc = this.msg(ABM_SETPOS, rc);
      // по вертикали — рабочая область (без панели задач)
      const dip = screen.screenToDipRect(win, { x: rc.left, y: rc.top, width: rc.right - rc.left, height: rc.bottom - rc.top });
      win.setBounds({ x: dip.x, y: work.y, width: dip.width, height: work.height });
    } else {
      const x = this.edge === 'right' ? work.x + work.width - w : work.x;
      win.setBounds({ x, y: work.y, width: w, height: work.height });
    }
  }

  // Во время перетаскивания края двигаем только окно, полосу занимаем по отпусканию
  previewWidth(width) {
    const disp = this.display();
    const work = disp.workArea;
    const w = Math.round(Math.min(Math.max(width, 260), disp.bounds.width * 0.6));
    const cur = this.win.getBounds();
    const right = cur.x + cur.width;
    const x = this.edge === 'right' ? right - w : cur.x;
    this.win.setBounds({ x, y: work.y, width: w, height: work.height });
    return w;
  }

  release() {
    if (this.supported && this.registered) {
      try { this.msg(ABM_REMOVE); } catch (err) { console.error(err); }
    }
    this.registered = false;
  }
}

module.exports = { AppBar };
