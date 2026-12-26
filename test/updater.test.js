'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { createHash } = require('crypto');
const { spawnSync } = require('child_process');
const { Updater, newer } = require('../src/main/updater');

async function setup(t, { tag = 'v1.1.0', digest, current = '1.0.0', url } = {}) {
  const body = Buffer.alloc(300000, 'x');
  const sha = createHash('sha256').update(body).digest('hex');
  const srv = http.createServer((q, r) => {
    if (q.url === '/dl/Shtab.exe') return r.end(body);
    r.end(JSON.stringify({ tag_name: tag, assets: [{ name: 'Shtab.exe', size: body.length, digest: digest || `sha256:${sha}`, browser_download_url: url || `${base}/dl/Shtab.exe` }] }));
  });
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shtab-upd-'));
  t.after(() => { srv.closeAllConnections(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const states = [];
  const u = new Updater({ api: `${base}/latest`, assets: `${base}/dl/`, current, exe: path.join(dir, 'Shtab.exe'), fetch, onState: (s) => states.push(s) });
  return { u, states, body };
}

test('сравнение версий', () => {
  assert.ok(newer('0.10.0', '0.9.9') && newer('v1.0.0', '0.9.0'));
  assert.ok(!newer('1.0.0', '1.0.0') && !newer('0.9.0', '1.0.0') && !newer('2.0.0-beta', '1.0.0') && !newer('undefined', '1.0.0'));
});

test('находит, скачивает и проверяет обновление', async (t) => {
  const { u, states, body } = await setup(t);
  await u.check();
  assert.deepEqual(u.state, { status: 'available', version: '1.1.0' });
  await u.download();
  assert.equal(u.state.status, 'ready');
  assert.ok(states.some((s) => s.percent === 100));
  assert.ok(fs.readFileSync(u.file).equals(body));
});

test('повреждённый файл не устанавливается', async (t) => {
  const { u } = await setup(t, { digest: `sha256:${'0'.repeat(64)}` });
  await u.check();
  await u.download();
  assert.equal(u.state.status, 'available');
  assert.match(u.state.error, /повреждён/);
  assert.equal(await u.apply(1), false);
});

test('та же версия, чужая ссылка и отсутствие суммы игнорируются', async (t) => {
  for (const o of [{ tag: 'v1.0.0' }, { url: 'http://evil.example/Shtab.exe' }, { digest: 'нет' }]) {
    const { u } = await setup(t, o);
    await u.check();
    assert.equal(u.state.status, 'none');
  }
});

test('файл заменяется после выхода программы', { skip: process.platform !== 'win32' }, async (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "shtab Вася's "));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }));
  const exe = path.join(dir, 'Shtab.cmd');
  fs.writeFileSync(exe, '@rem old');
  const code = `
    const { Updater } = require(${JSON.stringify(path.join(__dirname, '../src/main/updater'))});
    const u = new Updater({ exe: process.env.EXE, onState() {} });
    setTimeout(() => {
      require('fs').writeFileSync(u.file, '@exit');
      u.state = { status: 'ready' };
      u.apply(process.pid).then((ok) => process.exit(ok ? 0 : 1));
    }, 200);`;
  assert.equal(spawnSync(process.execPath, ['-e', code], { env: { ...process.env, EXE: exe }, timeout: 15000 }).status, 0);
  assert.equal(fs.readFileSync(exe, 'utf8'), '@rem old', 'замена началась раньше выхода программы');
  const now = () => { try { return fs.readFileSync(exe, 'utf8'); } catch { return ''; } };
  for (let i = 0; i < 100 && now() !== '@exit'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(fs.readFileSync(exe, 'utf8'), '@exit');
});
