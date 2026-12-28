// Демонстрация экрана. Видео уходит только тем, кто открыл просмотр, — так экономится канал.
import { Link, addFmtp } from './link.js';
import { Throttle } from './throttle.js';

export const PRESETS = {
  '720p30': { label: '720p · 30 к/с', w: 1280, h: 720, fps: 30, mbps: 4 },
  '1080p30': { label: '1080p · 30 к/с', w: 1920, h: 1080, fps: 30, mbps: 6 },
  '1080p60': { label: '1080p · 60 к/с', w: 1920, h: 1080, fps: 60, mbps: 10 },
  '1440p60': { label: '1440p · 60 к/с', w: 2560, h: 1440, fps: 60, mbps: 16 },
};
export const CODECS = { H264: 'H.264', VP8: 'VP8', VP9: 'VP9', AV1: 'AV1' };
// Чем жертвовать, когда не хватает канала или процессора: размером кадра или частотой.
export const PRIORITIES = {
  smooth: { label: 'Плавность: игры, видео', hint: 'motion', degrade: 'maintain-framerate' },
  sharp: { label: 'Чёткость: текст, код, карты', hint: 'detail', degrade: 'maintain-resolution' },
};
const priorityOf = (s) => PRIORITIES[s.priority] || PRIORITIES.smooth;
export const bitrateOf = (s) => s.bitrates[s.preset] || PRESETS[s.preset].mbps;

const VIDEO = /^(H264|VP8|VP9|AV1|H265)$/i;

export class ScreenShare {
  constructor({ send, onStop, onViewers }) {
    Object.assign(this, { sendTo: send, onStop, onViewers });
    this.links = new Map(); // id зрителя -> Link
    this.throttles = new Map(); // id зрителя -> Throttle
    this.stream = null;
    this.id = null;
  }

  _videoConstraints() {
    const p = PRESETS[this.opts.preset];
    return { width: { max: p.w }, height: { max: p.h }, frameRate: { ideal: p.fps, max: p.fps } };
  }

  async start(source, opts) {
    this.opts = opts;
    await window.shtab.pick({ id: source.id, name: source.name, audio: opts.audio });
    const get = (own) => navigator.mediaDevices.getDisplayMedia({
      video: this._videoConstraints(),
      audio: opts.audio && {
        ...(own && { restrictOwnAudio: true }), // без голосов друзей, иначе они услышат сами себя
        echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2,
      },
    });
    let stream;
    try { stream = await get(true); }
    catch (e) { if (!opts.audio) throw e; stream = await get(false); }
    this.stop(true);
    this.stream = stream;
    this.id = crypto.randomUUID();
    this.video = stream.getVideoTracks()[0];
    this.audio = stream.getAudioTracks()[0] || null;
    this.video.contentHint = priorityOf(opts).hint;
    if (this.audio) this.audio.contentHint = 'music';
    this.video.onended = () => { if (this.stream === stream) this.stop(); };
    return { echo: !!this.audio && !this.audio.getSettings().restrictOwnAudio };
  }

  async update(opts) {
    if (!this.stream) return;
    const codecChanged = opts.codec !== this.opts.codec;
    this.opts = structuredClone(opts);
    this.video.contentHint = priorityOf(opts).hint;
    await this.video.applyConstraints(this._videoConstraints()).catch((e) => console.error(e));
    for (const [id, l] of this.links) {
      if (codecChanged) this._serve(id, crypto.randomUUID()); else await this._tune(id, l);
    }
  }

  // Как доходит голос до зрителя. Он важнее видео: при потерях уменьшаем картинку этому зрителю.
  voiceReport(viewer, { loss, at }) {
    const link = this.links.get(viewer), t = this.throttles.get(viewer);
    if (!link || !t.report(loss, at)) return;
    console.info('share', viewer.slice(0, 4), `потери голоса ${Math.round(loss * 100)}%, видео ${Math.round(t.factor * 100)}%`);
    this._tune(viewer, link);
    this.onViewers();
  }

  // Кому сейчас картинка заметно снижена ради голоса.
  get reduced() { return [...this.throttles].filter(([, t]) => t.factor < 0.8).map(([id]) => id); }

  _encoding(viewer) { return { maxBitrate: Math.round(bitrateOf(this.opts) * 1e6 * this.throttles.get(viewer).factor), maxFramerate: PRESETS[this.opts.preset].fps }; }

  async _tune(viewer, link) {
    const s = link.video.sender, params = s.getParameters();
    params.degradationPreference = priorityOf(this.opts).degrade;
    if (params.encodings[0]) Object.assign(params.encodings[0], this._encoding(viewer));
    await s.setParameters(params).catch((e) => console.error(e));
  }

  _serve(viewer, sid) {
    this.links.get(viewer)?.close();
    if (!this.throttles.has(viewer)) this.throttles.set(viewer, new Throttle());
    // Без подсказки WebRTC начинает с 300 кбит/с и первые секунды показывает «мыло».
    const start = Math.min(Math.round(this._encoding(viewer).maxBitrate / 1000), 6000);
    const link = new Link({
      sid,
      send: (d) => this.sendTo(viewer, { k: 'screen', role: 'sharer', share: this.id, ...d }),
      tuneRemote: (sdp) => addFmtp(sdp, VIDEO, `x-google-start-bitrate=${start}`),
      onState: () => this.onViewers(),
    });
    link.video = link.pc.addTransceiver(this.video, { direction: 'sendonly', sendEncodings: [this._encoding(viewer)] });
    const codecs = RTCRtpReceiver.getCapabilities('video').codecs;
    const want = codecs.filter((c) => c.mimeType.toUpperCase() === `VIDEO/${this.opts.codec}`);
    if (want.length) link.video.setCodecPreferences([...want, ...codecs.filter((c) => !want.includes(c))]);
    if (this.audio) link.pc.addTransceiver(this.audio, { direction: 'sendonly', sendEncodings: [{ maxBitrate: 192000 }] });
    this.links.set(viewer, link);
    this._tune(viewer, link);
    link.offer();
    this.onViewers();
  }

  receive(from, d) {
    if (d.watch) {
      if (this.stream && d.watch === this.id) this._serve(from, d.sid);
      else this.sendTo(from, { k: 'screen', role: 'sharer', gone: true });
      return;
    }
    const link = this.links.get(from);
    if (!link) return;
    if (d.unwatch) this.drop(from);
    else if (d.sid === link.sid) link.receive(d);
  }

  drop(viewer) {
    if (!this.links.has(viewer)) return;
    this.links.get(viewer).close();
    this.links.delete(viewer);
    this.throttles.delete(viewer);
    this.onViewers();
  }

  get viewers() { return [...this.links.keys()]; }

  stop(silent) {
    if (!this.stream) return;
    const s = this.stream;
    this.stream = this.id = null;
    s.getTracks().forEach((t) => t.stop());
    for (const l of this.links.values()) l.close();
    this.links.clear();
    this.throttles.clear();
    if (!silent) this.onStop();
  }
}

export class ScreenViewer {
  constructor({ send, isOnline, volumeOf, saveVolume, sinkId, isDeafened, onChange }) {
    Object.assign(this, { sendTo: send, isOnline, volumeOf, saveVolume, sinkId, isDeafened, onChange });
    this.views = new Map(); // id показывающего -> {win, ui, link, share, nick, stream, asked}
    this.timer = setInterval(() => this._watch(), 1000);
    window.viewerReady = (w, ui) => this._ready(w, ui);
  }

  open(id, nick, share) {
    const old = this.views.get(id);
    if (old) { old.win.focus(); return; }
    const win = window.open('shtab://app/viewer.html', `screen-${id}`);
    if (!win) return;
    const v = { win, ui: null, link: null, share, nick, stream: null, asked: 0 };
    this.views.set(id, v);
    this._ask(id);
    this.onChange();
  }

  _ready(w, ui) {
    const entry = [...this.views].find(([, v]) => v.win === w);
    if (!entry) return w.close();
    const [id, v] = entry;
    v.ui = ui;
    ui.init({
      nick: v.nick,
      volume: this.volumeOf(v.nick),
      onVolume: (x) => this.saveVolume(v.nick, x),
      onClose: () => { if (this.views.get(id) === v) this.close(id, true); },
    });
    ui.setSink(this.sinkId());
    ui.setDeafened(this.isDeafened());
    ui.setStatus('Подключение…');
    if (v.stream) ui.setStream(v.stream);
  }

  _ask(id) {
    const v = this.views.get(id);
    v.link?.close();
    v.asked = Date.now();
    const sid = crypto.randomUUID();
    v.stream = null;
    v.link = null;
    v.sid = sid;
    this.sendTo(id, { k: 'screen', role: 'viewer', watch: v.share, sid });
  }

  receive(from, d) {
    const v = this.views.get(from);
    if (!v) return;
    if (d.gone) return this.close(from);
    if (d.desc?.type === 'offer') {
      if (d.share !== v.share) return;
      v.link?.close();
      const stream = new MediaStream();
      const link = new Link({
        sid: d.sid,
        send: (x) => this.sendTo(from, { k: 'screen', role: 'viewer', ...x }),
        tuneLocal: (sdp) => addFmtp(sdp, /^opus$/i, 'stereo=1;sprop-stereo=1;maxaveragebitrate=192000'),
        onState: (s) => {
          v.ui?.setStatus(s === 'connected' ? '' : 'Восстанавливаем соединение…');
          if (s === 'failed') this._ask(from);
        },
        onTrack: (e) => {
          stream.addTrack(e.track);
          v.stream = stream;
          v.ui?.setStream(stream);
        },
      });
      v.link = link;
      link.receive(d);
    } else if (v.link?.sid === d.sid) v.link.receive(d);
  }

  _watch() {
    if (!this.isOnline()) return;
    for (const [id, v] of this.views) {
      if (v.win.closed) { this.close(id, true); continue; }
      if (v.link?.ok) { v.ui?.setStats(v.link.pc); continue; }
      const down = v.link ? v.link.downFor : Infinity;
      if (down > 5000 && Date.now() - v.asked > 8000) this._ask(id);
    }
  }

  // Показ перезапущен или закончен.
  sync(id, share) {
    const v = this.views.get(id);
    if (!v) return;
    if (!share) this.close(id);
    else if (share !== v.share) { v.share = share; this._ask(id); }
  }

  each(fn) { for (const v of this.views.values()) if (v.ui && !v.win.closed) fn(v.ui); }

  close(id, tell) {
    const v = this.views.get(id);
    if (!v) return;
    this.views.delete(id);
    v.link?.close();
    if (tell) this.sendTo(id, { k: 'screen', role: 'viewer', unwatch: true });
    if (!v.win.closed) v.win.close();
    this.onChange();
  }

  clear() { for (const id of [...this.views.keys()]) this.close(id, true); }
}
