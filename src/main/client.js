'use strict';
// Одно подключение к сигнальному серверу. Переподключением и выбором хоста занимается room.js.
const { EventEmitter } = require('events');
const WebSocket = require('ws');
const { PROTOCOL } = require('./server');

class RoomClient extends EventEmitter {
  // События: message (сообщение сервера), lost (связь оборвалась)
  constructor({ host, port, id, token, nick, state, silenceMs = 13000, timeoutMs = 4000 }) {
    super();
    Object.assign(this, { host, port, id, token, nick, state, silenceMs, timeoutMs });
  }

  connect() {
    return new Promise((resolve, reject) => {
      let ws;
      try { ws = new WebSocket(`ws://${this.host}:${this.port}`, { handshakeTimeout: this.timeoutMs, maxPayload: 256 * 1024, perMessageDeflate: false }); }
      catch (e) { return reject(e); }
      this.ws = ws;
      let refusal = null;
      const alive = (ms = this.silenceMs) => { clearTimeout(this._silence); this._silence = setTimeout(() => ws.terminate(), ms); };
      ws.on('open', () => {
        alive(this.timeoutMs);
        ws.send(JSON.stringify({ t: 'hello', v: PROTOCOL, id: this.id, token: this.token, nick: this.nick, state: this.state }));
      });
      ws.on('ping', () => { if (this.online) alive(); });
      ws.on('error', () => {});
      ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw); } catch { return; }
        if (this.closed) return;
        if (m.t === 'refuse') { refusal = Object.assign(new Error(String(m.reason)), { refused: true }); return; }
        if (m.t === 'welcome') { this.online = true; alive(); resolve(m); return; }
        alive();
        this.emit('message', m);
      });
      ws.on('close', () => {
        clearTimeout(this._silence);
        const was = this.online;
        this.online = false;
        if (!was) reject(refusal || new Error('Не удалось подключиться'));
        else if (!this.closed) this.emit('lost');
      });
    });
  }

  send(m) {
    if (!this.online || this.ws.readyState !== 1) return false;
    this.ws.send(JSON.stringify(m));
    return true;
  }

  close(bye) {
    if (bye) this.send({ t: 'bye' });
    this.closed = true;
    this.ws?.close();
  }
}

module.exports = { RoomClient };
