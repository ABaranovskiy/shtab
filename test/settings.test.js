'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Settings } = require('../src/main/settings');

test('в старый файл добавляются новые поля демонстрации', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shtab-'));
  fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ share: { preset: '720p30', bitrates: {}, codec: 'AV1', audio: false } }));
  const { data } = new Settings(dir);
  assert.deepEqual([data.share.codec, data.share.priority, data.sounds, data.autoEnter], ['AV1', 'smooth', true, false]);
  fs.rmSync(dir, { recursive: true });
});

test('галочка шумоподавления превращается в выбор', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shtab-'));
  const ns = (saved) => { fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify(saved)); return new Settings(dir).data.ns; };
  assert.deepEqual([{ ns: true }, { ns: false }, {}, { ns: 'strong' }].map(ns), ['normal', 'off', 'normal', 'strong']);
  fs.rmSync(dir, { recursive: true });
});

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
