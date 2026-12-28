// Короткие сигналы. Рисуем их сами, без звуковых файлов.
// [частота, начало в секундах]
const TUNES = {
  micOn: [[520, 0], [780, 0.07]],
  micOff: [[520, 0], [350, 0.07]],
  soundOn: [[440, 0], [660, 0.07], [880, 0.14]],
  soundOff: [[660, 0], [440, 0.07], [300, 0.14]],
  join: [[590, 0], [880, 0.11]],
  leave: [[590, 0], [390, 0.11]],
  share: [[660, 0], [660, 0.1], [990, 0.2]],
  chat: [[1050, 0]],
  unheard: [[440, 0], [440, 0.12]],
};
const LOUD = 0.12;

export class Sounds {
  // ctx — контекст воспроизведения голосов: сигналы идут в то же устройство вывода.
  constructor(ctx, enabled) {
    Object.assign(this, { ctx, enabled });
    this.last = {}; // название -> когда звучало
  }

  play(name) {
    const now = performance.now();
    if (!this.enabled() || now - (this.last[name] ?? -Infinity) < 200) return; // при слиянии комнат входят сразу несколько
    this.last[name] = now;
    for (const [freq, at] of TUNES[name]) {
      const t = this.ctx.currentTime + 0.01 + at;
      const osc = this.ctx.createOscillator(), gain = this.ctx.createGain();
      osc.frequency.value = freq;
      gain.gain.setValueAtTime(0, t);
      gain.gain.linearRampToValueAtTime(LOUD, t + 0.008);
      gain.gain.exponentialRampToValueAtTime(0.0005, t + 0.13);
      osc.connect(gain).connect(this.ctx.destination); // мимо общей громкости: «звук выключен» тоже должно быть слышно
      osc.start(t);
      osc.stop(t + 0.14);
    }
  }
}
