// Микрофон, воспроизведение участников с усилением 0–200% и индикатор речи.
const SPEAK_RMS = 0.01;
const HOLD_MS = 300;
const HEADROOM = 4;

export class AudioEngine {
  constructor() {
    this.ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000 });
    // Мягкий ограничитель без задержки: линеен до 0.8, выше плавно прижимает, чтобы 200% не хрипели.
    this.master = this.ctx.createGain();
    const pre = this.ctx.createGain();
    pre.gain.value = 1 / HEADROOM;
    const shaper = this.ctx.createWaveShaper();
    const N = 8193, curve = new Float32Array(N);
    for (let i = 0; i < N; i++) {
      const x = ((i / (N - 1)) * 2 - 1) * HEADROOM, a = Math.abs(x);
      curve[i] = Math.sign(x) * (a <= 0.8 ? a : 0.8 + 0.2 * Math.tanh((a - 0.8) / 0.2));
    }
    shaper.curve = curve;
    this.master.connect(pre).connect(shaper).connect(this.ctx.destination);
    this.peers = new Map();
    this.buf = new Float32Array(1024);
    this.micStream = null;
    this.rawMeter = null;
    this.live = false; // передаётся ли микрофон (кнопка, рация)
    this.gate = null; // обработка перед отправкой: {ctx, track, node, open — порог громкости, meter — после шумоподавления}
  }

  async setOutput(id) {
    const sink = !id || id === 'default' ? '' : id;
    if (this.ctx.sinkId !== sink) await this.ctx.setSinkId(sink);
  }

  setDeafened(on) { this.master.gain.setTargetAtTime(on ? 0 : 1, this.ctx.currentTime, 0.01); }

  // Уровень микрофона: после сильного шумоподавления, если оно включено, иначе как есть.
  get micMeter() { return this.gate?.meter || this.rawMeter; }

  // Включает и выключает передачу микрофона.
  setLive(on) {
    this.live = on;
    for (const t of [this.micStream?.getAudioTracks()[0], this.gate?.track]) if (t) t.enabled = on;
  }

  // Готовит сильное шумоподавление. false — не вышло.
  async loadDenoiser() {
    try {
      this.rnnoise ??= await WebAssembly.compile(await (await fetch('rnnoise/rnnoise.wasm')).arrayBuffer());
      return true;
    } catch (e) { console.error('rnnoise', e); return false; }
  }

  _meter(node) {
    const an = node.context.createAnalyser();
    an.fftSize = 1024;
    node.connect(an);
    return { an, last: 0 };
  }

  _speaking(m) {
    m.an.getFloatTimeDomainData(this.buf);
    let sum = 0;
    for (const v of this.buf) sum += v * v;
    m.level = Math.sqrt(sum / this.buf.length);
    if (m.level > SPEAK_RMS) m.last = performance.now();
    return performance.now() - m.last < HOLD_MS && m.last > 0;
  }

  async openMic({ deviceId, aec, ns, agc }) {
    const audio = { echoCancellation: aec, noiseSuppression: ns, autoGainControl: agc, channelCount: 1 };
    if (deviceId && deviceId !== 'default') audio.deviceId = { exact: deviceId };
    // Сначала освобождаем старый захват: иначе Chromium может оставить прежние настройки обработки.
    this.closeMic();
    const stream = await navigator.mediaDevices.getUserMedia({ audio });
    this.micStream = stream;
    this.setLive(this.live);
    // Уровень меряем по копии дорожки: основную выключает кнопка микрофона.
    this.micCopy = stream.getAudioTracks()[0].clone();
    this.micCopy.enabled = true;
    this.micSrc = this.ctx.createMediaStreamSource(new MediaStream([this.micCopy]));
    this.rawMeter = this._meter(this.micSrc);
    return stream.getAudioTracks()[0];
  }

  // Дорожка для отправки: прямо с микрофона или через сильное шумоподавление и порог громкости (db).
  async outgoing({ gate: useGate, denoise, db }) {
    this._closeGate();
    const stream = this.micStream;
    if (!stream) return null;
    if (!useGate && !denoise) return stream.getAudioTracks()[0];
    // Отдельный контекст без вывода: микрофон не должен зависеть от наушников.
    const ctx = new AudioContext({ latencyHint: 'interactive', sampleRate: 48000, sinkId: { type: 'none' } });
    try { await Promise.all([useGate && ctx.audioWorklet.addModule('gate.js'), denoise && ctx.audioWorklet.addModule('denoise.js')]); } catch (e) { ctx.close(); throw e; }
    if (this.micStream !== stream) { ctx.close(); return null; } // микрофон закрыли, пока загружались
    const mono = { channelCount: 1, channelCountMode: 'explicit', outputChannelCount: [1] };
    const dest = new MediaStreamAudioDestinationNode(ctx, { channelCount: 1 });
    const gate = { ctx, open: false, track: dest.stream.getAudioTracks()[0] };
    gate.track.enabled = this.live;
    let last;
    if (denoise) {
      // Шум убираем и при выключенном микрофоне: иначе «Вас не слышно» срабатывало бы на клавиатуру. Наружу не пускает gate.track.
      last = ctx.createMediaStreamSource(new MediaStream([this.micCopy]))
        .connect(new AudioWorkletNode(ctx, 'denoise', { ...mono, processorOptions: { module: this.rnnoise } }));
      gate.meter = this._meter(last);
    } else last = ctx.createMediaStreamSource(stream);
    if (useGate) {
      gate.node = new AudioWorkletNode(ctx, 'gate', mono);
      gate.node.port.onmessage = (e) => { gate.open = e.data; };
      last = last.connect(gate.node);
    }
    last.connect(dest);
    this.gate = gate;
    this.setThreshold(db);
    return gate.track;
  }

  setThreshold(db) { if (this.gate?.node) this.gate.node.parameters.get('threshold').value = 10 ** (db / 20); }

  _closeGate() {
    this.gate?.track.stop();
    this.gate?.ctx.close();
    this.gate = null;
  }

  closeMic() {
    this._closeGate();
    this.micCopy?.stop();
    this.micSrc?.disconnect();
    this.micStream?.getTracks().forEach((t) => { t.onended = null; t.stop(); });
    this.micStream = this.micSrc = this.rawMeter = this.micCopy = null;
  }

  // Громкость микрофона не ниже level, даже если кнопка микрофона его выключила.
  micLouder(level) { return !!this.micMeter && this.micMeter.level >= level; }

  micSpeaking() {
    const loud = this.micMeter ? this._speaking(this.micMeter) : false;
    return this.gate?.node ? this.gate.open : loud;
  }

  attachPeer(id, track, volume) {
    this.detachPeer(id);
    const stream = new MediaStream([track]);
    // Chromium отдаёт удалённый звук в Web Audio, только если поток играет и в элементе.
    const el = new Audio();
    el.muted = true;
    el.srcObject = stream;
    el.play().catch(() => {});
    const src = this.ctx.createMediaStreamSource(stream);
    const gain = this.ctx.createGain();
    gain.gain.value = volume;
    src.connect(gain).connect(this.master);
    this.peers.set(id, { el, src, gain, meter: this._meter(src) });
  }

  setPeerVolume(id, v) { this.peers.get(id)?.gain.gain.setTargetAtTime(v, this.ctx.currentTime, 0.015); }

  peerSpeaking(id) { const p = this.peers.get(id); return p ? this._speaking(p.meter) : false; }

  detachPeer(id) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    p.src.disconnect();
    p.gain.disconnect();
    p.el.srcObject = null;
  }
}
