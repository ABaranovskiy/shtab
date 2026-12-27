import { AudioEngine } from './audio.js';
import { VoiceMesh } from './voice.js';
import { ScreenShare, ScreenViewer, PRESETS, CODECS, bitrateOf } from './screen.js';

const $ = (id) => document.getElementById(id);
const api = window.shtab;
const { settings: S, version, hotkeysOk } = await api.init();
const save = (p) => { Object.assign(S, p); api.saveSettings(p); };

const audio = new AudioEngine();
const people = new Map(); // id -> {id, nick, state, el}
let me = null; // {id, nick} пока в комнате
let online = false;
let muted = false, deafened = false, pttDown = false, pttTimer;
let dropTimers = new Map();

const signal = (to, data) => { if (online) api.send({ t: 'signal', to, data }); };
const mesh = new VoiceMesh({
  send: signal,
  onTrack: (id, track) => audio.attachPeer(id, track, volumeFor(people.get(id)?.nick)),
  onDrop: (id) => audio.detachPeer(id),
  onChange: () => renderPeople(),
});
const share = new ScreenShare({ send: signal, onStop: () => { pushState(); renderShare(); }, onViewers: () => renderShare() });
const viewer = new ScreenViewer({
  send: signal,
  isOnline: () => online,
  volumeOf: (nick) => pref(nick).s ?? 1,
  saveVolume: (nick, s) => setPref(nick, { s }),
  sinkId: () => outId,
  isDeafened: () => deafened,
  onChange: () => renderPeople(),
});

// ---------- Мелочи ----------
let toastTimer;
function toast(text, ms = 5000) {
  $('toast').textContent = text;
  $('toast').hidePopover();
  $('toast').showPopover(); // поверх открытого диалога
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => $('toast').hidePopover(), ms);
}
const icon = (el, name) => el.querySelector('use').setAttribute('href', `#i-${name}`);
const pref = (nick) => S.volumes[(nick || '').toLowerCase()] || {};
const setPref = (nick, p) => { const k = nick.toLowerCase(); save({ volumes: { ...S.volumes, [k]: { ...S.volumes[k], ...p } } }); };
const volumeFor = (nick) => { const p = pref(nick); return p.m ? 0 : p.v ?? 1; };
const tabs = (map, current) => { for (const [id, v] of Object.entries(map)) $(id).setAttribute('aria-selected', String(v === current)); };

// ---------- Устройства ----------
let outId = '';
let micLabel = null;
let micBusy = Promise.resolve();

async function devices(kind) {
  return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === kind && d.deviceId !== 'communications');
}
// id может смениться после переустановки драйвера — тогда ищем по имени.
const resolveDevice = (list, saved) => (saved && (list.find((d) => d.deviceId === saved.id) || list.find((d) => d.label === saved.label))) || null;

function openMic() {
  micBusy = micBusy.then(async () => {
    const list = await devices('audioinput');
    const dev = resolveDevice(list, S.mic);
    micLabel = (dev || list.find((d) => d.deviceId === 'default') || list[0])?.label ?? null;
    try {
      const track = await audio.openMic({ deviceId: dev?.deviceId, aec: S.aec, ns: S.ns, agc: S.agc });
      track.onended = () => openMic();
      mesh.setTrack(track);
    } catch (e) {
      console.error('mic', e.name, e.message);
      mesh.setTrack(null);
      toast(list.length ? 'Микрофон недоступен: проверьте доступ к нему в параметрах Windows' : 'Микрофон не найден. Вы слышите других, но вас не слышно');
    }
    applyMic();
  });
  return micBusy;
}

async function applyOutput() {
  const dev = resolveDevice(await devices('audiooutput'), S.out);
  outId = dev?.deviceId || '';
  await audio.setOutput(outId).catch((e) => toast(`Не удалось включить устройство вывода: ${e.message}`));
  viewer.each((ui) => ui.setSink(outId));
}

let devTimer;
navigator.mediaDevices.addEventListener('devicechange', () => {
  clearTimeout(devTimer);
  devTimer = setTimeout(async () => {
    applyOutput();
    if (audio.micStream || me) {
      const list = await devices('audioinput');
      const now = (resolveDevice(list, S.mic) || list.find((d) => d.deviceId === 'default') || list[0])?.label ?? null;
      if (now !== micLabel || !audio.micStream) openMic();
    }
    if ($('settings').open) fillDevices();
  }, 500);
});

// ---------- Микрофон / звук ----------
function applyMic() {
  const live = !muted && !deafened && (S.inputMode !== 'ptt' || pttDown);
  const t = audio.micStream?.getAudioTracks()[0];
  if (t) t.enabled = live;
}
function pushState() {
  const state = { muted: muted || deafened, deafened, share: share.id };
  if (me) api.send({ t: 'state', state });
  api.tray({ inRoom: !!me, muted: muted || deafened, deafened });
}
function setAudioState(m, d) {
  muted = m; deafened = d;
  applyMic();
  audio.setDeafened(deafened);
  viewer.each((ui) => ui.setDeafened(deafened));
  pushState();
  renderControls();
  renderPeople();
}
// Включение микрофона при выключенном звуке включает и звук.
const toggleMute = () => (deafened ? setAudioState(false, false) : setAudioState(!muted, false));
const toggleDeafen = () => setAudioState(muted, !deafened);

function onPtt(down) {
  clearTimeout(pttTimer);
  if (down) { pttDown = true; applyMic(); }
  else pttTimer = setTimeout(() => { pttDown = false; applyMic(); }, 200); // чтобы не обрезать конец фразы
}

// ---------- Вход ----------
let early = null; // события, пришедшие раньше, чем экран комнаты готов
$('enterForm').onsubmit = async (e) => {
  e.preventDefault();
  const nick = $('nick').value.trim(), ip = $('friendIp').value.trim();
  if (!nick) { $('enterError').textContent = 'Введите никнейм'; return; }
  if (ip && !/^\d{1,3}(\.\d{1,3}){3}$/.test(ip)) { $('enterError').textContent = 'IP выглядит как 26.12.34.56'; return; }
  save({ nick, ...(ip && { known: [ip, ...S.known.filter((x) => x !== ip)] }) });
  $('enterBtn').disabled = true;
  $('enterBtn').textContent = 'Ищем друзей…';
  $('enterError').textContent = '';
  muted = deafened = pttDown = false;
  audio.setDeafened(false);
  if (!audio.micStream) await openMic();
  early = [];
  const { welcome, error } = await api.enter({ nick, state: { muted: false, deafened: false, share: null } });
  $('enterBtn').disabled = false;
  $('enterBtn').textContent = 'Подключиться';
  if (error) { early = null; $('enterError').textContent = error; audio.closeMic(); return; }
  me = welcome.you;
  mesh.myId = me.id;
  setOnline(true);
  $('start').hidden = true;
  $('room').hidden = false;
  onWelcome(welcome);
  setAudioState(false, false);
  renderShare();
  const queued = early;
  early = null;
  queued.forEach(onRoomEvent);
};
function setOnline(v) {
  online = mesh.online = v;
  $('roomStatus').textContent = v ? '' : 'Восстанавливаем связь. Голос продолжает работать.';
}

function leaveUi(reason) {
  if (!me) return;
  viewer.clear();
  share.stop(true);
  mesh.clear();
  for (const t of dropTimers.values()) clearTimeout(t);
  dropTimers.clear();
  people.clear();
  $('people').replaceChildren();
  me = null;
  setOnline(false);
  audio.closeMic();
  for (const d of document.querySelectorAll('dialog[open]')) d.close();
  $('room').hidden = true;
  $('start').hidden = false;
  $('enterError').textContent = reason || '';
  api.tray({ inRoom: false, muted: false, deafened: false });
}
async function leave() { leaveUi(); await api.leave(); }

// ---------- Участники ----------
function onWelcome(w) {
  me = w.you;
  const present = new Set(w.peers.map((p) => p.id));
  w.peers.forEach(onPeer);
  // После перезапуска связи остальные могли ещё не вернуться — не рвём с ними голос сразу.
  for (const id of people.keys()) if (!present.has(id) && !dropTimers.has(id)) dropTimers.set(id, setTimeout(onLeave, 15000, id));
}
function onPeer(p) {
  clearTimeout(dropTimers.get(p.id));
  dropTimers.delete(p.id);
  const old = people.get(p.id);
  if (old) Object.assign(old, p); else people.set(p.id, { ...p });
  mesh.add(p.id);
  viewer.sync(p.id, p.state.share);
  renderPeople();
}
function onLeave(id) {
  dropTimers.delete(id);
  const p = people.get(id);
  if (!p) return;
  people.delete(id);
  mesh.remove(id);
  share.drop(id);
  viewer.close(id);
  p.el?.remove();
  renderPeople();
}

function row(p) {
  if (p.el) return p.el;
  const el = $('personTpl').content.firstElementChild.cloneNode(true);
  p.el = el;
  $('people').append(el);
  if (p.self) { el.querySelector('.vol').remove(); el.querySelector('.watch').remove(); return el; }
  const range = el.querySelector('input'), out = el.querySelector('output');
  range.setAttribute('aria-label', `Громкость: ${p.nick}`);
  const show = () => { range.value = Math.round((pref(p.nick).v ?? 1) * 100); out.textContent = `${range.value}%`; };
  show();
  range.oninput = () => { setPref(p.nick, { v: range.value / 100, m: false }); show(); audio.setPeerVolume(p.id, volumeFor(p.nick)); renderPeople(); };
  range.ondblclick = () => { range.value = 100; range.oninput(); };
  el.querySelector('.pmute').onclick = () => { setPref(p.nick, { m: !pref(p.nick).m }); audio.setPeerVolume(p.id, volumeFor(p.nick)); renderPeople(); };
  el.querySelector('.watch').onclick = () => viewer.open(p.id, p.nick, p.state.share);
  return el;
}
const flagIcon = (name, title) => {
  const s = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  s.setAttribute('role', 'img'); s.setAttribute('aria-label', title);
  const u = document.createElementNS('http://www.w3.org/2000/svg', 'use');
  u.setAttribute('href', `#i-${name}`);
  s.append(u);
  return s;
};
let self = null;
function renderPeople() {
  if (!me) return;
  if (!self?.el?.isConnected) self = { self: true };
  $('alone').hidden = people.size > 0;
  self.nick = me.nick;
  self.state = { muted: muted || deafened, deafened };
  for (const p of [self, ...people.values()]) {
    const el = row(p);
    el.querySelector('.nick').textContent = p.nick;
    const flags = [];
    if (p.self) flags.push('вы'); else if (!mesh.connected(p.id)) flags.push('соединение…');
    if (p.state.muted) flags.push(flagIcon('mic-off', 'Микрофон выключен'));
    if (p.state.deafened) flags.push(flagIcon('sound-off', 'Звук выключен'));
    el.querySelector('.flags').replaceChildren(...flags);
    if (p.self) continue;
    const lm = !!pref(p.nick).m;
    el.classList.toggle('lmuted', lm);
    icon(el.querySelector('.pmute'), lm ? 'sound-off' : 'sound');
    el.querySelector('.pmute').title = lm ? 'Снова слышать' : 'Заглушить у себя';
    el.querySelector('.watch').hidden = !p.state.share;
  }
}
function renderControls() {
  const m = muted || deafened;
  const set = (id, off, on, offName, onTitle, offTitle) => {
    const b = $(id);
    b.classList.toggle('off', off);
    icon(b, off ? offName : on);
    b.title = off ? offTitle : onTitle;
    b.setAttribute('aria-label', b.title);
  };
  set('bMic', m, 'mic', 'mic-off', 'Выключить микрофон', 'Включить микрофон');
  set('bDeaf', deafened, 'sound', 'sound-off', 'Выключить звук', 'Включить звук');
}
setInterval(() => {
  if (me) {
    self?.el?.classList.toggle('speaking', audio.micSpeaking());
    for (const p of people.values()) p.el?.classList.toggle('speaking', audio.peerSpeaking(p.id));
  }
  if ($('settings').open) {
    if (!me) audio.micSpeaking();
    const l = audio.micMeter?.level || 0;
    $('micLevel').firstElementChild.style.transform = `scaleX(${l ? Math.max(0, Math.min(1, 1 + Math.log10(l) / 3)) : 0})`;
  }
}, 80);

// ---------- Демонстрация ----------
function buildQuality(root) {
  root.className = 'quality';
  root.innerHTML = '<label class="field">Качество<select class="q"></select></label><label class="field">Кодек<select class="c"></select></label><label class="field rate"><span></span><input type="range" min="1" max="50"></label>';
  const q = root.querySelector('.q'), c = root.querySelector('.c'), r = root.querySelector('.rate input'), t = root.querySelector('.rate span');
  for (const [k, p] of Object.entries(PRESETS)) q.add(new Option(p.label, k));
  for (const [k, l] of Object.entries(CODECS)) c.add(new Option(l, k));
  const show = () => { q.value = S.share.preset; c.value = S.share.codec; r.value = bitrateOf(S.share); t.textContent = `Битрейт: ${r.value} Мбит/с на каждого зрителя`; };
  const change = (p) => { save({ share: { ...S.share, ...p } }); qualities.forEach((f) => f()); share.update(S.share); };
  q.onchange = () => change({ preset: q.value });
  c.onchange = () => change({ codec: c.value });
  r.oninput = () => { t.textContent = `Битрейт: ${r.value} Мбит/с на каждого зрителя`; };
  r.onchange = () => change({ bitrates: { ...S.share.bitrates, [S.share.preset]: Number(r.value) } });
  show();
  return show;
}
const qualities = [...document.querySelectorAll('[data-quality]')].map(buildQuality);

let sources = [], picked = null, kind = 'screen';
function renderSources() {
  tabs({ tabScreens: 'screen', tabWindows: 'window' }, kind);
  const list = sources.filter((s) => s.id.startsWith(kind));
  $('sources').replaceChildren(...list.map((s) => {
    const b = document.createElement('button');
    b.type = 'button';
    b.setAttribute('aria-pressed', String(picked?.id === s.id));
    const img = document.createElement(s.thumb ? 'img' : 'div');
    if (s.thumb) { img.src = s.thumb; img.alt = ''; } else img.className = 'noimg';
    const name = document.createElement('span');
    name.textContent = name.title = s.name;
    b.append(img, name);
    b.onclick = () => { picked = s; renderSources(); };
    b.ondblclick = () => $('startShare').click();
    return b;
  }));
  $('startShare').disabled = !picked;
}
async function openPicker() {
  picked = null;
  sources = [];
  $('shareAudio').checked = S.share.audio;
  renderSources();
  $('picker').showModal();
  sources = await api.sources();
  picked = sources.find((s) => s.id.startsWith('screen')) || null;
  renderSources();
}
$('tabScreens').onclick = () => { kind = 'screen'; renderSources(); };
$('tabWindows').onclick = () => { kind = 'window'; renderSources(); };
$('startShare').onclick = async () => {
  if (!picked) return;
  $('startShare').disabled = true;
  save({ share: { ...S.share, audio: $('shareAudio').checked } });
  try {
    const { echo } = await share.start(picked, structuredClone(S.share));
    if (!me) return share.stop(true); // пока выбирали, комната закрылась
    if (echo) toast('Эта версия Windows не умеет отделять голоса от звука игры: зрители могут слышать себя', 9000);
    else if (S.share.audio && !share.audio) toast('Звук компьютера захватить не удалось, показываем без него');
    $('picker').close();
    pushState();
  } catch (e) {
    console.error('share', e);
    toast('Не удалось начать показ. Возможно, окно уже закрыто');
  }
  $('startShare').disabled = false;
  renderShare();
};
$('stopShare').onclick = () => share.stop();
$('bScreen').onclick = () => (share.stream ? share.stop() : openPicker());
function renderShare() {
  const on = !!share.stream;
  $('sharePanel').hidden = !on;
  $('bScreen').classList.toggle('on', on);
  $('bScreen').title = on ? 'Остановить показ' : 'Показать экран';
  $('bScreen').setAttribute('aria-label', $('bScreen').title);
  const names = share.viewers.map((id) => people.get(id)?.nick).filter(Boolean);
  $('viewers').textContent = names.length ? `Зрителей: ${names.length}` : 'Пока никто не смотрит';
  $('viewers').title = names.join(', ');
}

// ---------- Настройки ----------
async function fillDevices() {
  for (const [id, k, key] of [['sMic', 'audioinput', 'mic'], ['sOut', 'audiooutput', 'out']]) {
    const list = await devices(k);
    const sel = $(id);
    sel.replaceChildren(new Option('По умолчанию (как в Windows)', ''), ...list.filter((d) => d.deviceId !== 'default').map((d) => new Option(d.label || 'Без названия', d.deviceId)));
    sel.value = resolveDevice(list, S[key])?.deviceId || '';
    sel.onchange = async () => {
      save({ [key]: sel.value ? { id: sel.value, label: sel.selectedOptions[0].text } : null });
      if (key === 'mic') openMic(); else applyOutput();
    };
  }
}
const HK = [...document.querySelectorAll('[data-hk]')];
const renderHk = () => HK.forEach((b) => { b.textContent = S.hotkeys[b.dataset.hk]?.label || 'Не назначена'; b.disabled = !hotkeysOk; });
for (const b of HK) {
  b.onclick = async () => {
    b.textContent = 'Нажмите клавишу…';
    b.blur();
    recording = true;
    const r = await api.recordHotkey(b.dataset.hk === 'ptt');
    recording = false;
    if (r) save({ hotkeys: { ...S.hotkeys, [b.dataset.hk]: r } });
    renderHk();
  };
}
let recording = false;
addEventListener('keydown', (e) => { if (recording) { e.preventDefault(); e.stopPropagation(); } }, true);
for (const d of document.querySelectorAll('dialog')) d.addEventListener('cancel', (e) => { if (recording) e.preventDefault(); });
for (const b of document.querySelectorAll('[data-hkx]')) b.onclick = () => { save({ hotkeys: { ...S.hotkeys, [b.dataset.hkx]: null } }); renderHk(); };

async function openSettings() {
  for (const [id, k] of [['sAec', 'aec'], ['sNs', 'ns'], ['sAgc', 'agc']]) {
    $(id).checked = S[k];
    $(id).onchange = () => { save({ [k]: $(id).checked }); openMic(); };
  }
  for (const r of document.querySelectorAll('[name=mode]')) {
    r.checked = r.value === S.inputMode;
    r.onchange = () => {
      save({ inputMode: r.value });
      pttDown = false;
      applyMic();
      if (r.value === 'ptt' && !S.hotkeys.ptt) toast('Назначьте клавишу «Говорить» ниже');
    };
  }
  $('sTray').checked = S.closeToTray;
  $('sTray').onchange = () => save({ closeToTray: $('sTray').checked });
  $('version').textContent = `Штаб ${version}`;
  renderHk();
  $('checkResult').textContent = '';
  $('settings').showModal();
  if (!audio.micStream) await openMic(); // чтобы был виден уровень
  fillDevices();
}
$('settings').addEventListener('close', () => { if (!me) micBusy.then(() => { if (!me) audio.closeMic(); }); });
$('startSettings').onclick = $('bGear').onclick = openSettings;
for (const b of document.querySelectorAll('[data-close]')) b.onclick = () => b.closest('dialog').close();
$('bMic').onclick = toggleMute;
$('bDeaf').onclick = toggleDeafen;
$('bLeave').onclick = leave;

// ---------- Обновление ----------
let updateWanted = false;
function renderUpdate(u) {
  const box = $('update'), b = box.querySelector('button');
  box.hidden = u.status === 'none';
  box.querySelector('span').textContent = u.error ? `Не удалось обновить: ${u.error}`
    : u.status === 'downloading' ? `Загружаем версию ${u.version}: ${u.percent}%`
      : u.status === 'ready' ? `Версия ${u.version} загружена` : `Вышла версия ${u.version}`;
  b.hidden = u.status === 'downloading';
  b.textContent = u.status === 'ready' ? 'Перезапустить' : u.error ? 'Повторить' : 'Обновить';
  // Вне комнаты перезапускаемся сразу, в комнате разговор не прерываем — ждём нажатия.
  if (u.status === 'ready' && updateWanted && !me && !early) api.update();
}
$('update').querySelector('button').onclick = () => { updateWanted = true; api.update(); };
api.updateState().then(renderUpdate);
$('checkUpdate').onclick = async () => {
  $('checkUpdate').disabled = true;
  $('checkResult').textContent = 'Проверяем…';
  const { result, version: v, error } = await api.updateCheck();
  $('checkResult').textContent = {
    latest: 'У вас последняя версия',
    available: `Вышла версия ${v}. Кнопка «Обновить» — вверху главного окна`,
    busy: `Версия ${v} уже загружается или загружена`,
    off: 'Обновление работает только в Shtab.exe',
    error: `Не удалось проверить: ${error}`,
  }[result];
  $('checkUpdate').disabled = false;
};

// ---------- События главного процесса ----------
api.onEvent(({ type, data }) => {
  if (type === 'update') return renderUpdate(data);
  if (type === 'hotkey') {
    if (data.action === 'ptt') onPtt(data.down);
    else if (data.down && me) (data.action === 'mute' ? toggleMute : toggleDeafen)();
  }
  if (early) early.push({ type, data }); else if (me) onRoomEvent({ type, data });
});
function onRoomEvent({ type, data }) {
  if (!me) return;
  if (type === 'command') ({ mute: toggleMute, deafen: toggleDeafen, leave })[data]?.();
  else if (type === 'ended') leaveUi(data);
  else if (type === 'status') { setOnline(data === 'online'); if (data === 'online') pushState(); }
  else if (type === 'message') {
    if (data.t === 'welcome') onWelcome(data);
    else if (data.t === 'peer') onPeer(data.peer);
    else if (data.t === 'leave') onLeave(data.id);
    else if (data.t === 'signal' && data.data) {
      const d = data.data;
      if (d.k === 'voice') mesh.receive(data.from, d);
      else if (d.k === 'screen') (d.role === 'viewer' ? share : viewer).receive(data.from, d);
    }
  }
}

$('nick').value = S.nick;
renderControls();
applyOutput();
window.debugApp = { audio, mesh, share, viewer, people, S }; // для автотестов
