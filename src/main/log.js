'use strict';
// Журнал для разбора неполадок. Адреса и имя пользователя Windows убираем ещё до записи; ники сюда не пишем.
const fs = require('fs');
const os = require('os');
const path = require('path');

const MAX = 512 * 1024;
const OCTET = '(?:25[0-5]|2[0-4]\\d|1?\\d?\\d)';
const IP4 = new RegExp(`(?<![\\d.])${OCTET}(?:\\.${OCTET}){3}(?![\\d.]*\\d)`, 'g');
const IP6 = /(?<![\w:])(?=[\da-f:]*:[\da-f]*:)(?:[\da-f]{1,4}|:):[\da-f:]*[\da-f](?![\w:])/gi;
const isTime = (s) => /^\d\d:\d\d:\d\d$/.test(s);
const escape = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Одинаковые адреса получают одинаковый номер: видно, что речь об одном компьютере.
function redactor(home = os.homedir()) {
  const seen = new Map();
  const mask = (ip) => {
    if (ip === '127.0.0.1' || ip === '0.0.0.0') return ip;
    if (!seen.has(ip)) seen.set(ip, `[адрес ${seen.size + 1}]`);
    return seen.get(ip);
  };
  const dir = new RegExp(home.split(/[\\/]+/).map(escape).join('(?:\\\\+|/)'), 'gi');
  return (text) => String(text).replace(dir, '~').replace(IP4, mask).replace(IP6, (s) => (isTime(s) ? s : mask(s)));
}

class Log {
  constructor(dir, home) {
    this.file = path.join(dir, 'log.txt');
    this.old = path.join(dir, 'log.old.txt');
    this.redact = redactor(home);
    this.last = '';
    try { this.size = fs.statSync(this.file).size; } catch { this.size = 0; }
  }

  write(source, ...parts) {
    const text = this.redact(`${source}: ${parts.map((p) => (p instanceof Error ? p.stack : String(p))).join(' ')}`).slice(0, 2000);
    if (text === this.last) return; // одна и та же ошибка подряд
    this.last = text;
    const line = Buffer.from(`${new Date().toISOString()} ${text}\n`);
    try {
      if (this.size + line.length > MAX) { fs.renameSync(this.file, this.old); this.size = 0; }
      fs.appendFileSync(this.file, line);
      this.size += line.length;
    } catch { /* журнал не должен мешать программе */ }
  }

  tail(count) {
    const read = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return ''; } };
    return (read(this.old) + read(this.file)).trimEnd().split('\n').slice(-count).join('\n');
  }
}

module.exports = { Log, redactor };
