'use strict';
const { app, BrowserWindow, Menu, Tray, desktopCapturer, ipcMain, nativeImage, net, powerSaveBlocker, protocol, session, shell } = require('electron');
const path = require('path');
const { pathToFileURL } = require('url');
const { Room } = require('./room');
const { radminInterfaces } = require('./discovery');
const { radminOff } = require('./radmin');
const { Settings } = require('./settings');
const { Updater } = require('./updater');
const { Autostart, FLAG } = require('./autostart');
const pkg = require('../../package.json');

// --profile=имя: отдельные настройки и второй экземпляр на том же ПК (для проверки).
const profile = process.argv.find((a) => a.startsWith('--profile='))?.slice(10).replace(/[^\w-]/g, '');
app.setPath('userData', path.join(app.getPath('appData'), profile ? `Shtab-${profile}` : 'Shtab'));
if (!app.requestSingleInstanceLock()) app.exit(0);

app.setAppUserModelId('local.shtab.app');
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');
app.commandLine.appendSwitch('disable-renderer-backgrounding');
app.commandLine.appendSwitch('disable-background-timer-throttling');
app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
app.commandLine.appendSwitch('disable-features', [
  'WebRtcHideLocalIpsWithMdns', // иначе вместо 26.x.x.x уйдут имена *.local, которые через VPN не находятся
  'LocalNetworkAccessChecks', 'LocalNetworkAccessChecksWebRTC',
  'CalculateNativeWinOcclusion',
].join(','));

const ORIGIN = 'shtab://app';
const RENDERER = path.join(__dirname, '..', 'renderer');
const ICON = path.join(__dirname, '..', '..', 'assets', 'icon.png');
const ICON_MUTED = path.join(__dirname, '..', '..', 'assets', 'icon-muted.png');
const trayImage = (file) => nativeImage.createFromPath(file).resize({ width: 16, height: 16, quality: 'best' });
protocol.registerSchemesAsPrivileged([{ scheme: 'shtab', privileges: { standard: true, secure: true, supportFetchAPI: true } }]);

let win, tray, settings, hotkeys, room, blocker, updater, autostart;
let quitting = false;
let pickedSource = null;
let trayState = { inRoom: false, muted: false, deafened: false };

const emit = (type, data) => { if (win && !win.isDestroyed()) win.webContents.send('event', { type, data }); };
const showWindow = () => { if (win.isMinimized()) win.restore(); win.show(); win.focus(); };

function createWindow() {
  win = new BrowserWindow({
    width: 380, height: 640, minWidth: 340, minHeight: 440, show: false,
    title: 'Штаб', icon: ICON, backgroundColor: '#14161b', autoHideMenuBar: true,
    webPreferences: { preload: path.join(__dirname, 'preload.js'), backgroundThrottling: false },
  });
  if (!process.argv.includes(FLAG)) win.once('ready-to-show', () => win.show());
  win.webContents.setWindowOpenHandler(({ url }) => {
    const image = url.startsWith(`${ORIGIN}/image.html#blob:${ORIGIN}/`);
    if (!image && url !== `${ORIGIN}/viewer.html`) return { action: 'deny' };
    return {
      action: 'allow',
      overrideBrowserWindowOptions: {
        width: 1120, height: 660, minWidth: 420, minHeight: 260, title: image ? 'Картинка' : 'Демонстрация', icon: ICON,
        backgroundColor: '#000000', autoHideMenuBar: true, parent: undefined,
        webPreferences: { preload: undefined, backgroundThrottling: false },
      },
    };
  });
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.on('close', (e) => {
    if (!quitting && settings.data.closeToTray) { e.preventDefault(); win.hide(); } else if (!quitting) { app.quit(); }
  });
  win.loadURL(`${ORIGIN}/index.html`);
}

function updateTray() {
  if (!tray) return;
  const { inRoom, muted, deafened } = trayState;
  tray.setImage(trayImage(inRoom && (muted || deafened) ? ICON_MUTED : ICON));
  tray.setToolTip(inRoom ? `Штаб — ${deafened ? 'звук выключен' : muted ? 'микрофон выключен' : 'в комнате'}` : 'Штаб');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть', click: showWindow },
    { type: 'separator' },
    { label: 'Выключить микрофон', type: 'checkbox', checked: muted, enabled: inRoom, click: () => emit('command', 'mute') },
    { label: 'Выключить звук', type: 'checkbox', checked: deafened, enabled: inRoom, click: () => emit('command', 'deafen') },
    { label: 'Выйти из комнаты', enabled: inRoom, click: () => emit('command', 'leave') },
    { type: 'separator' },
    { label: 'Закрыть Штаб', click: () => app.quit() },
  ]));
}

async function leaveRoom() {
  const r = room;
  room = null;
  if (blocker !== undefined) { powerSaveBlocker.stop(blocker); blocker = undefined; }
  await r?.stop();
}

async function enterRoom({ nick, state }) {
  await leaveRoom();
  if (!radminInterfaces().length) throw new Error('Radmin VPN не найден. Включите его и попробуйте снова');
  // Копиям с --profile (проверка на одном ПК) сеть не нужна.
  if (!profile && await radminOff()) throw new Error('Radmin VPN не в сети. Откройте его, нажмите кнопку питания и попробуйте снова');
  const r = new Room({ port: settings.data.port, nick, state, known: settings.data.known });
  room = r;
  const live = (fn) => (x) => { if (room === r) fn(x); };
  r.on('message', live((m) => emit('message', m)));
  r.on('status', live((s) => emit('status', s)));
  r.on('known', live((known) => settings.patch({ known })));
  r.on('ended', live((reason) => { leaveRoom(); emit('ended', reason); }));
  try {
    const welcome = await r.start();
    blocker = powerSaveBlocker.start('prevent-app-suspension');
    return welcome;
  } catch (e) {
    if (room === r) await leaveRoom();
    throw e;
  }
}

function applyHotkeys() {
  const h = { ...settings.data.hotkeys };
  if (settings.data.inputMode !== 'ptt') h.ptt = null;
  hotkeys?.set(h);
}

function sourceName(s, all) {
  if (!s.id.startsWith('screen')) return s.name;
  const screens = all.filter((x) => x.id.startsWith('screen'));
  return screens.length > 1 ? `Экран ${screens.indexOf(s) + 1}` : 'Весь экран';
}

function setupIpc() {
  const handle = (ch, fn) => ipcMain.handle(ch, (e, arg) => {
    if (e.senderFrame?.origin !== ORIGIN || e.sender !== win.webContents) throw new Error('forbidden');
    return fn(arg);
  });
  handle('init', () => ({ settings: settings.data, version: app.getVersion(), hotkeysOk: !!hotkeys, autostartOk: autostart.available }));
  handle('settings', (p) => { settings.patch(p); if (p.hotkeys || p.inputMode) applyHotkeys(); });
  // Ошибку возвращаем значением: Electron добавляет к исключениям служебный английский текст.
  handle('enter', (o) => enterRoom(o).then((welcome) => ({ welcome }), (e) => ({ error: e.message })));
  handle('leave', leaveRoom);
  handle('update-check', () => updater.check());
  handle('update-state', () => updater.state);
  handle('update', async () => {
    if (updater.state.status !== 'ready') return updater.download();
    if (await updater.apply(process.ppid, process.argv.slice(1).filter((a) => a !== FLAG))) app.quit();
    return undefined;
  });
  handle('send', (m) => { room?.send(m); });
  handle('sources', async () => (await desktopCapturer.getSources({ types: ['screen', 'window'], thumbnailSize: { width: 320, height: 180 } }))
    .map((s, _i, all) => ({ id: s.id, name: sourceName(s, all), thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL() })));
  handle('pick', (s) => { pickedSource = s; });
  handle('record-hotkey', (single) => hotkeys?.record(single) ?? null);
  handle('tray', (s) => { trayState = s; updateTray(); });
  handle('autostart', (on) => { autostart.set(!!on); settings.patch({ autostart: !!on }); });
  // Ссылки приходят от других участников: открываем только веб-адреса.
  handle('open-link', (url) => { if (/^https?:$/.test(URL.parse(String(url))?.protocol)) return shell.openExternal(String(url)); return undefined; });
}

app.on('second-instance', () => win && showWindow());
app.on('before-quit', () => { quitting = true; });
app.on('will-quit', () => { leaveRoom(); hotkeys?.stop(); settings?.flush(); });
app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_e, wc) => {
  wc.on('before-input-event', (e, i) => { // без перезагрузки страницы: она бы оборвала звонок
    if (i.type === 'keyDown' && ((i.control && i.code === 'KeyR') || i.code === 'F5')) e.preventDefault();
  });
});

app.whenReady().then(() => {
  settings = new Settings(app.getPath('userData'), profile ? null : path.join(app.getPath('appData'), 'Lanline'));
  Menu.setApplicationMenu(app.isPackaged ? null : Menu.buildFromTemplate([{ role: 'viewMenu' }]));

  protocol.handle('shtab', (req) => {
    const file = path.normalize(path.join(RENDERER, decodeURIComponent(new URL(req.url).pathname)));
    if (!file.startsWith(RENDERER + path.sep)) return new Response('', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  const allowed = new Set(['media', 'display-capture', 'speaker-selection', 'fullscreen', 'clipboard-sanitized-write', 'local-network-access', 'local-network', 'loopback-network']);
  const ses = session.defaultSession;
  ses.setPermissionRequestHandler((wc, perm, cb) => cb(allowed.has(perm) && wc.getURL().startsWith(ORIGIN)));
  ses.setPermissionCheckHandler((_wc, perm, origin) => allowed.has(perm) && origin.startsWith(ORIGIN));
  ses.setDisplayMediaRequestHandler((_req, cb) => {
    const s = pickedSource;
    if (!s) return cb({});
    cb({ video: { id: s.id, name: s.name }, ...(s.audio && { audio: 'loopback' }) });
  });

  try {
    const { Hotkeys } = require('./hotkeys');
    hotkeys = new Hotkeys((action, down) => emit('hotkey', { action, down }));
    applyHotkeys();
  } catch (e) { console.error('Глобальные клавиши недоступны:', e.message); }

  updater = new Updater({
    ...pkg.update, current: app.getVersion(), exe: process.env.PORTABLE_EXECUTABLE_FILE,
    fetch: (url, o) => net.fetch(url, o), onState: (s) => emit('update', s),
  });
  updater.watch();
  autostart = new Autostart(app, profile ? null : process.env.PORTABLE_EXECUTABLE_FILE);
  autostart.refresh(settings.data.autostart);

  setupIpc();
  createWindow();
  tray = new Tray(trayImage(ICON));
  tray.on('click', showWindow);
  updateTray();
});
