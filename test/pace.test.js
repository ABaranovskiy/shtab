'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { pathToFileURL } = require('url');
const path = require('path');
const load = () => import(pathToFileURL(path.join(__dirname, '../src/renderer/pace.js')).href);
const CHUNK = 16384;

// Канал с очередью: mbps, задержка туда-обратно rtt мс, случайная помеха в отметках времени до jitter мс.
function link(Pace, { mbps, rtt, jitter = 0, seconds = 40, change }) {
  const p = new Pace(0, 0), acks = [], queue = [];
  let at = 0, free = 0, got = 0, next = 0;
  for (let now = 0; now < seconds * 1000; now++) {
    if (change && now === change.at) ({ mbps = mbps, rtt = rtt } = change);
    while (acks.length && acks[0][0] <= now) p.ack(acks.shift()[1], now);
    while (next <= now) {
      const wait = p.take(CHUNK, at, now);
      if (wait) { next = now + Math.max(1, wait); break; }
      at += CHUNK;
      free = Math.max(now, free) + CHUNK * 8 / mbps / 1000;
      const back = Math.max(acks.at(-1)?.[0] || 0, free + rtt + Math.random() * jitter);
      acks.push([back, at]);
    }
    if (now > seconds * 500) { got ||= p.got; queue.push(Math.max(0, free - now)); }
  }
  queue.sort((a, b) => a - b);
  return { used: (p.got - got) * 8 / (seconds * 500) / 1000 / mbps, typical: queue[queue.length >> 1], worst: queue[Math.floor(queue.length * 0.99)] };
}

test('файл использует канал, но не копит в нём очередь', async () => {
  const { Pace } = await load();
  const bad = [];
  for (const c of [{ mbps: 5, rtt: 30 }, { mbps: 20, rtt: 5 }, { mbps: 20, rtt: 80, jitter: 10 }, { mbps: 100, rtt: 40, jitter: 5 }, { mbps: 200, rtt: 5 },
    { mbps: 50, rtt: 20, change: { at: 10000, mbps: 10 } }, { mbps: 20, rtt: 20, change: { at: 5000, rtt: 150 } }]) {
    const r = link(Pace, c), text = `${JSON.stringify(c)} → занято ${(r.used * 100).toFixed(0)}%, очередь ${r.typical.toFixed(0)} мс, худшая ${r.worst.toFixed(0)}`;
    if (process.env.SHOW) console.log(text);
    if (!(r.used > 0.6 && r.typical < 80 && r.worst < 160)) bad.push(text);
  }
  assert.deepEqual(bad, []);
});

test('застрявшая передача замечается, следующая попытка медленнее', async () => {
  const { Pace } = await load();
  const p = new Pace(0, 0);
  let at = 0;
  for (let t = 0; t < 1000; t++) { if (!p.take(CHUNK, at, t)) { at += CHUNK; p.ack(at, t + 0.5); } }
  assert.equal(p.stuck(9000), false, 'всё дошло — ждать нечего');
  p.take(CHUNK, at, 9000);
  assert.equal(p.stuck(10000), false);
  assert.equal(p.stuck(12000), true);
  assert.ok(p.next < p.peak);
  assert.ok(new Pace(0, 0, 5e5).rate <= 5e5);
});

test('потери голоса сбавляют скорость, один отчёт — один раз', async () => {
  const { Pace } = await load();
  const p = new Pace(), was = p.rate;
  p.voice({ loss: 0.01, at: 1 });
  assert.equal(p.rate, was);
  p.voice({ loss: 0.1, at: 2 });
  p.voice({ loss: 0.1, at: 2 });
  assert.equal(p.rate, was * 0.6);
});
