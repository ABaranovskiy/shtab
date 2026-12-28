'use strict';
const test = require('node:test');
const assert = require('node:assert');
const fs = require('fs'), path = require('path'), vm = require('vm');
const dir = path.join(__dirname, '../src/renderer');

function load() {
  let Processor;
  vm.runInNewContext(fs.readFileSync(path.join(dir, 'denoise.js'), 'utf8'), {
    WebAssembly, Float32Array, Uint8Array, AudioWorkletProcessor: class {}, registerProcessor: (_n, c) => { Processor = c; },
  });
  return new Processor({ processorOptions: { module: new WebAssembly.Module(fs.readFileSync(path.join(dir, 'rnnoise/rnnoise.wasm'))) } });
}
function run(p, x) {
  const y = new Float32Array(x.length);
  for (let i = 0; i + 128 <= x.length; i += 128) p.process([[x.subarray(i, i + 128)]], [[y.subarray(i, i + 128)]]);
  return y;
}
const rms = (a) => Math.sqrt(a.reduce((s, v) => s + v * v, 0) / a.length);

test('ровный шум и щелчки подавляются, тишина остаётся тишиной', () => {
  const x = Float32Array.from({ length: 48000 * 4 }, (_, i) => (Math.random() - 0.5) * 0.04 + (i % 9600 < 300 ? (Math.random() - 0.5) * 0.4 : 0));
  const y = run(load(), x), tail = 48000 * 2;
  const db = 20 * Math.log10(rms(y.subarray(tail)) / rms(x.subarray(tail)));
  assert.ok(db < -30, `подавлено всего ${db.toFixed(1)} дБ`);
  assert.ok(rms(run(load(), new Float32Array(48000))) < 1e-7);
});

test('микрофон без входа не ломает обработку', () => {
  const y = new Float32Array(128);
  const p = load();
  for (let i = 0; i < 20; i++) assert.equal(p.process([[]], [[y]]), true);
});
