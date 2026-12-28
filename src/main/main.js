'use strict';
const { app, BrowserWindow, Menu, Tray, clipboard, desktopCapturer, dialog, ipcMain, nativeImage, net, powerSaveBlocker, protocol, session, shell } = require('electron');
const os = require('os');
const path = require('path');
const { pathToFileURL } = require('url');
const { Room } = require('./room');
const { radminInterfaces } = require('./discovery');
const { radminOff } = require('./radmin');
const { Settings } = require('./settings');
const { Updater } = require('./updater');
const { Autostart, FLAG } = require('./autostart');
const { Log } = require('./log');
const { Overlay } = require('./overlay');
const { Downloads } = require('./downloads');
const pkg = require('../../package.json');

// --profile=имя: отдельные настройки и второй экземпляр на том же ПК (для проверки).
const profile = process.argv.find((a) => a.startsWith('--profile='))?.slice(10).replace(/[^\w-]/g, '');
app.setPath('userData', path.join(app.getPath('appData'), profile ? `Shtab-${profile}` : 'Shtab'));
if (!app.requestSingleInstanceLock()) app.exit(0);

const log = new Log(app.getPath('userData'));
{
  const { error } = console;
  console.error = (...a) => { error(...a); log.write('main', ...a); };
}
process.on('uncaughtExceptionMonitor', (e) => log.write('main', 'сбой', e));
process.on('unhandledRejection', (e) => console.error('unhandledRejection', e));
log.write('main', `запуск ${app.getVersion()}`);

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

let win, tray, settings, hotkeys, room, blocker, updater, autostart, overlay, flashTimer, downloads;
let quitting = false;
let inTray = process.argv.includes(FLAG); // окно спрятано, кнопки на панели задач нет
let pickedSource = null;
let trayState = { inRoom: false, muted: false, deafened: false };

const emit = (type, data) => { if (win && !win.isDestroyed()) win.webContents.send('event', { type, data }); };
const showWindow = () => { inTray = false; if (win.isMinimized()) win.restore(); win.show(); win.focus(); };

// Окно перед глазами. Свёрнутое окно Electron может считать активным, поэтому одного isFocused мало.
const inFront = () => win.isFocused() && win.isVisible() && !win.isMinimized();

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
    if (!quitting && settings.data.closeToTray) { e.preventDefault(); inTray = true; win.hide(); } else if (!quitting) { app.quit(); }
  });
  win.on('focus', () => { stopFlash(); overlay.update(); });
  for (const e of ['blur', 'minimize', 'restore', 'hide', 'show']) win.on(e, () => overlay.update());
  win.loadURL(`${ORIGIN}/index.html`);
}

// Сообщение в чате, а окно не на виду. У свёрнутого в трей окна нет кнопки на панели задач — мигает значок в трее.
function flash() {
  if (!settings.data.flash || inFront()) return;
  if (!inTray) { win.flashFrame(true); return; }
  if (flashTimer) return;
  let on = false;
  flashTimer = setInterval(() => { on = !on; tray.setImage(on ? nativeImage.createEmpty() : trayIcon()); }, 600);
}
function stopFlash() {
  win.flashFrame(false);
  clearInterval(flashTimer);
  flashTimer = null;
  tray?.setImage(trayIcon());
}

function setOverlay(on) {
  settings.patch({ overlay: on });
  overlay.update();
  if (on) overlay.notify('Оверлей включён');
  updateTray();
  emit('settings', { overlay: on });
}

// Сведения для разбора неполадок. Без ников, адресов и названий устройств: отчёт отправляют в общий чат.
async function diagnostics(client) {
  const { nick, known, volumes, mic, out, ...rest } = settings.data;
  const text = [
    `Штаб ${app.getVersion()}${app.isPackaged ? '' : ' (из исходников)'}, Windows ${os.release()}, Electron ${process.versions.electron}`,
    `Память: ${Math.round(os.totalmem() / 2 ** 30)} ГБ, ядер: ${os.cpus().length}, работает ${Math.round(process.uptime() / 60)} мин`,
    `Radmin: адаптеров ${radminInterfaces().length}, ${await radminOff() ? 'сеть выключена' : 'сеть включена или состояние неизвестно'}`,
    `Комната: ${!room ? 'нет' : room.hosting ? 'держит этот компьютер' : 'держит другой участник'}, знакомых адресов: ${known.length}`,
    `Устройства: микрофон ${mic ? 'выбран' : 'по умолчанию'}, вывод ${out ? 'выбран' : 'по умолчанию'}`,
    `Настройки: ${JSON.stringify(rest)}`,
    `Состояние: ${JSON.stringify(client, null, 1)}`,
    '', 'Журнал:', log.tail(150),
  ].join('\n');
  clipboard.writeText(log.redact(text));
}

const trayIcon = () => trayImage(trayState.inRoom && (trayState.muted || trayState.deafened) ? ICON_MUTED : ICON);

function updateTray() {
  if (!tray) return;
  const { inRoom, muted, deafened } = trayState;
  tray.setImage(trayIcon());
  tray.setToolTip(inRoom ? `Штаб — ${deafened ? 'звук выключен' : muted ? 'микрофон выключен' : 'в комнате'}` : 'Штаб');
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Открыть', click: showWindow },
    { type: 'separator' },
    { label: 'Выключить микрофон', type: 'checkbox', checked: muted, enabled: inRoom, click: () => emit('command', 'mute') },
    { label: 'Выключить звук', type: 'checkbox', checked: deafened, enabled: inRoom, click: () => emit('command', 'deafen') },
    { label: 'Оверлей поверх игр', type: 'checkbox', checked: settings.data.overlay, click: () => setOverlay(!settings.data.overlay) },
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
  r.on('status', live((s) => { log.write('room', s); emit('status', s); }));
  r.on('known', live((known) => settings.patch({ known })));
  r.on('ended', live((reason) => { log.write('room', 'закрыта:', reason); leaveRoom(); emit('ended', reason); }));
  try {
    const welcome = await r.start();
    log.write('room', r.hosting ? 'создана' : 'вход', `участников: ${welcome.peers.length + 1}`);
    blocker = powerSaveBlocker.start('prevent-app-suspension');
    return welcome;
  } catch (e) {
    log.write('room', 'войти не удалось:', e.message);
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
  handle('settings', (p) => {
    settings.patch(p);
    if (p.hotkeys || p.inputMode) applyHotkeys();
    if ('overlay' in p) { overlay.update(); updateTray(); }
    if (p.overlay || p.overlayPos) overlay.notify('Оверлей будет здесь');
  });
  handle('overlay', (s) => overlay.set(s));
  handle('overlay-toggle', () => setOverlay(!settings.data.overlay));
  handle('flash', flash);
  downloads = new Downloads(async (name) => {
    const r = await dialog.showSaveDialog(win, { title: 'Сохранить файл', defaultPath: path.join(app.getPath('downloads'), name) });
    return r.canceled ? undefined : r.filePath;
  });
  handle('file-save', (o) => downloads.save(o));
  handle('file-write', (o) => downloads.write(o));
  handle('file-done', (id) => downloads.done(id));
  handle('file-abort', (id) => downloads.abort(id));
  // Только показываем в папке: сами полученные файлы не запускаем.
  handle('file-show', (id) => { const p = downloads.pathOf(id); if (p) shell.showItemInFolder(p); });
  handle('diagnostics', diagnostics);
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
    .filter((s) => s.id !== overlay.sourceId)
    .map((s, _i, all) => ({ id: s.id, name: sourceName(s, all), thumb: s.thumbnail.isEmpty() ? null : s.thumbnail.toDataURL() })));
  handle('pick', (s) => { pickedSource = s; });
  handle('record-hotkey', (single) => hotkeys?.record(single) ?? null);
  handle('tray', (s) => { trayState = s; updateTray(); });
  handle('autostart', (on) => { autostart.set(!!on); settings.patch({ autostart: !!on }); });
  // Ссылки приходят от других участников: открываем только веб-адреса.
  handle('open-link', (url) => { if (/^https?:$/.test(URL.parse(String(url))?.protocol)) return shell.openExternal(String(url)); return undefined; });
}

app.on('second-instance', () => win && showWindow());
app.on('before-quit', () => { quitting = true; overlay?.stop(); });
app.on('will-quit', () => { downloads?.stop(); clearInterval(flashTimer); leaveRoom(); hotkeys?.stop(); settings?.flush(); });
app.on('window-all-closed', () => app.quit());
app.on('web-contents-created', (_e, wc) => {
  wc.on('console-message', ({ level, message }) => { if (level !== 'debug') log.write(`окно, ${level}`, message); });
  wc.on('render-process-gone', (_ev, d) => log.write('окно', `процесс завершился: ${d.reason}, код ${d.exitCode}`));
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

  overlay = new Overlay({ url: `${ORIGIN}/overlay.html`, settings: settings.data, hidden: () => win.isDestroyed() || inFront() });
  setupIpc();
  createWindow();
  tray = new Tray(trayImage(ICON));
  tray.on('click', showWindow);
  updateTray();
});
