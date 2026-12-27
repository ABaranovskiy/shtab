'use strict';
// Самообновление portable-файла из релизов GitHub.
// Запущенный .exe занят, поэтому меняет его помощник — уже после выхода программы.
const fs = require('fs');
const os = require('os');
const { spawn } = require('child_process');
const { createHash } = require('crypto');

const CHECK_MS = 6 * 3600 * 1000;
const RETRY_MS = 10 * 60 * 1000;

const parts = (v) => /^(\d+)\.(\d+)\.(\d+)$/.exec(v)?.slice(1).map(Number);
function newer(a, b) {
  const x = parts(a), y = parts(b);
  if (!x || !y) return false;
  for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i];
  return false;
}

const HELPER = `
Wait-Process -Id $env:SHTAB_WAIT -Timeout 120 -ErrorAction SilentlyContinue
for ($i = 0; $i -lt 20; $i++) {
  try { Move-Item -LiteralPath $env:SHTAB_NEW -Destination $env:SHTAB_EXE -Force -ErrorAction Stop; break } catch { Start-Sleep -Milliseconds 500 }
}
if ($env:SHTAB_ARGS) { Start-Process -FilePath $env:SHTAB_EXE -ArgumentList $env:SHTAB_ARGS } else { Start-Process -FilePath $env:SHTAB_EXE }
`;

class Updater {
  // exe — путь к portable-файлу; без него (запуск из исходников) обновление выключено.
  constructor({ manifest, assets, current, exe, fetch, onState }) {
    Object.assign(this, { manifest, assets, current, exe, fetch, onState });
    this.state = { status: 'none' };
    this.file = exe && `${exe}.new`;
    if (exe) fs.rm(this.file, { force: true }, () => {});
  }

  _set(state) { this.state = state; this.onState(state); }

  // Проверяет сразу и дальше по расписанию; после неудачи повторяет раньше.
  async watch() {
    const r = await this.check();
    if (r.result !== 'off') setTimeout(() => this.watch(), r.result === 'error' ? RETRY_MS : CHECK_MS);
  }

  // result: off (не portable) | latest | available | busy (уже качаем или скачали) | error
  async check() {
    if (!this.exe) return { result: 'off' };
    if (!['none', 'available'].includes(this.state.status)) return { result: 'busy', version: this.state.version };
    try {
      // Файл из релиза, а не api.github.com: у API лимит 60 запросов в час на IP.
      const r = await this.fetch(this.manifest, { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (!r.ok) throw new Error(`GitHub ответил ${r.status}`);
      const { version, sha256, size } = await r.json();
      if (!parts(version) || !/^[0-9a-f]{64}$/.test(sha256) || !(size > 0)) throw new Error('непонятный ответ GitHub');
      if (!['none', 'available'].includes(this.state.status)) return { result: 'busy', version: this.state.version };
      if (!newer(version, this.current)) return { result: 'latest' };
      this.asset = { url: `${this.assets}v${version}/Shtab.exe`, sha: sha256, size };
      this._set({ status: 'available', version });
      return { result: 'available', version };
    } catch (e) {
      const known = /GitHub/.test(e.message);
      return { result: 'error', error: known ? e.message : 'нет связи с GitHub' };
    }
  }

  async download() {
    if (this.state.status !== 'available') return;
    const { version } = this.state;
    this._set({ status: 'downloading', version, percent: 0 });
    let out;
    try {
      const r = await this.fetch(this.asset.url);
      if (!r.ok) throw new Error(`GitHub ответил ${r.status}`);
      out = await fs.promises.open(this.file, 'w');
      const hash = createHash('sha256');
      let got = 0, shown = 0;
      for await (const chunk of r.body) {
        hash.update(chunk);
        await out.writeFile(chunk);
        got += chunk.length;
        const percent = Math.min(100, Math.floor((got / this.asset.size) * 100));
        if (percent !== shown) { shown = percent; this._set({ status: 'downloading', version, percent }); }
      }
      await out.close();
      out = null;
      if (hash.digest('hex') !== this.asset.sha) throw new Error('файл повреждён');
      this._set({ status: 'ready', version });
    } catch (e) {
      await out?.close().catch(() => {});
      fs.rm(this.file, { force: true }, () => {});
      const denied = ['EACCES', 'EPERM', 'EROFS'].includes(e.code);
      this._set({ status: 'available', version, error: denied ? 'нет прав на запись в папку со Штабом' : e.code === 'ENOSPC' ? 'на диске нет места' : e.message });
    }
  }

  // Запускает помощника; если вернулось true, программа должна завершиться.
  // waitPid — процесс-обёртка portable: он распаковывает программу и держит файл открытым.
  // Запуск в две ступени: прямого потомка Node завершит вместе с нами, а PowerShell с detached не работает.
  async apply(waitPid, args = []) {
    if (this.state.status !== 'ready' || this.applying) return false;
    this.applying = true;
    const code = await new Promise((resolve) => {
      spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command',
        'Start-Process -FilePath powershell.exe -WindowStyle Hidden -ArgumentList $env:SHTAB_HELPER -ErrorAction Stop'], {
        stdio: 'ignore', windowsHide: true, cwd: os.tmpdir(),
        env: {
          ...process.env, SHTAB_HELPER: `-NoProfile -NonInteractive -Command "${HELPER}"`,
          SHTAB_WAIT: String(waitPid), SHTAB_NEW: this.file, SHTAB_EXE: this.exe, SHTAB_ARGS: args.join(' '),
        },
      }).on('error', () => resolve(-1)).on('exit', resolve);
    });
    this.applying = false;
    if (code === 0) return true;
    this._set({ ...this.state, error: 'не запустился PowerShell' });
    return false;
  }
}

module.exports = { Updater, newer };
