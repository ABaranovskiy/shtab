'use strict';
// Запись файлов, которые скачивают из чата. Пишем рядом во временный файл, под настоящим именем он появляется целиком.
const fs = require('fs');
const path = require('path');
const { randomUUID } = require('crypto');

const PART = '.shtab-part';

// Имя придумал другой участник: оставляем только то, что годится для имени файла в Windows.
function safeName(name) {
  const s = String(name).replace(/[\p{C}\u2028\u2029]/gu, '').replace(/[<>:"/\\|?*]/g, '_').replace(/[. ]+$/, '').trim().slice(-150);
  return !s || /^\.*$/.test(s) ? 'файл' : /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(s) ? `_${s}` : s;
}

const explain = (e) => ({
  ENOSPC: 'На диске не хватает места',
  EFBIG: 'Диск не поддерживает такие большие файлы (FAT32)',
  EACCES: 'Нет доступа к этой папке', EPERM: 'Нет доступа к этой папке или файл занят', EBUSY: 'Файл занят другой программой',
}[e.code] || `Не удалось записать файл: ${e.code || e.message}`);

class Downloads {
  // ask(имя) — спрашивает, куда сохранить; возвращает путь или undefined
  constructor(ask) { this.ask = ask; this.items = new Map(); } // id -> {path, part, fh, size}

  async save({ name, size }) {
    const file = await this.ask(safeName(name));
    if (!file) return null;
    const part = file + PART;
    try {
      if ([...this.items.values()].some((x) => x.fh && x.part === part)) return { error: 'Этот файл уже скачивается' };
      const { bavail, bsize } = await fs.promises.statfs(path.dirname(file));
      if (bavail * bsize < size) return { error: 'На диске не хватает места' };
      const fh = await fs.promises.open(part, 'w');
      const id = randomUUID();
      this.items.set(id, { path: file, part, fh, size });
      return { id };
    } catch (e) { return { error: explain(e) }; }
  }

  async write({ id, at, data }) {
    const x = this.items.get(id);
    if (!x?.fh) return { error: 'Загрузка уже закрыта' };
    try {
      if (at + data.byteLength > x.size) throw new Error('лишние данные');
      for (let done = 0; done < data.byteLength;) done += (await x.fh.write(data, done, data.byteLength - done, at + done)).bytesWritten;
      return {};
    } catch (e) { return { error: explain(e) }; }
  }

  async done(id) {
    const x = this.items.get(id);
    if (!x?.fh) return { error: 'Загрузка уже закрыта' };
    try {
      const { size } = await x.fh.stat();
      await x.fh.close();
      x.fh = null;
      if (size !== x.size) throw new Error('размер не совпал');
      // Как у браузеров: Windows предупредит, прежде чем запускать программу, полученную из сети.
      await fs.promises.writeFile(`${x.part}:Zone.Identifier`, '[ZoneTransfer]\r\nZoneId=3\r\n').catch(() => {});
      await fs.promises.rename(x.part, x.path);
      return {};
    } catch (e) {
      await this.abort(id);
      return { error: explain(e) };
    }
  }

  async abort(id) {
    const x = this.items.get(id);
    if (!x) return;
    this.items.delete(id);
    await x.fh?.close().catch(() => {});
    await fs.promises.rm(x.part, { force: true }).catch(() => {});
  }

  pathOf(id) { const x = this.items.get(id); return x && !x.fh ? x.path : null; }

  // Программа закрывается: недокачанное не оставляем.
  stop() {
    for (const x of this.items.values()) if (x.fh) try { fs.rmSync(x.part, { force: true }); } catch { /* останется .shtab-part */ }
  }
}

module.exports = { Downloads, safeName, PART };
