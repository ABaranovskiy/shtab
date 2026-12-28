'use strict';
// Оверлей: прозрачное окно поверх игр с теми, кто говорит. Нажатия проходят сквозь него.
// Показываем, только когда есть что показать: постоянно висящее окно может мешать игре.
const { BrowserWindow, screen } = require('electron');
const path = require('path');

const WIDTH = 280, HEIGHT = 380;
const NOTE_MS = 2500;

class Overlay {
  // settings — данные настроек (overlay, overlayPos); hidden() — true, если главное окно и так перед глазами.
  constructor({ url, settings, hidden }) {
    Object.assign(this, { url, settings, hidden });
    this.state = { names: [], warn: false };
    this.note = '';
  }

  set(state) {
    this.state = { names: (state?.names || []).map(String).slice(0, 10), warn: !!state?.warn };
    this.update();
  }

  // Короткая надпись: где оверлей и что он включён.
  notify(text) {
    clearTimeout(this.noteTimer);
    this.note = text;
    this.noteTimer = setTimeout(() => { this.note = ''; this.update(); }, NOTE_MS);
    this.update();
  }

  get wanted() {
    if (!this.settings.overlay) return false;
    return !!this.note || (!this.hidden() && (this.state.warn || this.state.names.length > 0));
  }

  update() {
    if (this.stopped) return undefined;
    if (!this.settings.overlay) return this.close();
    if (!this.wanted) { if (this.ready && this.win.isVisible()) this.win.hide(); return undefined; }
    if (!this.win) return this._create();
    if (!this.ready) return undefined;
    this.win.webContents.send('state', { ...this.state, note: this.note, pos: this.settings.overlayPos });
    if (!this.win.isVisible()) {
      this.win.showInactive();
      this.win.setAlwaysOnTop(true, 'screen-saver'); // игра могла оказаться выше
    }
    this._place();
    return undefined;
  }

  _place() {
    const { x, y, width, height } = screen.getPrimaryDisplay().workArea;
    const pos = this.settings.overlayPos;
    this.win.setBounds({
      x: pos.endsWith('r') ? x + width - WIDTH : x,
      y: pos.startsWith('b') ? y + height - HEIGHT : y,
      width: WIDTH, height: HEIGHT,
    });
  }

  _create() {
    const win = new BrowserWindow({
      width: WIDTH, height: HEIGHT, show: false, title: 'Оверлей Штаба',
      transparent: true, frame: false, resizable: false, hasShadow: false, focusable: false, skipTaskbar: true, alwaysOnTop: true,
      webPreferences: { preload: path.join(__dirname, 'overlay-preload.js'), backgroundThrottling: false },
    });
    this.win = win;
    this.ready = false;
    win.setIgnoreMouseEvents(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    win.webContents.on('did-finish-load', () => { if (this.win === win) { this.ready = true; this.update(); } });
    win.on('closed', () => { if (this.win === win) { this.win = null; this.ready = false; } });
    win.loadURL(this.url);
  }

  // Чтобы не предлагать оверлей в списке окон для показа.
  get sourceId() { return this.win?.getMediaSourceId(); }

  // Программа закрывается: больше не показываем.
  stop() {
    this.stopped = true;
    clearTimeout(this.noteTimer);
    this.close();
  }

  close() {
    const w = this.win;
    this.win = null;
    this.ready = false;
    w?.destroy();
  }
}

module.exports = { Overlay };
