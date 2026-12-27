'use strict';
// Сигнальный сервер: список участников + пересылка SDP/ICE. Медиа через него не идёт.
const { WebSocketServer } = require('ws');

const PROTOCOL = 2;
const MAX_PEERS = 10;
const MISSED_PINGS = 3; // столько проверок подряд без ответа — соединение мертво

const cleanNick = (v) =>
  String(v ?? '').replace(/[\u0000-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim().slice(0, 24) || 'Игрок';
const cleanState = (s) => ({ muted: !!s?.muted, deafened: !!s?.deafened, share: typeof s?.share === 'string' ? s.share.slice(0, 64) : null });

function startServer(port, { graceMs = 45000, pingMs = 4000, host, hostId = null } = {}) {
  return new Promise((resolve, reject) => {
    const peers = new Map(); // id -> {id, nick, token, state, ws, graceTimer}
    const wss = new WebSocketServer({
      port, host, maxPayload: 256 * 1024,
      // Браузеры всегда шлют Origin, наш клиент — нет: сайты не смогут зайти в комнату.
      verifyClient: ({ req }) => !req.headers.origin,
    });

    const send = (ws, msg) => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg)); };
    const pub = (p) => ({ id: p.id, nick: p.nick, state: p.state, addr: p.addr });
    const broadcast = (msg, exceptId) => { for (const p of peers.values()) if (p.id !== exceptId) send(p.ws, msg); };
    const drop = (p, lost) => {
      clearTimeout(p.graceTimer);
      if (peers.get(p.id) !== p) return;
      peers.delete(p.id);
      broadcast({ t: 'leave', id: p.id, ...(lost && { lost: true }) }); // lost — не вышел сам, а пропал
    };
    const uniqueNick = (nick, id) => {
      const taken = new Set([...peers.values()].filter((p) => p.id !== id).map((p) => p.nick.toLowerCase()));
      let out = nick;
      for (let i = 2; taken.has(out.toLowerCase()); i++) out = `${nick} (${i})`;
      return out;
    };

    wss.on('connection', (ws, req) => {
      const addr = String(req.socket.remoteAddress || '').replace(/^::ffff:/, '');
      let me = null;
      ws.missed = 0;
      const helloTimer = setTimeout(() => ws.terminate(), 5000);
      const refuse = (reason) => { send(ws, { t: 'refuse', reason }); ws.close(); };
      ws.on('pong', () => { ws.missed = 0; });
      ws.on('error', () => {});
      ws.on('message', (raw) => {
        let m;
        try { m = JSON.parse(raw); } catch { return; }
        if (!m || typeof m !== 'object') return;

        if (!me) {
          if (m.t !== 'hello') return;
          clearTimeout(helloTimer);
          if (m.v !== PROTOCOL) return refuse('Версии программы не совпадают — обновите Штаб у всех участников');
          if (typeof m.id !== 'string' || !/^[\w-]{8,64}$/.test(m.id) || typeof m.token !== 'string') return refuse('Некорректный запрос');
          const old = peers.get(m.id);
          if (old) {
            if (old.token !== m.token) return refuse('Некорректный запрос');
            clearTimeout(old.graceTimer);
            const prev = old.ws;
            old.ws = ws;
            old.addr = addr;
            old.state = cleanState(m.state);
            me = old;
            if (prev && prev !== ws) prev.terminate();
          } else {
            // Программу перезапустили после сбоя: прежняя запись с того же компьютера больше не нужна.
            const nick = cleanNick(m.nick).toLowerCase();
            for (const p of [...peers.values()]) if (!p.ws && p.addr === addr && p.nick.toLowerCase() === nick) drop(p);
            if (peers.size >= MAX_PEERS) return refuse('Комната заполнена');
            me = { id: m.id, token: m.token.slice(0, 64), nick: uniqueNick(cleanNick(m.nick), m.id), state: cleanState(m.state), ws, addr };
            peers.set(me.id, me);
          }
          send(ws, { t: 'welcome', host: hostId, you: pub(me), peers: [...peers.values()].filter((p) => p !== me).map(pub) });
          broadcast({ t: 'peer', peer: pub(me) }, me.id);
          return;
        }

        if (m.t === 'state') {
          me.state = cleanState(m.state);
          broadcast({ t: 'peer', peer: pub(me) }, me.id);
        } else if (m.t === 'signal') {
          send(peers.get(m.to)?.ws, { t: 'signal', from: me.id, data: m.data });
        } else if (m.t === 'bye') {
          drop(me);
          ws.close();
        }
      });
      ws.on('close', () => {
        clearTimeout(helloTimer);
        if (!me || me.ws !== ws) return;
        me.ws = null;
        // Даём время переподключиться: голос p2p при этом не рвётся.
        me.graceTimer = setTimeout(drop, graceMs, me, true);
      });
    });

    const pinger = setInterval(() => {
      for (const ws of wss.clients) {
        if (ws.missed++ >= MISSED_PINGS) { ws.terminate(); continue; }
        ws.ping();
      }
    }, pingMs);

    wss.once('error', (e) => { clearInterval(pinger); reject(e); });
    wss.once('listening', () => {
      wss.on('error', () => {});
      resolve({
        port: wss.address().port,
        // Только те, кто на связи: иначе при слиянии комнат победит та, от которой все отвалились.
        count: () => [...peers.values()].filter((p) => p.ws).length,
        // Без аргумента хост уходит совсем; {t:'moved'} — комната переезжает к другому хосту.
        close: (last) => new Promise((done) => {
          clearInterval(pinger);
          for (const p of peers.values()) clearTimeout(p.graceTimer);
          if (!last && hostId) broadcast({ t: 'leave', id: hostId }, hostId);
          broadcast(last || { t: 'closed' });
          for (const ws of wss.clients) ws.close();
          setTimeout(() => { for (const ws of wss.clients) ws.terminate(); }, 300);
          wss.close(() => done());
        }),
        // Аварийное отключение без уведомления — для тестов переподключения.
        kill: () => new Promise((done) => {
          clearInterval(pinger);
          for (const p of peers.values()) clearTimeout(p.graceTimer);
          for (const ws of wss.clients) ws.terminate();
          wss.close(() => done());
        }),
        dropConnections: () => { for (const ws of wss.clients) ws.terminate(); },
      });
    });
  });
}

module.exports = { startServer, PROTOCOL, MAX_PEERS };
