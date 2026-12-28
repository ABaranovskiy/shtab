'use strict';
const test = require('node:test');
const assert = require('node:assert');
const { pathToFileURL } = require('url');
const path = require('path');
const load = () => import(pathToFileURL(path.join(__dirname, '../src/renderer/throttle.js')).href);

const feed = (t, loss, n, from = t.at) => { for (let i = 1; i <= n; i++) t.report(loss, from + i * 5000); return t.factor; };

test('потери голоса уменьшают битрейт видео, без потерь он возвращается', async () => {
  const { Throttle } = await load();
  const t = new Throttle();
  assert.equal(feed(t, 0.1, 1), 0.5);
  assert.equal(feed(t, 0.1, 1), 0.25);
  assert.equal(feed(t, 0.03, 5), 0.25, 'при небольших потерях ждём');
  assert.equal(feed(t, 0, 1), 0.25, 'один чистый отчёт ещё ничего не значит');
  assert.ok(feed(t, 0, 3) > 0.25);
  assert.equal(feed(t, 0, 60), 1);
});

test('повторный опрос того же отчёта не считается', async () => {
  const { Throttle } = await load();
  const t = new Throttle();
  assert.equal(t.report(0.1, 5000), true);
  assert.equal(t.report(0.1, 5000), false);
  assert.equal(t.factor, 0.5);
});

test('если снижение не помогает, картинку не держим плохой', async () => {
  const { Throttle } = await load();
  const t = new Throttle();
  assert.equal(feed(t, 0.1, 3), 0.15);
  assert.equal(feed(t, 0.1, 2), 0.5);
  assert.equal(feed(t, 0.1, 10), 0.5, 'пауза перед новой попыткой');
  assert.ok(feed(t, 0.1, 27) < 0.5, 'после паузы пробуем снова');
});
