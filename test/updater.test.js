'use strict';
const test = require('node:test');
const assert = require('node:assert');
const http = require('http'), fs = require('fs'), os = require('os'), path = require('path');
const { createHash } = require('crypto');
const { spawnSync } = require('child_process');
const { Updater, newer } = require('../src/main/updater');

async function setup(t, { version = '1.1.0', sha256, current = '1.0.0', status = 200, raw } = {}) {
  const body = Buffer.alloc(300000, 'x');
  const sha = createHash('sha256').update(body).digest('hex');
  const srv = http.createServer((q, r) => {
    if (q.url === '/latest.json') { r.statusCode = opts.status; return r.end(raw ?? JSON.stringify({ version, sha256: sha256 || sha, size: body.length })); }
    if (q.url === `/dl/v${version}/Shtab.exe`) return r.end(body);
    r.statusCode = 404;
    return r.end();
  });
  const opts = { status };
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${srv.address().port}`;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shtab-upd-'));
  t.after(() => { srv.closeAllConnections(); srv.close(); fs.rmSync(dir, { recursive: true, force: true }); });
  const states = [];
  const u = new Updater({ manifest: `${base}/latest.json`, assets: `${base}/dl/`, current, exe: path.join(dir, 'Shtab.exe'), fetch, onState: (s) => states.push(s) });
  return { u, states, body, opts };
}

test('сравнение версий', () => {
  assert.ok(newer('0.10.0', '0.9.9') && newer('1.0.0', '0.9.0'));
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
  const { u } = await setup(t, { sha256: '0'.repeat(64) });
  await u.check();
  await u.download();
  assert.equal(u.state.status, 'available');
  assert.match(u.state.error, /повреждён/);
  assert.equal(await u.apply(1), false);
});

test('последняя версия, ошибки и повтор после ошибки', async (t) => {
  const same = await setup(t, { version: '1.0.0' });
  assert.deepEqual(await same.u.check(), { result: 'latest' });
  for (const raw of ['не json', '{}', '{"version":"../../evil","sha256":"00","size":1}']) {
    const { u } = await setup(t, { raw });
    assert.equal((await u.check()).result, 'error');
    assert.equal(u.state.status, 'none');
  }
  const { u, opts } = await setup(t, { status: 403 });
  assert.deepEqual(await u.check(), { result: 'error', error: 'GitHub ответил 403' });
  opts.status = 200;
  assert.deepEqual(await u.check(), { result: 'available', version: '1.1.0' });
  assert.deepEqual(await new Updater({ onState() {} }).check(), { result: 'off' });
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
