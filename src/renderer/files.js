// Файлы любого размера в чате. Отправитель показывает карточку, а качает каждый сам, если захочет: напрямую, с диска на диск.
// После обрыва загрузка продолжается с того же места. Отправитель должен оставаться в комнате.
import { Link } from './link.js';
import { Pace } from './pace.js';

const CHUNK = 16 * 1024;
const BLOCK = 1024 * 1024; // столько читаем и пишем на диск за раз
const WINDOW = 8 * BLOCK; // столько может быть в пути: иначе быстрая сеть завалит медленный диск
const BUFFER = 1024 * 1024;
const STALL_MS = 8000;
const SEEN_MS = 6000;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export function sizeText(n) {
  let i = 0;
  while (n >= 1000 && i < 4) { n /= 1024; i++; }
  return `${n.toLocaleString('ru', { maximumFractionDigits: i > 1 && n < 100 ? 1 : 0 })} ${['Б', 'КБ', 'МБ', 'ГБ', 'ТБ'][i]}`;
}
function timeText(s) {
  if (s < 60) return `${Math.max(1, Math.round(s))} с`;
  return s < 3600 ? `${Math.round(s / 60)} мин` : `${Math.floor(s / 3600)} ч ${Math.round(s % 3600 / 60)} мин`;
}
// Имя приходит от другого участника. Невидимые знаки могут выдать .exe за .txt.
const cleanName = (s) => s.replace(/[\p{C}\u2028\u2029]/gu, '').trim().slice(-150) || 'файл';

function card(name, size) {
  const el = document.createElement('div'), title = document.createElement('b'), note = document.createElement('span');
  const bar = document.createElement('progress'), row = document.createElement('div');
  el.className = 'file';
  title.textContent = name;
  bar.hidden = true;
  row.className = 'row';
  el.append(title, ` ${sizeText(size)}`, bar, note, row);
  return {
    el,
    show(text, { part, bad = false, buttons = [] } = {}) {
      if (note.textContent !== text) note.textContent = text;
      note.classList.toggle('bad', bad);
      bar.hidden = part === undefined;
      if (part !== undefined) bar.value = part;
      const key = buttons.map(([t]) => t).join();
      if (row.dataset.key === key) return; // кнопку не пересоздаём под курсором
      row.dataset.key = key;
      row.replaceChildren(...buttons.map(([t, fn]) => { const b = document.createElement('button'); b.type = 'button'; b.textContent = t; b.onclick = fn; return b; }));
    },
  };
}

export class Files {
  // nick(id) — ник участника или undefined, если его нет; onOffer(от кого, карточка); disk — запись на диск в главном процессе
  constructor({ send, nick, onOffer, disk }) {
    Object.assign(this, { sendTo: send, nick, onOffer, disk });
    this.offers = new Map(); // id -> {id, file, card, to, seen, got: участник -> байт}
    this.ups = new Map(); // sid -> раздача одному участнику
    this.downs = new Map(); // `${участник} ${id}` -> чужой файл
    setInterval(() => this._watch(), 1000);
  }

  _say(to, d) { this.sendTo(to, { k: 'file', ...d }); }

  // Идёт ли передача в любую сторону.
  get busy() { return this.ups.size > 0 || [...this.downs.values()].some((t) => t.active); }

  // ---------- Раздача ----------
  // Возвращает карточку для своего чата.
  offer(file, peers) {
    const o = { id: crypto.randomUUID(), file, card: card(file.name, file.size), to: peers, seen: new Set(), got: new Map(), limits: new Map(), at: Date.now() };
    this.offers.set(o.id, o);
    for (const p of peers) this._say(p, { offer: { id: o.id, name: file.name, size: file.size } });
    this._showOffer(o);
    return o.card.el;
  }

  _showOffer(o) {
    const names = (ids) => ids.map((id) => this.nick(id)).filter(Boolean);
    const lines = [];
    for (const [id, got] of o.got) if (this.nick(id)) lines.push(`${this.nick(id)}: ${got >= o.file.size ? 'скачал(а)' : `${Math.floor(got / o.file.size * 100)}%`}`);
    const unseen = Date.now() - o.at > SEEN_MS ? names(o.to.filter((id) => !o.seen.has(id))) : [];
    if (unseen.length) lines.push(`Не видят файл: ${unseen.join(', ')}. Слабая связь или старая версия Штаба`);
    if (!lines.length) lines.push('Друзья могут скачать, пока вы в комнате');
    o.card.show(lines.join('\n'), { buttons: [['Больше не раздавать', () => this._withdraw(o, 'Раздача остановлена')]] });
  }

  _withdraw(o, why) {
    if (!this.offers.delete(o.id)) return;
    for (const u of [...this.ups.values()]) if (u.o === o) u.end();
    for (const p of o.to) this._say(p, { gone: o.id });
    o.card.show(why);
  }

  _serve(peer, id, sid, offset) {
    const o = this.offers.get(id);
    if (!o || !o.to.includes(peer)) return this._say(peer, { gone: id });
    if (typeof sid !== 'string' || !Number.isSafeInteger(offset) || offset < 0 || offset >= o.file.size) return undefined;
    for (const u of [...this.ups.values()]) if (u.o === o && u.peer === peer) u.end();
    const link = new Link({ sid, send: (d) => this._say(peer, { to: 'in', ...d }), onState: (s) => { if (s === 'failed') u.end(); } });
    const pace = new Pace(offset, performance.now(), o.limits.get(peer));
    const u = { peer, o, sid, link, pace, acked: offset, moved: Date.now(), closed: false, end: () => { u.closed = true; this.ups.delete(sid); link.close(); } };
    this.ups.set(sid, u);
    o.got.set(peer, offset);
    const ch = link.pc.createDataChannel('file');
    // «r число» — столько дошло, «w число» — столько записано на диск
    ch.onmessage = ({ data }) => {
      const n = Number(String(data).slice(1));
      if (data[0] === 'r') { if (n <= o.file.size) pace.ack(n); u.moved = Date.now(); return; }
      if (!(n > u.acked && n <= o.file.size)) return;
      u.acked = n;
      u.moved = Date.now();
      o.got.set(peer, n);
      if (n === o.file.size) u.end();
    };
    ch.onclose = u.end;
    ch.onopen = () => this._pump(u, ch, offset).catch((e) => {
      if (u.closed) return;
      console.error('file', e.name);
      if (e.name === 'NotReadableError' || e.name === 'NotFoundError') this._withdraw(o, 'Файл изменён, перемещён или удалён — отправьте его заново');
      else u.end();
    });
    link.offer();
    return undefined;
  }

  async _pump(u, ch, at) {
    const { file } = u.o;
    while (at < file.size) {
      while (at - u.acked > WINDOW - BLOCK) { await sleep(5); if (u.closed) return; }
      const data = await file.slice(at, at + BLOCK).arrayBuffer();
      for (let i = 0; i < data.byteLength; i += CHUNK) {
        const part = data.slice(i, i + CHUNK);
        for (;;) {
          if (u.closed) return;
          const wait = ch.bufferedAmount > BUFFER ? 5 : u.pace.take(part.byteLength, at + i);
          if (!wait) break;
          await sleep(wait);
        }
        ch.send(part);
      }
      at += data.byteLength;
    }
  }

  // ---------- Загрузка ----------
  _offered(from, { id, name, size } = {}) {
    if (typeof id !== 'string' || id.length > 64 || typeof name !== 'string' || !Number.isSafeInteger(size) || size <= 0) return;
    const key = `${from} ${id}`;
    if (this.downs.has(key)) return;
    const t = { key, from, id, name: cleanName(name), size, active: false, written: 0 };
    t.card = card(t.name, size);
    this.downs.set(key, t);
    this._idle(t);
    this._say(from, { seen: id });
    this.onOffer(from, t.card.el);
  }

  _idle(t, text = '', bad = false) { t.card.show(text, { bad, buttons: [['Скачать', () => this._start(t)]] }); }

  async _start(t) {
    if (t.active) return;
    t.active = true;
    t.card.show('Выберите, куда сохранить');
    const r = await this.disk.save({ name: t.name, size: t.size });
    if (r?.id && (t.gone || !this.downs.has(t.key))) { this.disk.abort(r.id); t.active = false; return; } // пока выбирали, файл убрали
    if (!r?.id) { t.active = false; if (!t.gone) this._idle(t, r?.error || '', !!r?.error); return; }
    Object.assign(t, { disk: r.id, written: 0, chain: Promise.resolve(), speed: [] });
    this._ask(t);
  }

  // Просит данные с того места, до которого уже записано.
  async _ask(t) {
    t.link?.close();
    t.link = null;
    const sid = t.sid = crypto.randomUUID();
    t.moved = Date.now();
    await t.chain;
    if (t.sid !== sid || !t.active) return;
    this._say(t.from, { get: t.id, sid, offset: t.written });
    this._showDown(t);
  }

  _connect(t) {
    const link = new Link({
      sid: t.sid, send: (d) => this._say(t.from, { to: 'out', ...d }),
      onState: (s) => { if (s === 'failed' && t.link === link) t.moved = Math.min(t.moved, Date.now() - STALL_MS + 2000); },
    });
    t.link = link;
    link.pc.ondatachannel = ({ channel: ch }) => {
      ch.binaryType = 'arraybuffer';
      let got = t.written, parts = [], size = 0, telling = null;
      // По этим ответам отправитель подбирает скорость. Не чаще раза в 10 мс, но последний кусок подтверждаем обязательно:
      // иначе отправитель ждал бы ответа, а мы — данных.
      const tell = () => { telling = null; if (ch.readyState === 'open') ch.send(`r${got}`); };
      let told = 0;
      ch.onmessage = ({ data }) => {
        if (t.link !== link || !t.active) return;
        t.moved = Date.now();
        if (!(data instanceof ArrayBuffer) || got + data.byteLength > t.size) return this._stop(t, 'Получены неверные данные', true);
        got += data.byteLength;
        size += data.byteLength;
        parts.push(data);
        const now = performance.now();
        if (now - told > 10) { told = now; clearTimeout(telling); tell(); } else telling ??= setTimeout(tell, 10);
        if (size < BLOCK && got < t.size) return undefined;
        const block = new Uint8Array(size), at = got - size;
        let i = 0;
        for (const p of parts) { block.set(new Uint8Array(p), i); i += p.byteLength; }
        parts = [];
        size = 0;
        t.chain = t.chain.then(async () => {
          if (!t.active) return;
          const { error } = await this.disk.write({ id: t.disk, at, data: block });
          if (!t.active) return;
          if (error) { this._stop(t, error, true); return; }
          t.written = at + block.byteLength;
          if (ch.readyState === 'open') ch.send(`w${t.written}`);
          if (t.written === t.size) await this._finish(t);
        });
        return undefined;
      };
    };
  }

  async _finish(t) {
    t.active = false;
    const { error } = await this.disk.done(t.disk);
    setTimeout(() => t.link?.close(), 3000); // даём дойти последнему подтверждению
    if (error) this._idle(t, error, true);
    else t.card.show('Скачан', { buttons: [['Показать в папке', () => this.disk.show(t.disk)]] });
  }

  _stop(t, text, bad = false) {
    const was = t.active;
    t.active = false;
    t.sid = null;
    t.link?.close();
    t.link = null;
    if (was && t.disk) this.disk.abort(t.disk);
    if (t.gone) t.card.show(text, { bad }); else this._idle(t, text, bad);
  }

  // Файл больше не раздают. Уже скачанный остаётся как есть.
  _gone(t, why) {
    if (t.gone) return;
    t.gone = true;
    if (t.active || t.written < t.size) this._stop(t, t.active ? `${why}, загрузка прервана` : why, t.active);
  }

  _showDown(t) {
    const now = Date.now(), s = t.speed;
    s.push([now, t.written]);
    while (s.length > 2 && now - s[0][0] > 5000) s.shift();
    const rate = (t.written - s[0][1]) / Math.max(1, now - s[0][0]) * 1000;
    const waiting = now - t.moved > 4000;
    const text = waiting ? 'Связь прервалась, продолжим с того же места' : rate > 0 ? `${sizeText(rate)}/с · осталось ${timeText((t.size - t.written) / rate)}` : 'Подключаемся…';
    t.card.show(`${sizeText(t.written)} из ${sizeText(t.size)} · ${text}`, { part: t.written / t.size, buttons: [['Отменить', () => this._stop(t, 'Загрузка отменена')]] });
  }

  // ---------- Общее ----------
  // Как доходит голос до участников: [{id, report}].
  voice(rows) { for (const u of this.ups.values()) u.pace.voice(rows.find((r) => r.id === u.peer)?.report); }

  _watch() {
    for (const u of [...this.ups.values()]) {
      if (!u.pace.stuck()) continue;
      console.info('file', 'передача встала, начинаем заново', Math.round(u.pace.next / 1000), 'КБ/с');
      u.o.limits.set(u.peer, u.pace.next);
      u.end();
      this._say(u.peer, { again: u.sid });
    }
    for (const u of [...this.ups.values()]) if (Date.now() - u.moved > STALL_MS * 4) u.end(); // получатель попросит снова
    for (const o of this.offers.values()) this._showOffer(o);
    for (const t of this.downs.values()) {
      if (!t.active || !t.disk || !t.sid) continue;
      if (Date.now() - t.moved > STALL_MS) this._ask(t); else this._showDown(t);
    }
  }

  receive(from, d) {
    if (d.offer) this._offered(from, d.offer);
    else if (d.seen) { const o = this.offers.get(d.seen); if (o?.to.includes(from)) o.seen.add(from); }
    else if (d.gone) { const t = this.downs.get(`${from} ${d.gone}`); if (t) this._gone(t, 'Отправитель убрал файл'); }
    else if (d.again) { const t = [...this.downs.values()].find((x) => x.from === from && x.sid === d.again && x.active); if (t) this._ask(t); }
    else if (d.get) this._serve(from, d.get, d.sid, d.offset);
    else if (d.to === 'out') { const u = this.ups.get(d.sid); if (u?.peer === from) u.link.receive(d); }
    else if (d.to === 'in' && typeof d.sid === 'string') {
      const t = [...this.downs.values()].find((x) => x.from === from && x.sid === d.sid && x.active);
      if (!t) return;
      if (!t.link && d.desc?.type === 'offer') this._connect(t);
      t.link?.receive(d);
    }
  }

  // Участник ушёл.
  drop(peer) {
    for (const u of [...this.ups.values()]) if (u.peer === peer) u.end();
    for (const t of this.downs.values()) if (t.from === peer) this._gone(t, 'Отправитель вышел');
  }

  clear() {
    for (const o of [...this.offers.values()]) this._withdraw(o, '');
    for (const t of this.downs.values()) this._gone(t, 'Вы вышли из комнаты');
    this.downs.clear();
  }
}
