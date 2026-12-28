'use strict';
// Плохая сеть для e2e: голос двух окон идёт через UDP-ретранслятор, который теряет пакеты или молчит совсем.
const dgram = require('dgram');

class BadNet {
  constructor(ip) { Object.assign(this, { ip, loss: 0, cut: false, mbps: 0, lines: new Map(), socks: new Map() }); }

  // Для каждого настоящего адреса — свой сокет, под которым его видит собеседник.
  _for(addr, port) {
    const key = `${addr}:${port}`;
    if (!this.socks.has(key)) {
      this.socks.set(key, new Promise((resolve) => {
        const s = dgram.createSocket('udp4');
        s.on('error', () => {});
        s.on('message', async (buf, from) => {
          if (this.cut || Math.random() < this.loss) return;
          const out = await this._for(from.address, from.port);
          this._through(from.port, buf.length, () => out.send(buf, port, addr, () => {}));
        });
        s.bind(0, this.ip, () => resolve(s));
      }));
    }
    return this.socks.get(key);
  }

  // Узкий канал mbps с длинной очередью, как у домашнего роутера: пакеты ждут до секунды, потом теряются.
  // Направление определяем по владельцу порта: у каждого окна свой канал на отдачу.
  _through(fromPort, bytes, send) {
    if (!this.mbps) return send();
    const who = this.owner?.(fromPort) ?? 0, now = performance.now();
    if (!this.lines.has(who)) this.lines.set(who, { free: 0, items: [] });
    const line = this.lines.get(who), start = Math.max(now, line.free);
    if (start - now > 1000) return undefined;
    line.free = start + bytes * 8 / this.mbps / 1000;
    line.items.push({ at: start, send }); // строго по очереди: перестановка пакетов сама тормозит передачу
    this.timer ??= setInterval(() => {
      const t = performance.now();
      for (const l of this.lines.values()) while (l.items.length && l.items[0].at <= t) l.items.shift().send();
    }, 1);
    return undefined;
  }

  // Подключает окно; вызывать до входа в комнату.
  async attach({ app, page }) {
    const ports = new Set();
    this.locals = [...(this.locals || []), ports];
    this.owner = (p) => this.locals.findIndex((x) => x.has(p));
    await page.exposeFunction('myPort', (p) => { ports.add(p); });
    await page.exposeFunction('relayPort', async (port) => (await this._for(this.ip, port)).address().port);
    await page.evaluate((ip) => {
      const add = RTCPeerConnection.prototype.addIceCandidate, setLocal = RTCPeerConnection.prototype.setLocalDescription;
      RTCPeerConnection.prototype.setLocalDescription = function (d) {
        this.addEventListener('icecandidate', ({ candidate: c }) => { if (c?.address === ip && c.protocol === 'udp') window.myPort(c.port); });
        return setLocal.call(this, d);
      };
      RTCPeerConnection.prototype.addIceCandidate = async function (c) {
        const f = c.candidate.split(' ');
        if (f[2].toLowerCase() !== 'udp' || f[4] !== ip) return undefined; // остальные пути закрыты
        f[5] = await window.relayPort(Number(f[5]));
        return add.call(this, { ...c, candidate: f.join(' ') });
      };
    }, this.ip);
    // Сигнальные соединения и поиск комнаты: при обрыве соединения замирают, а не закрываются.
    await app.evaluate(() => {
      const net = process.getBuiltinModule('net'), udp = process.getBuiltinModule('dgram').Socket.prototype;
      const socks = new Set();
      let cut = false;
      const track = (s) => { socks.add(s); s.once('close', () => socks.delete(s)); };
      const { connect } = net.Socket.prototype, { emit } = net.Server.prototype, { send, emit: got } = udp;
      net.Socket.prototype.connect = function (...a) {
        if (cut) { setTimeout(() => this.destroy(new Error('нет сети')), 3000); return this; }
        track(this);
        return connect.apply(this, a);
      };
      net.Server.prototype.emit = function (e, s, ...a) {
        if (e === 'connection') { if (cut) { s.destroy(); return true; } track(s); }
        return emit.call(this, e, s, ...a);
      };
      udp.send = function (...a) { return cut ? undefined : send.apply(this, a); };
      udp.emit = function (e, ...a) { return cut && e === 'message' ? true : got.call(this, e, ...a); };
      globalThis.setCut = (on) => { cut = on; for (const s of socks) if (on) { s.cork(); s.pause(); } else { s.uncork(); s.resume(); } };
    });
  }

  // Полный обрыв у одного участника.
  async outage({ app }, on) { this.cut = on; await app.evaluate((_e, v) => globalThis.setCut(v), on); }

  async close() {
    clearInterval(this.timer);
    this.mbps = 0;
    for (const s of this.socks.values()) (await s).close(); }
}

module.exports = { BadNet };
