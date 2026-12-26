'use strict';
// Каждый «компьютер» — свой адрес 127.0.0.x.
const test = require('node:test');
const assert = require('node:assert');
const { Room } = require('../src/main/room');

let nextPort = 18100;
const setup = (n) => {
  const port = nextPort++;
  const ips = Array.from({ length: n }, (_, i) => `127.0.0.${i + 2}`);
  return ips.map((ip, i) => {
    const r = new Room({
      port, nick: 'P' + i, state: {}, bind: ip, known: ips.filter((x) => x !== ip),
      interfaces: [{ address: ip, netmask: '255.255.255.255' }], stepMs: 400, probeMs: 400, waitMs: 200, serverOpts: { graceMs: 1000, pingMs: 200 },
    });
    r.log = [];
    r.on('message', (m) => r.log.push(m));
    return r;
  });
};
const until = async (what, fn, ms = 8000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) { if (fn()) return; await new Promise((r) => setTimeout(r, 20)); }
  throw new Error('не дождались: ' + what);
};
// Все в одной комнате, и сервер ровно один.
const together = (rooms) => until('все вместе', () => rooms.filter((r) => r.hosting).length === 1
  && rooms.find((r) => r.hosting).server.count() === rooms.length && rooms.every((r) => r.client?.online));
const stopAll = (rooms) => Promise.all(rooms.map((r) => r.stop()));

test('первый создаёт комнату, второй её находит', async () => {
  const [a, b] = setup(2);
  await a.start();
  const w = await b.start();
  assert.ok(a.hosting && !b.hosting);
  assert.equal(w.peers[0].id, a.id);
  await stopAll([a, b]);
});

test('все нажали кнопку одновременно — сходятся в одну комнату', async () => {
  const rooms = setup(4);
  await Promise.all(rooms.map((r) => r.start()));
  await together(rooms);
  await stopAll(rooms);
});

test('хост вышел — комната живёт дальше, его убирают из списка', async () => {
  const [a, b, c] = setup(3);
  await a.start(); await b.start(); await c.start();
  await a.stop();
  await together([b, c]);
  assert.ok(b.log.some((m) => m.t === 'leave' && m.id === a.id));
  assert.ok(!b.log.some((m) => m.t === 'leave' && m.id === c.id));
  await stopAll([b, c]);
});

test('хост аварийно пропал и вернулся', async () => {
  const [a, b, c] = setup(3);
  await a.start(); await b.start(); await c.start();
  a.stopped = true; a.client.close();
  a._dropServer((s) => s.kill());
  await together([b, c]);
  a.stopped = false;
  await a.start();
  await together([a, b, c]);
  await stopAll([a, b, c]);
});

test('комнату не видно из-за брандмауэра — её хост сам переходит к остальным', async () => {
  const [a, b, c] = setup(3);
  // b не видит комнату a. У a больше людей, поэтому по правилам ждать пришлось бы его.
  const filter = (r, ok) => { const f = r._find.bind(r); r._find = async (q) => (await f(q)).filter(ok); };
  let hidden = true;
  filter(b, (x) => x.address !== '127.0.0.2');
  filter(a, () => !hidden);
  filter(c, (x) => !hidden || x.address === '127.0.0.2');
  await b.start(); await a.start(); await c.start();
  assert.ok(a.hosting && b.hosting);
  hidden = false;
  await together([a, b, c]);
  assert.ok(b.hosting);
  await stopAll([a, b, c]);
});
