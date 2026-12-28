'use strict';
// Проверка на настоящих экземплярах приложения. node test/e2e.js [voice|screen|extras|badnet|noise|files] [путь к exe]
const { _electron } = require('playwright-core');
const { spawn, execFileSync } = require('child_process');
const assert = require('node:assert');
const { BadNet } = require('./badnet');
const fs = require('fs'), os = require('os'), path = require('path');

const ROOT = path.join(__dirname, '..');
const SHOTS = process.env.SHOTS;
const exe = process.argv[3];
const ip = Object.values(os.networkInterfaces()).flat().find((a) => a.family === 'IPv4' && a.address.startsWith('26.'))?.address || '127.0.0.1';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const apps = new Set(), dirs = new Set();
const kill = (a) => { try { process.kill(a.pid); } catch { /* уже закрыт */ } };
const log = (...a) => console.log(((performance.now() / 1000).toFixed(1) + 's').padStart(6), ...a);

async function until(what, fn, ms = 20000) {
  const end = Date.now() + ms;
  let last;
  while (Date.now() < end) { try { last = await fn(); if (last) return last; } catch (e) { last = e.message; } await sleep(100); }
  throw new Error(`не дождались: ${what} (последнее: ${last})`);
}

async function launch(name, port, patch = {}, extra = []) {
  const profile = `e2e-${process.pid}-${Buffer.from(name).toString("hex")}`;
  const dir = path.join(process.env.APPDATA, `Shtab-${profile}`);
  dirs.add(dir);
  fs.mkdirSync(dir, { recursive: true });
  // Обработку отключаем: шумоподавление вырезает тестовый писк.
  if (!fs.existsSync(path.join(dir, 'settings.json'))) fs.writeFileSync(path.join(dir, 'settings.json'), JSON.stringify({ nick: name, port, aec: false, ns: false, agc: false, closeToTray: false, overlay: false, ...patch }));
  const app = await _electron.launch({
    executablePath: exe || require('electron'),
    args: [...(exe ? [] : [ROOT]), `--profile=${profile}`, '--use-fake-device-for-media-stream', '--mute-audio', ...extra],
  });
  apps.add(app);
  // app.process() на Windows — это оболочка, поэтому берём настоящий pid.
  app.pid = await app.evaluate(() => process.pid);
  const page = await app.firstWindow();
  page.on('console', (m) => { if (m.type() === 'error') log(`[${name}]`, m.text()); });
  page.on('pageerror', (e) => log(`[${name}] PAGEERROR`, e.message));
  await page.waitForFunction(() => window.debugApp);
  return { app, page, name };
}
const enter = async (c) => { await c.page.click('#enterBtn'); await c.page.waitForSelector('#room:not([hidden])', { timeout: 15000 }); };
const linked = (c, n) => until(`${c.name}: ${n} соединений`, () => c.page.evaluate((k) => { const { mesh } = debugApp; return mesh.peers.size === k && [...mesh.peers.keys()].every((i) => mesh.connected(i)); }, n));
const hears = (c, nick, ms = 8000) => until(`${c.name} слышит ${nick}`, () => c.page.evaluate((k) => { const p = [...debugApp.people.values()].find((x) => x.nick === k); return p && debugApp.audio.peerSpeaking(p.id); }, nick), ms);
const maxLevel = (c, nick) => c.page.evaluate(async (k) => {
  const p = [...debugApp.people.values()].find((x) => x.nick === k); let m = 0;
  for (let i = 0; i < 30; i++) { debugApp.audio.peerSpeaking(p.id); m = Math.max(m, debugApp.audio.peers.get(p.id).meter.level); await new Promise((r) => setTimeout(r, 50)); }
  return m;
}, nick);
const li = (c, nick) => c.page.locator('#people li', { has: c.page.locator('.nick', { hasText: nick }) });

// Вставляет в чат снимок с шумом (плохо сжимается) и отправляет.
async function pasteImage(c, w, h) {
  await c.page.evaluate(async ([W, H]) => {
    const cv = new OffscreenCanvas(W, H), x = cv.getContext('2d'), m = x.createImageData(W, H);
    for (let i = 0; i < m.data.length; i++) m.data[i] = i % 4 === 3 ? 255 : Math.random() * 256;
    x.putImageData(m, 0, 0);
    const dt = new DataTransfer();
    dt.items.add(new File([await cv.convertToBlob()], 'shot.png', { type: 'image/png' }));
    document.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, [w, h]);
  await c.page.waitForSelector('#attach:not([hidden])');
  await c.page.press('#chatInput', 'Enter');
}
const gotImage = (c, w) => c.page.evaluate((k) => [...document.querySelectorAll('#chatList li:not(.own) img')].some((i) => i.naturalWidth === k), w);

async function voice() {
  const port = 17801;
  const [a, b, c] = await Promise.all(['Аня', 'Боря', 'Вова'].map((n) => launch(n, port)));
  if (SHOTS) await a.page.screenshot({ path: path.join(SHOTS, 'start.png') });
  await enter(a);
  if (SHOTS) await a.page.screenshot({ path: path.join(SHOTS, 'alone.png') });
  await Promise.all([enter(b), enter(c)]);
  await Promise.all([a, b, c].map((x) => linked(x, 2)));
  log('ok: трое соединены, адрес', ip);
  for (const x of [a, b, c]) for (const y of [a, b, c]) if (x !== y) await hears(x, y.name);
  log('ok: каждый слышит каждого');
  const path_ = await a.page.evaluate(async () => { const r = []; for (const p of debugApp.mesh.peers.values()) { const s = await p.link.pc.getStats(); for (const x of s.values()) { if (x.type === 'local-candidate') r.push(x.address); if (x.type === 'inbound-rtp') r.push(`jb=${Math.round((x.jitterBufferDelay / x.jitterBufferEmittedCount) * 1000)}ms`); } } return r; });
  assert.ok(!path_.some((x) => String(x).endsWith('.local')), 'адреса скрыты mDNS');
  log('   кандидаты и буфер:', [...new Set(path_)].join(' '));

  await li(b, 'Аня').locator('input').fill('150');
  await until('усиление 1.5', () => b.page.evaluate(() => [...debugApp.audio.peers.values()].some((p) => Math.abs(p.gain.gain.value - 1.5) < 0.02) && [...debugApp.audio.peers.values()].some((p) => p.gain.gain.value === 1)));
  await li(b, 'Вова').locator('.pmute').click();
  await until('локальное заглушение', () => b.page.evaluate(() => [...debugApp.audio.peers.values()].some((p) => p.gain.gain.value < 0.001)));
  log('ok: громкость каждого отдельно, локальное заглушение');
  if (SHOTS) await b.page.screenshot({ path: path.join(SHOTS, 'room.png') });

  await a.page.click('#bMic');
  await until('значок у Бори', () => li(b, 'Аня').locator('.flags svg').count());
  await sleep(500);
  assert.ok((await maxLevel(b, 'Аня')) < 0.001, 'звук идёт при выключенном микрофоне');
  await a.page.click('#bMic');
  await hears(b, 'Аня');
  await a.page.click('#bDeaf');
  await until('deafen', () => a.page.evaluate(() => debugApp.audio.master.gain.value < 0.001 && !debugApp.audio.micStream.getAudioTracks()[0].enabled));
  await a.page.click('#bDeaf');
  log('ok: выключение микрофона и звука');

  await b.page.click('#bGear');
  if (SHOTS) { await sleep(300); await b.page.screenshot({ path: path.join(SHOTS, 'settings.png') }); }
  await b.page.click('input[value=ptt]');
  const key = (kind) => b.app.evaluate(({ app }, k) => { const { uIOhook, UiohookKey } = process.mainModule.require(app.getAppPath() + '/node_modules/uiohook-napi'); uIOhook.keyToggle(UiohookKey.F24, k); }, kind);
  await b.page.click('[data-hk=ptt]');
  await until('клавиша записана', async () => { await key('down'); await key('up'); await sleep(150); return (await b.page.textContent('[data-hk=ptt]')) === 'F24'; });
  const micOn = () => b.page.evaluate(() => debugApp.audio.micStream.getAudioTracks()[0].enabled);
  await until('PTT отпущена', async () => !(await micOn()));
  await key('down');
  await until('PTT нажата', micOn, 1500);
  await key('up');
  await until('PTT отпущена', async () => !(await micOn()), 1500);
  await b.page.click('input[value=voice]');
  await b.page.click('#settings [data-close]');
  log('ok: push-to-talk глобальной клавишей');

  await b.page.evaluate(() => [...debugApp.mesh.peers.values()].forEach((p) => p.link.pc.close()));
  await until('разрыв замечен', () => b.page.evaluate(() => ![...debugApp.mesh.peers.keys()].every((i) => debugApp.mesh.connected(i))));
  await Promise.all([a, b, c].map((x) => linked(x, 2)));
  await hears(a, 'Боря');
  assert.ok(await b.page.evaluate(() => [...debugApp.audio.peers.values()].some((p) => Math.abs(p.gain.gain.value - 1.5) < 0.02)), 'громкость сбросилась после переподключения');
  log('ok: голос восстановился после обрыва, громкость сохранилась');

  process.kill(a.app.pid); apps.delete(a.app);
  await until('связь восстановлена без хоста', async () => (await Promise.all([b, c].map((x) => x.page.evaluate(() => [...debugApp.people.values()].map((p) => p.nick).includes('Аня') === false && document.getElementById('roomStatus').textContent === '')))).every(Boolean), 60000);
  await hears(b, 'Вова'); await hears(c, 'Боря');
  assert.ok(await b.page.evaluate(() => !document.getElementById('room').hidden));
  log('ok: хост упал, комнату подхватил другой участник');
  const a2 = await launch('Аня', port);
  await enter(a2);
  await Promise.all([a2, b, c].map((x) => linked(x, 2)));
  await hears(a2, 'Вова');
  log('ok: вернувшийся участник снова в комнате');
  await b.page.click('#bLeave'); // кто-то из b и c сейчас хост; выходят по очереди
  await Promise.all([a2, c].map((x) => linked(x, 1)));
  await c.page.click('#bLeave');
  await until('Аня одна', () => a2.page.evaluate(() => debugApp.people.size === 0 && !document.getElementById('alone').hidden));
  await enter(c);
  await Promise.all([a2, c].map((x) => linked(x, 1)));
  await hears(a2, 'Вова');
  log('ok: участники выходят в любом порядке, комната живёт');
}

async function screen() {
  const port = 17802;
  const tone = process.env.TONE_APP && spawn(require('electron'), [process.env.TONE_APP, '--role=ext'], { stdio: 'ignore' });
  const [a, b] = await Promise.all(['Аня', 'Боря'].map((n) => launch(n, port, { share: { preset: '1080p60', bitrates: {}, codec: process.env.CODEC || 'H264', audio: true } })));
  await enter(a);
  await enter(b);
  await linked(a, 1);
  // Движение на экране, иначе захват отдаёт кадры только при изменениях.
  await a.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.setPosition(0, 0); w.setAlwaysOnTop(true); });
  await a.page.evaluate(() => { // шум трудно сжать — похоже на динамичную игру
    const c = document.createElement('canvas'); c.width = 380; c.height = 300; c.style.cssText = 'position:fixed;top:0;left:0;z-index:9;pointer-events:none'; document.body.append(c);
    const x = c.getContext('2d'), n = Array.from({ length: 8 }, () => { const m = x.createImageData(380, 300); for (let i = 0; i < m.data.length; i++) m.data[i] = i % 4 === 3 ? 255 : Math.random() * 256; return m; });
    let i = 0; const f = () => { x.putImageData(n[i++ % 8], 0, 0); requestAnimationFrame(f); }; f();
  });
  await a.page.click('#bScreen');
  await a.page.waitForSelector('#sources button[aria-pressed=true]');
  if (SHOTS) await a.page.screenshot({ path: path.join(SHOTS, 'picker.png') });
  await a.page.click('#startShare');
  await a.page.waitForSelector('#sharePanel:not([hidden])');
  log('ok: показ начат', await a.page.evaluate(() => JSON.stringify({ v: debugApp.share.video.getSettings(), a: debugApp.share.audio?.getSettings().deviceId })));
  const [view] = await Promise.all([b.app.waitForEvent('window'), li(b, 'Аня').locator('.watch').click()]);
  await until('видео пошло', () => view.evaluate(() => document.getElementById('video').videoWidth));
  const stat = () => b.page.evaluate(async () => { const v = [...debugApp.viewer.views.values()][0]; const o = {}; for (const r of (await v.link.pc.getStats()).values()) if (r.type === 'inbound-rtp') o[r.kind] = r; return o; });
  await sleep(3000);
  const s1 = await stat(); await sleep(8000); const s2 = await stat();
  const dt = (s2.video.timestamp - s1.video.timestamp) / 1000;
  const fps = (s2.video.framesDecoded - s1.video.framesDecoded) / dt;
  const out = await a.page.evaluate(async () => { const l = [...debugApp.share.links.values()][0]; const st = await l.pc.getStats(); const src = [...st.values()].find((x) => x.type === 'media-source' && x.kind === 'video'); for (const r of st.values()) if (r.type === 'outbound-rtp' && r.kind === 'video') return { captureFps: src?.framesPerSecond, enc: r.encoderImplementation, hw: r.powerEfficientEncoder, limit: r.qualityLimitationReason, codec: st.get(r.codecId)?.mimeType, w: r.frameWidth, h: r.frameHeight, ms: Math.round((r.totalEncodeTime / r.framesEncoded) * 1000) }; });
  log('   приём:', `${s2.video.frameWidth}x${s2.video.frameHeight} ${fps.toFixed(1)} к/с, ${(((s2.video.bytesReceived - s1.video.bytesReceived) * 8) / dt / 1e6).toFixed(1)} Мбит/с, подвисаний ${s2.video.freezeCount}, звук: уровень ${s2.audio?.audioLevel?.toFixed(4)}`);
  log('   кодирование:', JSON.stringify(out));
  assert.ok(s2.audio, 'нет звуковой дорожки');
  if (tone) assert.ok(s2.audio.totalAudioEnergy > s1.audio.totalAudioEnergy, 'звук системы не дошёл');
  assert.ok(fps > 40, `мало кадров: ${fps}`);
  if (SHOTS) { await a.page.screenshot({ path: path.join(SHOTS, 'sharing.png') }); await view.mouse.move(50, 50); await view.screenshot({ path: path.join(SHOTS, 'viewer.png') }); }

  await view.evaluate(() => { window.moveTo(0, 0); });
  await view.click('#fs');
  await until('полный экран', () => view.evaluate(() => !!document.fullscreenElement));
  await view.click('#fs', { force: true });
  await a.page.selectOption('#sharePanel .q', '720p30');
  await until('смена качества на лету', async () => (await stat()).video.frameHeight <= 720);
  log('ok: полный экран, смена качества на лету');
  const tuning = () => a.page.evaluate(() => `${debugApp.share.video.contentHint} ${[...debugApp.share.links.values()][0].video.sender.getParameters().degradationPreference}`);
  assert.equal(await tuning(), 'motion maintain-framerate');
  await a.page.selectOption('#sharePanel .p', 'sharp');
  await until('режим чёткости', async () => (await tuning()) === 'detail maintain-resolution');
  const f1 = (await stat()).video.framesDecoded;
  await until('видео идёт в режиме чёткости', async () => (await stat()).video.framesDecoded > f1 + 10);
  log('ok: выбор между плавностью и чёткостью на лету');
  const rate = () => a.page.evaluate(() => [...debugApp.share.links.values()][0].video.sender.getParameters().encodings[0].maxBitrate);
  const voiceLoss = (loss, at) => a.page.evaluate(([l, t]) => debugApp.share.voiceReport([...debugApp.share.links.keys()][0], { loss: l, at: t }), [loss, at]);
  const full = await rate();
  await voiceLoss(0.1, 1);
  await until('видео уступило голосу', async () => (await rate()) === full / 2);
  assert.match(await a.page.textContent('#reduced:not([hidden])'), /Боря/);
  if (SHOTS) await a.page.screenshot({ path: path.join(SHOTS, 'reduced.png') });
  for (let i = 2; i < 40; i++) await voiceLoss(0, i);
  await until('качество вернулось', async () => (await rate()) === full);
  assert.ok(!(await a.page.isVisible('#reduced')));
  log('ok: демонстрация уступает канал голосу и возвращает качество');
  await b.page.evaluate(() => [...debugApp.viewer.views.values()][0].link.pc.close());
  await until('показ восстановлен', async () => (await stat()).video?.framesDecoded > 10);
  log('ok: показ восстановился после обрыва');
  await a.page.click('#stopShare');
  await until('окно просмотра закрылось', () => view.isClosed());
  log('ok: окно просмотра закрылось вместе с показом');
  tone && tone.kill();
}

async function extras() {
  const port = 17803;
  const [a, b] = await Promise.all(['Аня', 'Боря'].map((n) => launch(n, port)));
  await enter(a);
  await enter(b);
  await Promise.all([a, b].map((x) => linked(x, 1)));
  const played = (c, name) => c.page.evaluate((k) => debugApp.sounds.last[k] || 0, name);
  await until('сигнал о входе', () => played(a, 'join'));
  await a.page.click('#bMic');
  assert.ok(await played(a, 'micOff'));
  await a.page.click('#bMic');
  assert.ok(await played(a, 'micOn'));
  log('ok: звуковые сигналы');

  await until('пинг', async () => /^\d+ мс/.test(await li(a, 'Боря').locator('.net:not([hidden])').textContent({ timeout: 500 })));
  log('ok: качество связи:', await li(a, 'Боря').locator('.net').textContent());

  await a.page.click('#bChat');
  await a.page.fill('#chatInput', 'сервер <b>тут</b>: https://example.com/a?b=1.');
  await a.page.press('#chatInput', 'Enter');
  await until('непрочитанное', async () => (await b.page.textContent('#unread')) === '1' && b.page.isVisible('#unread'));
  assert.ok(await played(b, 'chat'));
  await b.page.click('#bChat');
  assert.ok(!(await b.page.isVisible('#unread')));
  assert.equal(await b.page.textContent('#chatList p'), 'сервер <b>тут</b>: https://example.com/a?b=1.');
  assert.equal(await b.page.getAttribute('#chatList a', 'href'), 'https://example.com/a?b=1');
  assert.equal(await b.page.locator('#chatList p b').count(), 0, 'сообщение стало разметкой');
  if (SHOTS) await b.page.screenshot({ path: path.join(SHOTS, 'chat.png') });
  log('ok: чат, ссылки, счётчик непрочитанных');
  await pasteImage(a, 1920, 1080);
  await until('картинка дошла', () => gotImage(b, 1920));
  await until('отправка подтверждена', async () => (await a.page.textContent('#chatList li.own small')) === '');
  const [pic] = await Promise.all([b.app.waitForEvent('window'), b.page.click('#chatList img')]);
  await until('картинка открылась в окне', () => pic.evaluate(() => document.getElementById('img').naturalWidth === 1920));
  if (SHOTS) { await b.page.screenshot({ path: path.join(SHOTS, 'chat-image.png') }); await pic.screenshot({ path: path.join(SHOTS, 'image.png') }); }
  await pic.close();
  log('ok: снимок экрана в чате');

  const greetings = await a.page.evaluate(async () => {
    const { greeting } = await import('./theme.js');
    return [[2026, 11, 14], [2026, 11, 15], [2026, 11, 27], [2026, 11, 30], [2026, 11, 31], [2027, 0, 1], [2027, 0, 14], [2027, 0, 15]].map((d) => greeting(new Date(...d)));
  });
  assert.deepEqual(greetings, ['', 'До Нового года 17 дней', 'До Нового года 5 дней', 'До Нового года 2 дня', 'Новый год уже этой ночью!', 'С Новым 2027 годом!', 'С Новым 2027 годом!', '']);
  const winter = () => a.page.evaluate(() => document.documentElement.classList.contains('winter') && getComputedStyle(document.getElementById('snow')).display === 'block');
  await a.page.click('#bGear');
  await a.page.selectOption('#sTheme', 'winter');
  assert.ok(await winter(), 'тема не включилась');
  if (SHOTS) { await a.page.locator('#sTheme').scrollIntoViewIfNeeded(); await a.page.screenshot({ path: path.join(SHOTS, 'theme.png') }); }
  await a.page.selectOption('#sTheme', 'plain');
  assert.ok(!(await winter()), 'тема не выключилась');
  await a.page.click('#settings [data-close]');
  log('ok: новогодняя тема');

  const level = (db) => a.page.locator('#sVad').fill(String(db));
  await a.page.click('#bGear');
  await a.page.click('input[value=vad]');
  await level(-50);
  await hears(b, 'Аня');
  if (SHOTS) { await a.page.locator('#vadBox').scrollIntoViewIfNeeded(); await a.page.screenshot({ path: path.join(SHOTS, 'vad.png') }); }
  await level(0);
  await sleep(800);
  assert.ok((await maxLevel(b, 'Аня')) < 0.001, 'звук тише порога передаётся');
  await level(-50);
  await hears(b, 'Аня');
  await a.page.click('#settings [data-close]');
  await a.page.click('#bMic');
  await sleep(800);
  assert.ok((await maxLevel(b, 'Аня')) < 0.001, 'звук идёт при выключенном микрофоне');
  await a.page.click('#bMic');
  await hears(b, 'Аня');
  log('ok: активация по голосу');

  await a.page.click('#bMic');
  await until('уровень виден при выключенном микрофоне', () => a.page.evaluate(() => debugApp.audio.micLouder(0.003)));
  assert.ok(!(await a.page.isVisible('#unheard')), 'подсказка от короткого писка');
  await a.page.evaluate(() => { debugApp.audio.micLouder = () => true; }); // тестовый писк короче речи
  await a.page.waitForSelector('#unheard:not([hidden])', { timeout: 8000 });
  assert.ok(await played(a, 'unheard'));
  if (SHOTS) await a.page.screenshot({ path: path.join(SHOTS, 'unheard.png') });
  await a.page.click('#bMic');
  assert.ok(!(await a.page.isVisible('#unheard')), 'подсказка осталась после включения микрофона');
  await sleep(2500);
  assert.ok(!(await a.page.isVisible('#unheard')), 'подсказка при включённом микрофоне');
  log('ok: подсказка «Вас не слышно»');

  // Оверлей: виден, только когда главное окно не на переднем плане, и выключается.
  const over = () => a.app.evaluate(async ({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('overlay.html'));
    return w ? { visible: w.isVisible(), top: w.isAlwaysOnTop(), focusable: w.isFocusable(), at: w.getBounds(), text: await w.webContents.executeJavaScript('document.body.innerText') } : null;
  });
  const main = (fn) => a.app.evaluate(({ BrowserWindow }, f) => { BrowserWindow.getAllWindows().find((x) => x.webContents.getURL().endsWith('index.html'))[f](); }, fn);
  assert.equal(await over(), null, 'выключенный оверлей создал окно');
  await a.page.click('#bGear');
  await a.page.check('#sOverlay');
  await until('место оверлея показано', async () => { const o = await over(); return o?.visible && o.text.includes('Оверлей будет здесь'); });
  const left = (await over()).at.x;
  await a.page.selectOption('#sOverlayPos', 'br');
  await until('оверлей переехал', async () => (await over()).at.x > left);
  if (SHOTS) { await a.page.locator('#sOverlay').scrollIntoViewIfNeeded(); await a.page.screenshot({ path: path.join(SHOTS, 'overlay-settings.png') }); }
  await a.page.click('#settings [data-close]');
  await main('minimize');
  await until('в оверлее виден говорящий', async () => { const o = await over(); return o.visible && o.top && !o.focusable && o.text.trim() === 'Боря'; });
  if (SHOTS) for (const w of a.app.windows()) if (w.url().endsWith('overlay.html')) await w.screenshot({ path: path.join(SHOTS, 'overlay.png') });
  await b.page.click('#bMic');
  await until('никто не говорит — оверлей скрыт', async () => !(await over()).visible);
  await b.page.click('#bMic');
  await until('оверлей снова виден', async () => (await over()).visible);
  await a.page.evaluate(() => shtab.overlayToggle()); // то же делают клавиша и меню в трее
  await until('оверлей выключен', async () => (await over()) === null);
  await sleep(1500);
  assert.equal(await over(), null, 'выключенный оверлей вернулся');
  assert.equal(await a.page.evaluate(() => debugApp.S.overlay), false);
  log('ok: оверлей показывает говорящего и выключается');

  await a.app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; globalThis.flashes = []; const f = w.flashFrame; w.flashFrame = (on) => { globalThis.flashes.push(on); f.call(w, on); }; });
  await b.page.fill('#chatInput', 'ау');
  await b.page.press('#chatInput', 'Enter');
  await until('значок мигает', () => a.app.evaluate(() => globalThis.flashes.includes(true)));
  await main('restore');
  await main('focus');
  log('ok: значок мигает при сообщении');

  await a.page.click('#bGear');
  // Буфер обмена пользователя не трогаем: перехватываем запись.
  await a.app.evaluate(({ clipboard }) => { clipboard.writeText = (t) => { globalThis.copied = t; }; });
  await a.page.click('#copyDiag');
  const report = await until('диагностика', () => a.app.evaluate(() => globalThis.copied));
  await a.page.click('#settings [data-close]');
  for (const secret of ['Аня', 'Боря', ip, os.homedir()]) if (secret !== '127.0.0.1') assert.ok(!report.includes(secret), `в отчёте есть ${secret}`);
  assert.match(report, /"voice": "connected"/);
  assert.match(report, /voice \w{4} connected/);
  if (SHOTS) fs.writeFileSync(path.join(SHOTS, 'report.txt'), report);
  log('ok: диагностика без ников и адресов');

  const c = await launch('Вова', port, { autoEnter: true }, ['--autostart']);
  await Promise.all([a, b, c].map((x) => linked(x, 2)));
  assert.equal(await c.app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].isVisible()), false, 'окно открылось при автозапуске');
  await until('Вова виден с выключенным микрофоном', () => li(a, 'Вова').locator('.flags svg').count());
  await hears(c, 'Боря');
  assert.ok((await maxLevel(a, 'Вова')) < 0.001, 'после автовхода микрофон включён');
  await c.app.evaluate(({ Tray }) => { globalThis.blinks = 0; const f = Tray.prototype.setImage; Tray.prototype.setImage = function (i) { if (i.isEmpty()) globalThis.blinks++; return f.call(this, i); }; });
  await b.page.fill('#chatInput', 'ау');
  await b.page.press('#chatInput', 'Enter');
  await until('значок в трее мигает', () => c.app.evaluate(() => globalThis.blinks >= 2));
  await c.page.evaluate(() => document.getElementById('bMic').click());
  await hears(a, 'Вова');
  log('ok: автозапуск в трей и автовход с выключенным микрофоном');
}

// Обрывы и потери у одного участника. MEASURE=1 — только измерить, не проверять.
async function badnet() {
  const check = (ok, what) => { if (process.env.MEASURE) log(ok ? '   +' : '   ПЛОХО:', what); else assert.ok(ok, what); };
  const net = new BadNet(ip);
  const port = Number(process.env.PORT) || 17804;
  const [a, b] = await Promise.all(['Аня', 'Боря'].map((n) => launch(n, port)));
  for (const c of [a, b]) { await net.attach(c); await enter(c); }
  await Promise.all([a, b].map((x) => linked(x, 1)));
  await a.page.evaluate(() => { window.gone = 0; setInterval(() => { if (!debugApp.people.size) window.gone++; }, 100); });
  const inbound = (c) => c.page.evaluate(async () => { const l = [...debugApp.mesh.peers.values()][0]?.link; if (!l) return null; for (const r of (await l.pc.getStats()).values()) if (r.type === 'inbound-rtp') return { got: r.packetsReceived, bytes: r.bytesReceived, bad: r.concealedSamples, all: r.totalSamplesReceived, t: r.timestamp }; return null; });
  // Голос идёт, когда пакеты приходят подряд в обе стороны.
  const flows = async (c) => { const x = await inbound(c); await sleep(300); const y = await inbound(c); return x && y && y.got - x.got > 5; };
  await until('голос пошёл', async () => (await flows(a)) && flows(b));
  log('ok: соединены через плохую сеть');

  for (const sec of [8, 25]) {
    await a.page.evaluate(() => { window.gone = 0; });
    await net.outage(b, true);
    await sleep(sec * 1000);
    await net.outage(b, false);
    const t = performance.now();
    await until('голос вернулся', async () => (await Promise.all([flows(a), flows(b)])).every(Boolean), 40000);
    const back = (performance.now() - t) / 1000;
    check(back < 10, `обрыв ${sec} с: голос вернулся через ${back.toFixed(1)} с`);
    check(!(await a.page.evaluate(() => window.gone)), `обрыв ${sec} с: участник остался в списке`);
    log(`ok: обрыв ${sec} с, голос вернулся через ${back.toFixed(1)} с`);
    await sleep(3000);
  }

  net.loss = 0.2;
  await sleep(3000);
  const x = await inbound(a); await sleep(10000); const y = await inbound(a);
  const lost = (y.bad - x.bad) / (y.all - x.all);
  log(`   потери 20%: испорчено ${(lost * 100).toFixed(1)}% звука, ${(((y.bytes - x.bytes) * 8) / (y.t - x.t)).toFixed(0)} кбит/с`);
  check(lost < 0.1, 'при потерях 20% голос слышен почти целиком');
  const rep = await a.page.evaluate(async () => (await debugApp.mesh.quality([...debugApp.mesh.peers.keys()][0])).report);
  log('   отчёт о потерях:', JSON.stringify(rep));
  check(rep.loss >= 0.05 && rep.at > 0, 'потери голоса видны показывающему');
  const t = performance.now();
  await pasteImage(a, 480, 270);
  await until('картинка дошла при потерях', () => gotImage(b, 480), 30000);
  log(`ok: картинка дошла при потерях 20% за ${((performance.now() - t) / 1000).toFixed(1)} с`);
  await net.close();
}

// Речь (голос Windows) вперемешку со стуком клавиатуры и вентилятором, потом только шум.
function noisySpeech(file) {
  execFileSync('powershell.exe', ['-NoProfile', '-Command', `Add-Type -AssemblyName System.Speech
    $s = New-Object System.Speech.Synthesis.SpeechSynthesizer
    $s.SetOutputToWaveFile($env:WAV, (New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(48000, 'Sixteen', 'Mono')))
    $s.Speak('Hello, can you hear me while somebody is typing on the keyboard next to me'); $s.Dispose()`], { env: { ...process.env, WAV: file } });
  const b = fs.readFileSync(file), at = b.indexOf('data') + 8, speech = (b.length - at) >> 1, n = speech + 48000 * 4;
  const out = Buffer.alloc(44 + n * 2);
  let fan = 0, key = 0;
  for (let i = 0; i < n; i++) {
    fan += (Math.random() * 2 - 1 - fan) * 0.08;
    key = i % 7200 === 0 ? 0.25 : key * 0.996;
    const v = (i < speech ? b.readInt16LE(at + i * 2) / 32768 : 0) + fan * 0.12 + key * (Math.random() * 2 - 1);
    out.writeInt16LE(Math.round(Math.max(-1, Math.min(1, v)) * 32767), 44 + i * 2);
  }
  out.write('RIFF', 0); out.writeUInt32LE(36 + n * 2, 4); out.write('WAVEfmt ', 8); out.writeUInt32LE(16, 16); out.writeUInt16LE(1, 20); out.writeUInt16LE(1, 22);
  out.writeUInt32LE(48000, 24); out.writeUInt32LE(96000, 28); out.writeUInt16LE(2, 32); out.writeUInt16LE(16, 34); out.write('data', 36); out.writeUInt32LE(n * 2, 40);
  fs.writeFileSync(file, out);
  return n / 48000;
}

async function noise() {
  const port = 17805;
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shtab-noise-')), wav = path.join(dir, 'mic.wav');
  dirs.add(dir);
  const seconds = noisySpeech(wav);
  const [a, b] = await Promise.all([launch('Аня', port, { ns: true }, [`--use-file-for-fake-audio-capture=${wav}`]), launch('Боря', port)]);
  assert.equal(await a.page.evaluate(() => debugApp.S.ns), 'normal', 'старая галочка не перенеслась');
  await enter(a);
  await enter(b);
  await Promise.all([a, b].map((x) => linked(x, 1)));
  // Что слышит Боря за один круг записи: громкая часть и типичный уровень тихой.
  const heard = async () => {
    await sleep(1500);
    const l = await b.page.evaluate(async (ms) => {
      const id = [...debugApp.people.keys()][0], r = [];
      for (const end = performance.now() + ms; performance.now() < end;) { debugApp.audio.peerSpeaking(id); r.push(debugApp.audio.peers.get(id).meter.level); await new Promise((f) => setTimeout(f, 25)); }
      return r.sort((x, y) => x - y);
    }, seconds * 1000);
    return { quiet: l[Math.floor(l.length * 0.25)], loud: l[Math.floor(l.length * 0.95)] };
  };
  const show = (h) => `речь ${h.loud.toFixed(4)}, шум ${h.quiet.toFixed(5)}`;
  await a.page.click('#bGear');
  await a.page.selectOption('#sNs', 'off');
  const off = await heard();
  log('   выключено:', show(off));
  await a.page.selectOption('#sNs', 'strong');
  await until('сильное шумоподавление включилось', () => a.page.evaluate(() => !!debugApp.audio.gate?.meter && !debugApp.audio.micStream.getAudioTracks()[0].getSettings().noiseSuppression));
  if (SHOTS) { await a.page.locator('#sNs').scrollIntoViewIfNeeded(); await a.page.screenshot({ path: path.join(SHOTS, 'noise.png') }); }
  const strong = await heard();
  log('   сильное:', show(strong));
  assert.ok(off.quiet > 0.002, 'в записи нет шума');
  assert.ok(strong.quiet < off.quiet / 20, 'шум не подавлен');
  assert.ok(strong.loud > off.loud / 2, 'речь пропала вместе с шумом');
  log('ok: шум подавлен, речь доходит');

  await a.page.click('input[value=vad]');
  await a.page.locator('#sVad').fill('-45');
  await hears(b, 'Аня', 12000);
  await a.page.click('input[value=voice]');
  await a.page.click('#settings [data-close]');
  await a.page.click('#bMic');
  await sleep(500);
  const muted = await heard();
  assert.ok(muted.loud < 0.0005, 'звук идёт при выключенном микрофоне');
  assert.ok(await a.page.evaluate(() => debugApp.sounds.last.unheard > 0), 'нет подсказки при речи с выключенным микрофоном');
  await a.page.click('#bGear'); // смена режима не должна включить микрофон
  for (const v of ['normal', 'strong']) await a.page.selectOption('#sNs', v);
  assert.ok((await heard()).loud < 0.0005, 'смена шумоподавления включила микрофон');
  await a.page.click('#settings [data-close]');
  await a.page.click('#bMic');
  await hears(b, 'Аня', 12000);
  log('ok: вместе с порогом и кнопкой микрофона');
}

async function files() {
  const { createHash, randomFillSync } = require('crypto');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shtab-files-'));
  dirs.add(dir);
  const mb = Number(process.env.FILE_MB) || 300, src = path.join(dir, 'архив.zip'), dst = path.join(dir, 'получено.zip');
  const fd = fs.openSync(src, 'w'), block = Buffer.alloc(1 << 20), sum = createHash('sha256');
  for (let i = 0; i < mb; i++) { if (i % 16 === 0) randomFillSync(block); block.writeUInt32LE(i); sum.update(block); fs.writeSync(fd, block); }
  fs.writeSync(fd, Buffer.from('хвост')); sum.update(Buffer.from('хвост'));
  fs.closeSync(fd);
  const saveTo = (c, file) => c.app.evaluate(({ dialog }, f) => { dialog.showSaveDialog = async (_w, o) => { globalThis.asked = o.defaultPath; return f ? { filePath: f } : { canceled: true }; }; }, file);
  const text = (c) => c.page.locator('.file').last().innerText();
  const press = (c, name) => c.page.locator('.file button', { hasText: name }).last().click();
  const written = (c) => c.page.evaluate(() => [...debugApp.files.downs.values()].at(-1).written);

  const net = new BadNet(ip);
  const [a, b] = await Promise.all(['Аня', 'Боря'].map((n) => launch(n, 17806)));
  await enter(a);
  await enter(b);
  await Promise.all([a, b].map((x) => linked(x, 1)));
  await a.page.setInputFiles('#imageFile', src);
  await until('карточка у Бори', async () => (await text(b)).includes('архив.zip'));
  await b.page.click('#bChat');
  await saveTo(b, null);
  await press(b, 'Скачать');
  await until('отказ от сохранения возвращает кнопку', () => b.page.isVisible('.file button:has-text("Скачать")'));
  assert.match(await b.app.evaluate(() => globalThis.asked), /архив\.zip$/);
  await saveTo(b, dst);
  await press(b, 'Скачать');
  const t0 = performance.now();
  await until('половина', async () => (await written(b)) > mb * 5e5, 90000);
  assert.ok(await a.page.evaluate(() => debugApp.files.busy));
  if (SHOTS) { await b.page.screenshot({ path: path.join(SHOTS, 'file-down.png') }); await a.page.screenshot({ path: path.join(SHOTS, 'file-up.png') }); }
  assert.ok(!fs.existsSync(dst), 'недокачанный файл виден под настоящим именем');
  const before = await written(b);
  await a.page.evaluate(() => [...debugApp.files.ups.values()].forEach((u) => u.link.pc.close()));
  await until('загрузка продолжилась', async () => (await b.page.evaluate(() => [...debugApp.files.downs.values()][0].link?.ok)) && (await written(b)) > before + 1e7, 40000);
  await until('файл скачан', async () => (await text(b)).includes('Показать в папке'), 90000);
  log(`   ${mb} МБ за ${((performance.now() - t0) / 1000).toFixed(1)} с вместе с обрывом`);
  const got = createHash('sha256');
  for await (const c of fs.createReadStream(dst)) got.update(c);
  assert.equal(got.digest('hex'), sum.digest('hex'), 'содержимое отличается');
  assert.match(fs.readFileSync(`${dst}:Zone.Identifier`, 'utf8'), /ZoneId=3/);
  await until('отправитель видит, кто скачал', async () => (await text(a)).includes('Боря: скачал'));
  const heap = async (c) => Math.round((await c.app.evaluate(({ app }) => app.getAppMetrics().reduce((s, m) => s + m.memory.workingSetSize, 0))) / 1024);
  log('   память программ, МБ:', await heap(a), await heap(b));
  log('ok: большой файл дошёл целиком, загрузка пережила обрыв');

  const second = path.join(dir, 'второй.zip');
  await saveTo(b, second);
  await a.page.setInputFiles('#imageFile', src);
  await until('вторая карточка', async () => (await b.page.locator('.file').count()) === 2);
  await press(b, 'Скачать');
  await until('пошла вторая', async () => (await written(b)) > 0);
  await press(b, 'Отменить');
  await until('временный файл удалён', () => fs.readdirSync(dir).length === 2);
  await press(b, 'Скачать');
  await until('пошла снова', async () => (await written(b)) > 0);
  await press(a, 'Больше не раздавать');
  await until('Боря узнал', async () => (await text(b)).includes('Отправитель убрал файл'));
  await until('временный файл удалён', () => fs.readdirSync(dir).length === 2);
  assert.ok(!(await a.page.evaluate(() => debugApp.files.busy)));
  log('ok: отмена с обеих сторон не оставляет следов');
  await Promise.all([a, b].map(async (x) => { await x.app.close(); apps.delete(x.app); }));

  // Узкий канал: файл не должен испортить голос.
  net.mbps = 20;
  const [c, d] = await Promise.all(['Вова', 'Глеб'].map((n) => launch(n, 17807)));
  for (const x of [c, d]) { await net.attach(x); await enter(x); }
  await Promise.all([c, d].map((x) => linked(x, 1)));
  await sleep(4000); // запоминается обычный пинг
  await saveTo(d, second);
  await c.page.setInputFiles('#imageFile', src);
  await until('карточка у Глеба', () => d.page.evaluate(() => debugApp.files.downs.size));
  await d.page.click('#bChat');
  await press(d, 'Скачать');
  const rtts = [], t1 = performance.now();
  let from = 0;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    if (i === 9) from = await written(d);
    const q = await c.page.evaluate(async () => { const pc = [...debugApp.mesh.peers.values()][0].link.pc, s = [...(await pc.getStats()).values()]; const r = s.find((x) => x.type === 'remote-inbound-rtp'), p = s.find((x) => x.type === 'candidate-pair' && x.nominated); return { rtt: p.currentRoundTripTime * 1000, loss: r?.fractionLost, rate: [...debugApp.files.ups.values()][0]?.pace.rate || 0 }; });
    rtts.push(q);
  }
  const mbit = ((await written(d)) - from) * 8 / 20e6;
  const late = rtts.slice(10), avg = late.reduce((s, q) => s + q.rtt, 0) / late.length, loss = late.reduce((s, q) => s + (q.loss || 0), 0) / late.length;
  log(`   канал 20 Мбит/с: файл ${mbit.toFixed(1)} Мбит/с, пинг голоса ${avg.toFixed(0)} мс (до ${Math.max(...late.map((q) => q.rtt)).toFixed(0)}), потери ${(loss * 100).toFixed(1)}%`);
  if (process.env.MEASURE) log(rtts.map((q) => `${q.rtt.toFixed(0)}/${((q.loss || 0) * 100).toFixed(0)}%/${(q.rate * 8 / 1e6).toFixed(0)}`).join(' '));
  assert.ok(avg < 200 && loss < 0.03, 'файл мешает голосу');
  assert.ok(mbit > 6, 'файл почти не идёт');
  await net.close();
  log('ok: файл уступает канал голосу');
}

(async () => {
  const which = process.argv[2];
  if (!which) { // сценарии независимы — запускаем одновременно, кроме показа экрана: он меряет частоту кадров
    const run = (n) => new Promise((r) => spawn(process.execPath, [__filename, n], { stdio: 'inherit' }).on('exit', r));
    const codes = [...await Promise.all(['voice', 'extras', 'badnet'].map(run)), ...await Promise.all(['noise', 'files'].map(run)), await run('screen')];
    process.exit(codes.some(Boolean) ? 1 : 0);
  }
  let code = 0;
  const guard = setTimeout(async () => { console.error('Превышено время'); for (const a of apps) kill(a); await sleep(1000); for (const d of dirs) try { fs.rmSync(d, { recursive: true, force: true }); } catch { /* занят */ } process.exit(1); }, Number(process.env.GUARD) || 110000);
  try { await { voice, screen, extras, badnet, noise, files }[which](); log(which, 'ПРОЙДЕН'); }
  catch (e) { console.error(`${which} ПРОВАЛЕН:`, e.message); code = 1; }
  clearTimeout(guard);
  await Promise.all([...apps].map((a) => Promise.race([a.close().catch(() => {}), sleep(4000).then(() => { kill(a); })])));
  await sleep(300);
  for (const d of dirs) try { fs.rmSync(d, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch (e) { console.error('не удалён', d, e.code); }
  process.exit(code);
})();
