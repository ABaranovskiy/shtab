'use strict';
// Глобальные клавиши через uiohook: globalShortcut в Electron не сообщает об отпускании (нужно для PTT).
// Хук включён только пока есть назначенные клавиши или идёт запись новой.
const { uIOhook, UiohookKey } = require('uiohook-napi');

const NAMES = new Map(Object.entries(UiohookKey).map(([k, v]) => [v, k]));
const RU = { Space: 'Пробел', Backquote: '` (Ё)', Ctrl: 'Ctrl', CtrlRight: 'Правый Ctrl', Shift: 'Shift', ShiftRight: 'Правый Shift', Alt: 'Alt', AltRight: 'Правый Alt' };
const MODS = new Set(['Ctrl', 'CtrlRight', 'Alt', 'AltRight', 'Shift', 'ShiftRight', 'Meta', 'MetaRight'].map((k) => UiohookKey[k]));
const keyName = (c) => { const n = NAMES.get(c); return RU[n] || n || `Клавиша ${c}`; };
const mouseName = (b) => (b === 3 ? 'Мышь: колесо' : `Мышь ${b}`);

const isMod = (b) => b.type === 'key' && MODS.has(b.code);

function label(b) {
  if (!b) return '';
  const mods = isMod(b) ? [] : [b.ctrl && 'Ctrl', b.alt && 'Alt', b.shift && 'Shift'].filter(Boolean);
  return [...mods, b.type === 'mouse' ? mouseName(b.code) : keyName(b.code)].join(' + ');
}

class Hotkeys {
  constructor(onAction) {
    this.onAction = onAction; // (action, isDown)
    this.bindings = {};
    this.held = new Set();
    this.running = false;
    this.capture = null;
    uIOhook.on('keydown', (e) => this._down('key', e.keycode, e));
    uIOhook.on('keyup', (e) => this._up('key', e.keycode, e));
    uIOhook.on('mousedown', (e) => this._down('mouse', e.button, e));
    uIOhook.on('mouseup', (e) => this._up('mouse', e.button, e));
  }

  set(bindings) {
    if (this.held.has('ptt')) this.onAction('ptt', false);
    this.held.clear();
    this.bindings = bindings;
    this._sync();
  }

  _sync() {
    const need = !!this.capture || Object.values(this.bindings).some(Boolean);
    if (need === this.running) return;
    this.running = need;
    if (need) uIOhook.start(); else uIOhook.stop();
  }

  // Ждёт следующее нажатие. single — одна клавиша без модификаторов (PTT). null = отмена (Esc).
  record(single) {
    this.capture?.resolve(null);
    return new Promise((res) => {
      const done = (b) => {
        clearTimeout(timer);
        this.capture = null;
        this._sync();
        res(b && { ...b, label: label(b) });
      };
      const timer = setTimeout(() => done(null), 10000);
      this.capture = { single, resolve: done };
      this._sync();
    });
  }

  _down(type, code, e) {
    if (type === 'mouse' && code < 3) return; // левую и правую кнопки не назначаем
    if (this.capture) {
      if (type === 'key' && code === UiohookKey.Escape) return this.capture.resolve(null);
      if (this.capture.single) return this.capture.resolve({ type, code });
      if (type === 'key' && MODS.has(code)) return;
      return this.capture.resolve({ type, code, ctrl: e.ctrlKey, alt: e.altKey, shift: e.shiftKey });
    }
    for (const [action, b] of Object.entries(this.bindings)) {
      if (!b || b.type !== type || b.code !== code || this.held.has(action)) continue;
      if (action !== 'ptt' && !isMod(b) && (!!b.ctrl !== e.ctrlKey || !!b.alt !== e.altKey || !!b.shift !== e.shiftKey)) continue;
      this.held.add(action);
      this.onAction(action, true);
    }
  }

  _up(type, code) {
    // Одиночный модификатор тоже можно назначить: фиксируем по отпусканию.
    if (this.capture && !this.capture.single && type === 'key' && MODS.has(code)) return this.capture.resolve({ type, code });
    for (const action of [...this.held]) {
      const b = this.bindings[action];
      if (b?.type === type && b.code === code) { this.held.delete(action); this.onAction(action, false); }
    }
  }

  stop() { if (this.running) { this.running = false; uIOhook.stop(); } }
}

module.exports = { Hotkeys };
