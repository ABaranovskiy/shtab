'use strict';
// Адаптер Radmin остаётся включённым и с адресом, даже когда сеть выключена (кнопкой питания или через Exit),
// поэтому состояние берём из настроек самого Radmin.
const { execFile } = require('child_process');

const KEY = 'HKLM\\SOFTWARE\\Famatech\\RadminVPN\\1.0';
const run = (cmd, args) => new Promise((resolve) => {
  execFile(cmd, args, { windowsHide: true, timeout: 3000 }, (e, out) => resolve(e ? '' : String(out)));
});

// true — сеть точно выключена. Если узнать не удалось, false: подключаться не мешаем.
async function radminOff(exec = run) {
  const out = await exec('reg.exe', ['query', KEY, '/v', 'PowerOn', '/reg:32']);
  return /\bPowerOn\s+REG_DWORD\s+0x0\s*$/m.test(out);
}

module.exports = { radminOff };
