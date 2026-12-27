'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { Autostart } = require('../src/main/autostart');

// Подобие app: хранит одну запись автозапуска.
const fake = (saved) => ({
  saved, writes: 0,
  setLoginItemSettings({ openAtLogin, path }) { this.writes++; this.saved = openAtLogin ? path : null; },
  getLoginItemSettings({ path }) { return { openAtLogin: this.saved === path }; },
});

test('автозапуск: запись обновляется, только если файл перенесли', () => {
  const app = fake(null);
  new Autostart(app, 'C:/a/Shtab.exe').set(true);
  assert.equal(app.saved, 'C:/a/Shtab.exe');
  new Autostart(app, 'C:/a/Shtab.exe').refresh(true);
  assert.equal(app.writes, 1);
  new Autostart(app, 'C:/b/Shtab.exe').refresh(true);
  assert.equal(app.saved, 'C:/b/Shtab.exe');
});

test('автозапуск: выключенный и недоступный ничего не пишут', () => {
  const app = fake(null);
  new Autostart(app, 'C:/a/Shtab.exe').refresh(false);
  const off = new Autostart(app, undefined);
  off.set(true);
  off.refresh(true);
  assert.equal(off.available, false);
  assert.equal(app.writes, 0);
});
