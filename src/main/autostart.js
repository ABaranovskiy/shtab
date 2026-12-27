'use strict';
// Автозапуск вместе с Windows (раздел Run реестра текущего пользователя).
// exe — путь к portable-файлу: сама программа работает из временной папки, её путь записывать нельзя.
const FLAG = '--autostart'; // с ним программа стартует свёрнутой в трей

class Autostart {
  constructor(app, exe) { this.app = app; this.item = exe && { path: exe, args: [FLAG] }; }

  get available() { return !!this.item; }

  set(on) { if (this.item) this.app.setLoginItemSettings({ openAtLogin: on, ...this.item }); }

  // Файл могли перенести: тогда записи с нынешним путём нет, и её надо обновить.
  // Существующую не трогаем, чтобы не отменить запрет из диспетчера задач.
  refresh(on) { if (on && this.item && !this.app.getLoginItemSettings(this.item).openAtLogin) this.set(true); }
}

module.exports = { Autostart, FLAG };
