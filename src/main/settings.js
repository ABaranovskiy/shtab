'use strict';
const fs = require('fs');
const path = require('path');

const DEFAULTS = {
  nick: '', port: 7777,
  known: [], // адреса друзей: спрашиваем их напрямую, если широковещательный поиск не сработал
  mic: null, out: null, // {id, label}
  aec: true, agc: true,
  ns: 'normal', // шумоподавление: 'off' | 'normal' (встроенное в Chromium) | 'strong' (RNNoise)
  inputMode: 'voice', // 'voice' | 'vad' (по громкости) | 'ptt'
  vad: -40, // порог для 'vad', дБ
  hotkeys: { ptt: null, mute: null, deafen: null, overlay: null },
  volumes: {}, // ник в нижнем регистре -> {v: 0..2, m: bool, s: громкость демонстрации 0..1}
  share: { preset: '1080p60', bitrates: {}, codec: 'H264', audio: true, priority: 'smooth' }, // priority: 'smooth' | 'sharp'
  closeToTray: true,
  overlay: true, // кто говорит — поверх игры
  overlayPos: 'tl', // угол экрана: t/b — сверху/снизу, l/r — слева/справа
  muteHint: true, // «Вас не слышно», когда говорят с выключенным микрофоном
  flash: true, // мигать значком при сообщении в чате
  sounds: true,
  theme: 'auto', // новогоднее оформление: 'auto' (по календарю) | 'winter' | 'plain'
  autostart: false,
  autoEnter: false,
};

class Settings {
  // legacyDir — папка прежнего названия программы (Lanline), откуда один раз переносим настройки.
  constructor(dir, legacyDir) {
    this.file = path.join(dir, 'settings.json');
    const legacy = legacyDir && path.join(legacyDir, 'settings.json');
    const from = !fs.existsSync(this.file) && legacy ? legacy : this.file;
    this.data = structuredClone(DEFAULTS);
    try {
      const saved = JSON.parse(fs.readFileSync(from, 'utf8'));
      for (const k of Object.keys(DEFAULTS)) if (k in saved) this.data[k] = saved[k];
      this.data.share = { ...DEFAULTS.share, ...saved.share }; // в старых файлах нет новых полей
      if (typeof saved.ns === 'boolean') this.data.ns = saved.ns ? 'normal' : 'off'; // до 0.8.0 была галочка
      if (saved.lastHost && !this.data.known.length) this.data.known = [saved.lastHost];
      if (from === legacy) this.flush();
    } catch { /* первый запуск или повреждённый файл */ }
  }

  patch(p) {
    for (const k of Object.keys(p)) if (k in DEFAULTS) this.data[k] = p[k];
    clearTimeout(this.timer);
    this.timer = setTimeout(() => this.flush(), 300);
  }

  flush() {
    clearTimeout(this.timer);
    try {
      fs.writeFileSync(this.file + '.tmp', JSON.stringify(this.data, null, 2));
      fs.renameSync(this.file + '.tmp', this.file);
    } catch (e) { console.error('Не удалось сохранить настройки:', e.message); }
  }
}

module.exports = { Settings };
