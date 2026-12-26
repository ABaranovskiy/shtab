'use strict';
// Комната без выделенного хоста. Кто первый — держит сигнальный сервер, остальные его находят.
// Хост вышел или пропал — сервер поднимает следующий; две комнаты, встретившись, сливаются.
// Голос при этом не рвётся: он идёт напрямую между участниками.
const { EventEmitter } = require('events');
const { randomUUID } = require('crypto');
const { startServer, PROTOCOL } = require('./server');
const { RoomClient } = require('./client');
const { findRooms, announce, better } = require('./discovery');

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Room extends EventEmitter {
  // События: message, status ('online'|'reconnecting'), ended (причина), known (адреса участников)
  constructor({ port, nick, state, known = [], bind, interfaces, stepMs = 2000, probeMs = 5000, waitMs = 700, serverOpts }) {
    super();
    Object.assign(this, { port, nick, state, known, bind, interfaces, stepMs, probeMs, waitMs, serverOpts });
    this.id = randomUUID();
    this.token = randomUUID();
    this.local = bind || '127.0.0.1';
    this.members = new Set();
    this.stopped = false;
  }

  get hosting() { return !!this.server; }

  _find(ask) { return findRooms({ port: this.port, targets: this.known, interfaces: this.interfaces, waitMs: this.waitMs, ask }); }

  // Находит комнату или создаёт свою.
  start() { return this._enter({ first: [], rank: 0, initial: true }); }

  async _enter({ first, rank, initial }) {
    const began = Date.now();
    let candidates = first;
    while (!this.stopped) {
      for (const c of candidates) {
        const w = await this._join(c.address, c.port).catch((e) => { if (e.refused) throw e; });
        if (this.stopped) break;
        if (w) return w;
      }
      if (this.stopped) break;
      const rooms = await this._find({});
      const same = rooms.filter((r) => r.v === PROTOCOL);
      if (initial && rooms.length && !same.length) throw new Error('Версии программы не совпадают — обновите Штаб у всех участников');
      // Комната есть, но войти не вышло: пробуем ещё пару раз, потом открываем свою (позже сольются).
      const late = Date.now() - began >= rank * this.stepMs;
      if ((!same.length && late) || (candidates.length && candidates !== first && Date.now() - began > 10000 + rank * this.stepMs)) return this._host();
      candidates = same;
    }
    throw new Error('Отменено');
  }

  async _join(address, port) {
    const c = new RoomClient({ host: address, port, id: this.id, token: this.token, nick: this.nick, state: this.state });
    c.on('message', (m) => { if (this.client === c) this._onMessage(m); });
    c.on('lost', () => { if (this.client === c) this._recover({ first: [{ address, port }] }); });
    this.client = c; // сообщения могут прийти сразу следом за welcome
    const w = await c.connect();
    if (this.stopped) { c.close(true); throw new Error('Отменено'); }
    this.members = new Set([w.you.id, ...w.peers.map((p) => p.id)]);
    this.hostId = w.host;
    this._know([address, ...w.peers.map((p) => p.addr)]);
    return w;
  }

  async _host() {
    const opts = { ...this.serverOpts, host: this.bind, hostId: this.id };
    let server;
    try { server = await startServer(this.port, opts); }
    catch (e) {
      if (e.code !== 'EADDRINUSE') throw new Error(`Не удалось открыть порт ${this.port}: ${e.message}`);
      // Порт занят на этом же ПК: либо там уже комната, либо чужая программа.
      const w = await this._join(this.local, this.port).catch(() => null);
      if (w) return w;
      server = await startServer(0, opts);
    }
    if (this.stopped) { await server.close(); throw new Error('Отменено'); }
    this.server = server;
    this.roomId = randomUUID();
    this.seen = new Map();
    this._quiet = announce({ port: this.port, host: this.bind, info: () => ({ v: PROTOCOL, ...this._info(), port: server.port }) });
    this._schedule(server, Math.min(1000, this.probeMs));
    return this._join(this.local, server.port);
  }

  _info() { return { room: this.roomId, n: this.server.count() }; }

  _schedule(server, ms) { this._probe = setTimeout(() => this._probeOthers(server), ms); }

  // Пока держим комнату, ищем другие и решаем, кому переехать.
  async _probeOthers(server) {
    const rooms = (await this._find({ room: this.roomId })).filter((r) => r.v === PROTOCOL);
    if (this.server !== server) return;
    for (const r of rooms) {
      const times = (this.seen.get(r.room) || 0) + 1;
      this.seen.set(r.room, times);
      // Должны были переехать они, но не переезжают — значит, не видят нас (брандмауэр). Идём сами.
      if (better(r, this._info()) || times >= 4) return this._moveTo(r);
    }
    this._schedule(server, this.probeMs);
  }

  _moveTo({ address, port }) {
    this._dropServer((s) => s.close({ t: 'moved', address, port }));
  }

  _dropServer(how) {
    const s = this.server;
    if (!s) return undefined;
    this.server = null;
    clearTimeout(this._probe);
    this._quiet();
    return how(s);
  }

  _onMessage(m) {
    if (m.t === 'closed') return this._recover({ first: [] });
    if (m.t === 'moved') return this._recover({ first: [{ address: String(m.address), port: Number(m.port) }] });
    if (m.t === 'peer') { this.members.add(m.peer.id); this._know([m.peer.addr]); }
    if (m.t === 'leave') this.members.delete(m.id);
    this.emit('message', m);
  }

  async _recover({ first }) {
    if (this.stopped) return;
    this.client?.close();
    this.client = null;
    if (this.server) this._dropServer((s) => s.close());
    this.emit('status', 'reconnecting');
    // Очередь на роль хоста: у всех одинаковая, поэтому сервер поднимает кто-то один.
    const queue = [...this.members].filter((id) => id !== this.hostId).sort();
    const rank = Math.max(0, queue.indexOf(this.id));
    for (;;) {
      try {
        const w = await this._enter({ first, rank });
        if (this.stopped || !this.client?.online) return; // связь снова сменилась — этим занят новый _recover
        this.emit('status', 'online');
        this.emit('message', w);
        return;
      } catch (e) {
        if (this.stopped) return;
        if (e.refused) { this.stop(); this.emit('ended', e.message); return; }
        await sleep(2000);
      }
    }
  }

  _know(list) {
    const fresh = list.filter((a) => typeof a === 'string' && a.startsWith('26.') && !this.known.includes(a));
    if (!fresh.length) return;
    this.known = [...fresh, ...this.known].slice(0, 30);
    this.emit('known', this.known);
  }

  send(m) {
    if (m.t === 'state') this.state = m.state;
    return this.client?.send(m);
  }

  stop() {
    if (this.stopped) return undefined;
    this.stopped = true;
    this.client?.close(true);
    return this._dropServer((s) => s.close());
  }
}

module.exports = { Room };
