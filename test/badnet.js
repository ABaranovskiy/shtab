'use strict';
// Плохая сеть для e2e: голос двух окон идёт через UDP-ретранслятор, который теряет пакеты или молчит совсем.
const dgram = require('dgram');

class BadNet {
  constructor(ip) { Object.assign(this, { ip, loss: 0, cut: false, socks: new Map() }); }

  // Для каждого настоящего адреса — свой сокет, под которым его видит собеседник.
  _for(addr, port) {
    const key = `${addr}:${port}`;
    if (!this.socks.has(key)) {
      this.socks.set(key, new Promise((resolve) => {
        const s = dgram.createSocket('udp4');
        s.on('error', () => {});
        s.on('message', async (buf, from) => {
          if (this.cut || Math.random() < this.loss) return;
          (await this._for(from.address, from.port)).send(buf, port, addr, () => {});
        });
        s.bind(0, this.ip, () => resolve(s));
      }));
    }
    return this.socks.get(key);
  }

  // Подключает окно; вызывать до входа в комнату.
  async attach({ app, page }) {
    await page.exposeFunction('relayPort', async (port) => (await this._for(this.ip, port)).address().port);
    await page.evaluate((ip) => {
      const add = RTCPeerConnection.prototype.addIceCandidate;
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

  async close() { for (const s of this.socks.values()) (await s).close(); }
}

module.exports = { BadNet };
