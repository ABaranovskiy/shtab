'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { radminOff } = require('../src/main/radmin');

const reg = (v) => async () => `\r\nHKEY_LOCAL_MACHINE\\SOFTWARE\\Famatech\\RadminVPN\\1.0\r\n    PowerOn    REG_DWORD    ${v}\r\n\r\n`;

test('выключенная сеть Radmin распознаётся, неизвестное состояние не мешает', async () => {
  assert.equal(await radminOff(reg('0x0')), true);
  assert.equal(await radminOff(reg('0x1')), false);
  assert.equal(await radminOff(async () => ''), false);
  assert.equal(typeof (await radminOff()), 'boolean'); // настоящий запрос, Radmin может быть не установлен
});
