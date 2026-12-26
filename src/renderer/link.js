// Одно p2p-соединение (голос или демонстрация) с очередью сигналов.
export class Link {
  constructor({ sid, send, tuneRemote, tuneLocal, onState, onTrack }) {
    this.sid = sid;
    this.send = send;
    this.tuneRemote = tuneRemote || ((s) => s);
    this.tuneLocal = tuneLocal;
    this.since = Date.now(); // когда соединение перестало быть рабочим (или было создано)
    this.closed = false;
    this.chain = Promise.resolve();
    this.pendingIn = [];
    this.pendingOut = [];
    this.described = false;
    this.pc = new RTCPeerConnection({ iceServers: [], bundlePolicy: 'max-bundle' });
    this.pc.onicecandidate = ({ candidate }) => {
      if (!candidate) return;
      const c = candidate.toJSON();
      if (this.described) this.send({ sid, cand: c }); else this.pendingOut.push(c);
    };
    this.pc.onconnectionstatechange = () => {
      if (this.closed) return;
      if (!this.ok) this.since = Date.now();
      onState?.(this.pc.connectionState);
    };
    this.pc.ontrack = (e) => onTrack?.(e);
  }

  get ok() { return this.pc.connectionState === 'connected'; }

  // Сколько мс соединение не работает; 0 — работает.
  get downFor() { return this.ok ? 0 : Date.now() - this.since; }

  _run(fn) {
    this.chain = this.chain.then(() => (this.closed ? undefined : fn())).catch((e) => { if (!this.closed) console.error('link', e); });
    return this.chain;
  }

  async _sendLocal(desc) {
    if (this.tuneLocal) desc = { type: desc.type, sdp: this.tuneLocal(desc.sdp) };
    await this.pc.setLocalDescription(desc);
    this.send({ sid: this.sid, desc: { type: desc.type, sdp: desc.sdp } });
    this.described = true;
    for (const c of this.pendingOut.splice(0)) this.send({ sid: this.sid, cand: c });
  }

  offer() { return this._run(async () => this._sendLocal(await this.pc.createOffer())); }

  receive({ desc, cand }, beforeAnswer) {
    return this._run(async () => {
      if (cand) {
        if (this.pc.remoteDescription) await this.pc.addIceCandidate(cand); else this.pendingIn.push(cand);
        return;
      }
      await this.pc.setRemoteDescription({ type: desc.type, sdp: this.tuneRemote(desc.sdp) });
      for (const c of this.pendingIn.splice(0)) await this.pc.addIceCandidate(c);
      if (desc.type === 'offer') {
        await beforeAnswer?.(this.pc);
        await this._sendLocal(await this.pc.createAnswer());
      }
    });
  }

  close() { this.closed = true; this.pc.close(); }
}

// Добавляет параметры в a=fmtp для кодеков, подходящих под re.
export function addFmtp(sdp, re, params) {
  const lines = sdp.split('\r\n');
  const out = [];
  for (const line of lines) {
    out.push(line);
    const m = /^a=rtpmap:(\d+) ([\w-]+)\//.exec(line);
    if (m && re.test(m[2]) && !lines.some((l) => l.startsWith(`a=fmtp:${m[1]} `))) out.push(`a=fmtp:${m[1]} ${params}`);
  }
  const pts = new Set(lines.map((l) => /^a=rtpmap:(\d+) ([\w-]+)\//.exec(l)).filter((m) => m && re.test(m[2])).map((m) => m[1]));
  return out.map((l) => {
    const m = /^a=fmtp:(\d+) /.exec(l);
    return m && pts.has(m[1]) && !l.endsWith(params) ? `${l};${params}` : l;
  }).join('\r\n');
}
