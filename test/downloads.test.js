'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Downloads, safeName, PART } = require('../src/main/downloads');

test('имя от другого участника не выводит за пределы папки', () => {
  assert.deepEqual(['..\\..\\a.exe', '/etc/x', 'con.txt', 'отчёт\u202Etxt.exe', ' . ', 'игра (1).zip', 'a.txt:поток'].map(safeName),
    ['.._.._a.exe', '_etc_x', '_con.txt', 'отчётtxt.exe', 'файл', 'игра (1).zip', 'a.txt_поток']);
});

test('файл появляется целиком, отменённый не оставляет следов', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shtab-')), file = path.join(dir, 'a.bin');
  const d = new Downloads(async (name) => path.join(dir, name));
  const { id } = await d.save({ name: 'a.bin', size: 6 });
  assert.match((await d.save({ name: 'a.bin', size: 6 })).error, /уже скачивается/);
  assert.deepEqual(await d.write({ id, at: 0, data: Buffer.from('abc') }), {});
  assert.ok(!fs.existsSync(file) && fs.existsSync(file + PART));
  assert.ok((await d.write({ id, at: 3, data: Buffer.from('лишнее') })).error);
  await d.write({ id, at: 3, data: Buffer.from('def') });
  assert.equal(d.pathOf(id), null);
  assert.deepEqual(await d.done(id), {});
  assert.equal(fs.readFileSync(file, 'utf8'), 'abcdef');
  assert.equal(d.pathOf(id), file);

  const b = await d.save({ name: 'b.bin', size: 6 });
  await d.write({ id: b.id, at: 0, data: Buffer.from('abc') });
  assert.ok((await d.done(b.id)).error, 'неполный файл принят');
  const c = await d.save({ name: 'c.bin', size: 6 });
  await d.abort(c.id);
  assert.match((await d.save({ name: 'big.bin', size: 1e17 })).error, /места/);
  assert.deepEqual(fs.readdirSync(dir), ['a.bin']);
  fs.rmSync(dir, { recursive: true });
});
