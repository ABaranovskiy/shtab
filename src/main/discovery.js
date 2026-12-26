'use strict';
// Поиск комнаты в сети: широковещательный UDP-запрос по адаптеру Radmin + прямые запросы на знакомые адреса.
const dgram = require('dgram');
const os = require('os');

const TAG = 'shtab';
const parse = (buf) => { try { const m = JSON.parse(buf); return m?.tag === TAG ? m : null; } catch { return null; } };

function radminInterfaces() {
  return Object.entries(os.networkInterfaces()).flatMap(([name, list]) => list
    .filter((a) => a.family === 'IPv4' && !a.internal && (a.address.startsWith('26.') || /radmin/i.test(name))));
}

function broadcastOf({ address, netmask }) {
  const m = netmask.split('.').map(Number);
  return address.split('.').map((x, i) => (Number(x) & m[i]) | (~m[i] & 255)).join('.');
}

// Возвращает [{address, port, room, n, v}], лучшая комната первой.
// from — локальные адреса, с которых спрашиваем; targets — дополнительные адреса.
function findRooms({ port, targets = [], ask = {}, waitMs = 700, interfaces = radminInterfaces() }) {
  return new Promise((resolve) => {
    const found = new Map();
    const socks = [];
    const msg = Buffer.from(JSON.stringify({ tag: TAG, q: 1, ...ask }));
    for (const itf of interfaces) {
      const s = dgram.createSocket('udp4');
      socks.push(s);
      s.on('error', () => {});
      s.on('message', (buf, r) => {
        const m = parse(buf);
        if (!m || m.q || typeof m.room !== 'string' || !Number.isInteger(m.port) || m.port < 1 || m.port > 65535) return;
        if (m.room !== ask.room && !found.has(m.room)) found.set(m.room, { address: r.address, port: m.port, room: m.room, n: Number(m.n) || 0, v: m.v });
      });
      s.bind(0, itf.address, () => {
        s.setBroadcast(true);
        const to = new Set([broadcastOf(itf), '255.255.255.255', ...targets]);
        const shoot = () => { for (const t of to) s.send(msg, port, t, () => {}); };
        shoot();
        s.again = setTimeout(shoot, waitMs / 3); // UDP может потеряться
      });
    }
    setTimeout(() => {
      for (const s of socks) { clearTimeout(s.again); try { s.close(); } catch { /* не открылся */ } }
      resolve([...found.values()].sort((a, b) => (better(a, b) ? -1 : 1)));
    }, waitMs);
  });
}

// Какая из двух комнат остаётся при слиянии: где больше людей, при равенстве — меньший id.
const better = (a, b) => (a.n !== b.n ? a.n > b.n : a.room < b.room);

// Отвечает ищущим, пока мы держим комнату. Если порт занят, нас просто не найдут — тогда мы сами найдём других.
function announce({ port, host, info }) {
  const s = dgram.createSocket('udp4');
  s.on('error', () => { try { s.close(); } catch { /* уже закрыт */ } });
  s.on('message', (buf, r) => {
    if (!parse(buf)?.q) return;
    s.send(JSON.stringify({ tag: TAG, ...info() }), r.port, r.address, () => {});
  });
  s.bind(port, host);
  return () => { try { s.close(); } catch { /* уже закрыт */ } };
}

module.exports = { findRooms, announce, better, radminInterfaces };
