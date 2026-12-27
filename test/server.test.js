'use strict';
const test = require('node:test');
const assert = require('node:assert');
const WebSocket = require('ws');
const { startServer, MAX_PEERS } = require('../src/main/server');
const { RoomClient } = require('../src/main/client');
const { randomUUID } = require('crypto');

const opts = { host: '127.0.0.1', graceMs: 1000, pingMs: 200 };
const mk = (port, nick) => {
  const c = new RoomClient({ host: '127.0.0.1', port, nick, state: {}, id: randomUUID(), token: randomUUID() });
  c.log = [];
  c.on('message', (m) => c.log.push(m));
  return c;
};
const until = async (fn, ms = 4000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { const v = fn(); if (v) return v; await new Promise((r) => setTimeout(r, 10)); }
  throw new Error('не дождались: ' + fn);
};

test('вход, одинаковые ники, пересылка сигналов, состояние, выход', async () => {
  const s = await startServer(0, opts);
  const a = mk(s.port, 'Вася'), b = mk(s.port, 'вася');
  const wa = await a.connect(), wb = await b.connect();
  assert.equal(wa.peers.length, 0);
  assert.equal(wb.peers[0].id, a.id);
  assert.equal(wb.you.nick, 'вася (2)');
  assert.ok(!JSON.stringify(wb).includes(a.token), 'токен не должен утекать');
  await until(() => a.log.find((m) => m.t === 'peer' && m.peer.id === b.id));
  a.send({ t: 'signal', to: b.id, data: { x: 1 } });
  assert.deepEqual(await until(() => b.log.find((m) => m.t === 'signal')), { t: 'signal', from: a.id, data: { x: 1 } });
  b.send({ t: 'state', state: { muted: true } });
  await until(() => a.log.find((m) => m.t === 'peer' && m.peer.state.muted));
  b.close(true);
  await until(() => a.log.find((m) => m.t === 'leave' && m.id === b.id), 500);
  a.close(true); await s.close();
});

test('обрыв связи: участник возвращается с тем же id, остальные не видят выхода', async () => {
  const s = await startServer(0, opts);
  const a = mk(s.port, 'A'), b = mk(s.port, 'B');
  await a.connect(); await b.connect();
  const lost = new Promise((r) => b.once('lost', r));
  b.ws.terminate();
  await lost;
  const w = await b.connect();
  assert.equal(w.you.id, b.id);
  await new Promise((r) => setTimeout(r, 1200));
  assert.ok(!a.log.some((m) => m.t === 'leave'));
  a.close(true); b.close(true); await s.close();
});

test('пропавший участник удаляется после паузы', async () => {
  const s = await startServer(0, opts);
  const a = mk(s.port, 'A'), b = mk(s.port, 'B');
  await a.connect(); await b.connect();
  b.closed = true; b.ws.terminate();
  await until(() => a.log.find((m) => m.t === 'leave' && m.id === b.id));
  a.close(true); await s.close();
});

test('пропавшие не считаются, а перезапущенная программа сразу заменяет прежнюю запись', async () => {
  const s = await startServer(0, { ...opts, graceMs: 60000 });
  const a = mk(s.port, 'A'), b = mk(s.port, 'B');
  await a.connect(); await b.connect();
  b.closed = true; b.ws.terminate();
  await until(() => s.count() === 1);
  assert.ok(!a.log.some((m) => m.t === 'leave'));
  const again = mk(s.port, 'B');
  const w = await again.connect();
  assert.equal(w.you.nick, 'B');
  assert.deepEqual(w.peers.map((p) => p.id), [a.id]);
  await until(() => a.log.find((m) => m.t === 'leave' && m.id === b.id));
  a.close(true); again.close(true); await s.close();
});

test('закрытие комнаты, отказ при заполнении, чужой token, Origin', async () => {
  const s = await startServer(0, opts);
  const all = Array.from({ length: MAX_PEERS }, (_, i) => mk(s.port, 'P' + i));
  await Promise.all(all.map((c) => c.connect()));
  await assert.rejects(mk(s.port, 'лишний').connect(), /заполнена/);
  const thief = mk(s.port, 'вор'); thief.id = all[0].id;
  await assert.rejects(thief.connect(), /Некорректный/);
  await assert.rejects(new Promise((ok, no) => {
    const w = new WebSocket(`ws://127.0.0.1:${s.port}`, { origin: 'https://evil.example' }); w.on('open', ok); w.on('error', no);
  }), /401/);
  await s.close();
  await until(() => all[0].log.some((m) => m.t === 'closed'));
  all.forEach((c) => c.close());
  await assert.rejects(mk(s.port, 'поздно').connect());
});
