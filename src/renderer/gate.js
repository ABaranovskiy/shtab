// Активация по голосу: пропускает микрофон, только когда он громче порога.
// Звук задержан на 30 мс, чтобы не съедать начало слова, пока порог срабатывает.
const DELAY = Math.round(sampleRate * 0.03);
const HOLD = Math.round(sampleRate * 0.4);
const SMOOTH = 1 - Math.exp(-1 / (sampleRate * 0.005));
const ATTACK = 1 / (sampleRate * 0.005);
const RELEASE = 1 / (sampleRate * 0.05);

registerProcessor('gate', class extends AudioWorkletProcessor {
  static get parameterDescriptors() { return [{ name: 'threshold', defaultValue: 0.01, minValue: 0, maxValue: 1, automationRate: 'k-rate' }]; }

  constructor() {
    super();
    this.ring = new Float32Array(DELAY);
    this.pos = this.power = this.gain = this.hold = 0;
    this.open = false;
  }

  process([input], [output], { threshold }) {
    const x = input[0], y = output[0];
    // Закрываем чуть ниже порога, чтобы голос на границе не дробился.
    const on = threshold[0] ** 2, off = on / 4;
    for (let i = 0; i < y.length; i++) {
      const s = x ? x[i] : 0;
      this.power += (s * s - this.power) * SMOOTH;
      if (this.power > (this.hold > 0 ? off : on)) this.hold = HOLD; else if (this.hold > 0) this.hold--;
      this.gain = this.hold > 0 ? Math.min(1, this.gain + ATTACK) : Math.max(0, this.gain - RELEASE);
      y[i] = this.ring[this.pos] * this.gain;
      this.ring[this.pos] = s;
      this.pos = (this.pos + 1) % DELAY;
    }
    if (this.open !== this.hold > 0) { this.open = this.hold > 0; this.port.postMessage(this.open); }
    return true;
  }
});
