'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Settings } = require('../src/main/settings');

test('настройки переносятся из папки Lanline один раз', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'shtab-'));
  const oldDir = path.join(root, 'old'), dir = path.join(root, 'new');
  fs.mkdirSync(oldDir); fs.mkdirSync(dir);
  const put = (nick) => fs.writeFileSync(path.join(oldDir, 'settings.json'), JSON.stringify({ nick }));
  put('Вася');
  assert.equal(new Settings(dir, oldDir).data.nick, 'Вася');
  put('Другой');
  assert.equal(new Settings(dir, oldDir).data.nick, 'Вася');
  fs.rmSync(root, { recursive: true });
});
