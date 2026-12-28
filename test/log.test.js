'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), os = require('os'), path = require('path');
const { Log, redactor } = require('../src/main/log');

test('адреса и папка пользователя в журнал не попадают', () => {
  const r = redactor('C:\\Users\\Вася');
  assert.equal(r('26.1.2.3:7777, 192.168.0.5 и снова 26.1.2.3.'), '[адрес 1]:7777, [адрес 2] и снова [адрес 1].');
  assert.equal(r('fe80::1c2d:3e4f и [2001:db8:0:0:1:2:3:4]:80, ::1'), '[адрес 3] и [[адрес 4]]:80, [адрес 5]');
  assert.equal(r('C:\\Users\\Вася\\app.js file:///C:/Users/Вася/a "C:\\\\Users\\\\Вася\\\\b"'), '~\\app.js file:///~/a "~\\\\b"');
  const same = '2026-12-28T10:20:30.123Z в 10:20:30 Windows 10.0.26300, Штаб 0.7.0, Chrome 146.0.7680.50, app.js:12:5, 127.0.0.1';
  assert.equal(r(same), same);
});

test('журнал не растёт бесконечно, повторы подряд не пишутся', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shtab-'));
  const log = new Log(dir);
  log.write('a', 'раз'); log.write('a', 'раз'); log.write('a', new Error('два'));
  assert.equal(log.tail(100).match(/раз/g).length, 1);
  assert.match(log.tail(100), /Error: два/);
  for (let i = 0; i < 1500; i++) log.write('a', i, 'x'.repeat(1500));
  assert.ok(fs.statSync(path.join(dir, 'log.txt')).size <= 512 * 1024);
  assert.equal(log.tail(10).split('\n').length, 10);
  assert.match(log.tail(1), /a: 1499 /);
  fs.rmSync(dir, { recursive: true });
});
