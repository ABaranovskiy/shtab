// Голосовой mesh: с каждым участником отдельное соединение. Предлагает тот, у кого id меньше.
import { Link } from './link.js';

const CONNECT_MS = 9000;
const LOST_MS = 4000;

export class VoiceMesh {
  constructor({ send, onTrack, onDrop, onChange }) {
    Object.assign(this, { sendTo: send, onTrack, onDrop, onChange });
    this.peers = new Map(); // id -> {link, asked}
    this.track = null;
    this.myId = null;
    this.online = false;
    this.timer = setInterval(() => this._watch(), 1000);
  }

  setTrack(track) {
    this.track = track;
    for (const p of this.peers.values()) p.link?.pc.getTransceivers()[0]?.sender.replaceTrack(track).catch(() => {});
  }

  add(id) {
    if (this.peers.has(id)) return;
    this.peers.set(id, { link: null, asked: Date.now() });
    if (this.myId < id) this._build(id);
  }

  remove(id) {
    const p = this.peers.get(id);
    if (!p) return;
    this.peers.delete(id);
    p.link?.close();
    this.onDrop(id);
  }

  clear() { for (const id of [...this.peers.keys()]) this.remove(id); }

  connected(id) { return !!this.peers.get(id)?.link?.ok; }

  _link(id, sid) {
    const p = this.peers.get(id);
    p.link?.close();
    this.onDrop(id);
    const link = new Link({
      sid,
      send: (d) => this.sendTo(id, { k: 'voice', ...d }),
      onState: (s) => { if (s === 'failed') this._repair(id); this.onChange(); },
      onTrack: (e) => { e.receiver.jitterBufferTarget = 0; this.onTrack(id, e.track); },
    });
    p.link = link;
    p.wasOk = false;
    return link;
  }

  _build(id) {
    const link = this._link(id, crypto.randomUUID());
    link.pc.addTransceiver(this.track || 'audio', {
      direction: 'sendrecv',
      sendEncodings: [{ maxBitrate: 64000, priority: 'high', networkPriority: 'high' }],
    });
    link.offer();
  }

  _repair(id) {
    const p = this.peers.get(id);
    if (!p || !this.online) return;
    p.asked = Date.now();
    if (this.myId < id) this._build(id); else this.sendTo(id, { k: 'voice', need: true });
  }

  _watch() {
    if (!this.online) return;
    for (const [id, p] of this.peers) {
      if (p.link?.ok) { p.wasOk = true; continue; }
      const limit = p.wasOk ? LOST_MS : CONNECT_MS;
      if ((p.link?.downFor ?? Infinity) > limit && Date.now() - p.asked > limit) this._repair(id);
    }
  }

  async receive(id, d) {
    if (!this.peers.has(id)) this.peers.set(id, { link: null, asked: Date.now() });
    const p = this.peers.get(id);
    if (d.need) {
      if (this.myId < id && (!p.link || p.link.downFor > 2000 || (p.link.ok && Date.now() - p.link.since > 3000))) this._build(id);
      return;
    }
    if (d.desc?.type === 'offer') {
      this._link(id, d.sid).receive(d, async (pc) => {
        const t = pc.getTransceivers()[0];
        t.direction = 'sendrecv';
        await t.sender.replaceTrack(this.track);
        const params = t.sender.getParameters();
        if (params.encodings[0]) {
          Object.assign(params.encodings[0], { maxBitrate: 64000, priority: 'high', networkPriority: 'high' });
          await t.sender.setParameters(params).catch(() => {});
        }
      });
    } else if (p.link?.sid === d.sid) {
      p.link.receive(d);
    }
  }
}
