// Картинки для чата: напрямую каждому участнику, отдельным соединением на каждую передачу.
// Голосу и сигнальному серверу большие данные не мешают; старые версии такие сигналы пропускают.
import { Link } from './link.js';

const MAX_BYTES = 8 * 1024 * 1024;
const MAX_SIDE = 2560;
const MAX_INCOMING = 8;
const CHUNK = 16 * 1024;
const BUFFER = 256 * 1024;
const STALL_MS = 20000; // нет движения — начинаем заново
const TRIES = 3;

// Пережимаем в WebP: снимок экрана в PNG весит мегабайты.
export async function shrink(file) {
  const bmp = await createImageBitmap(file);
  const k = Math.min(1, MAX_SIDE / Math.max(bmp.width, bmp.height));
  const canvas = new OffscreenCanvas(Math.max(1, Math.round(bmp.width * k)), Math.max(1, Math.round(bmp.height * k)));
  canvas.getContext('2d').drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  const blob = await canvas.convertToBlob({ type: 'image/webp', quality: 0.9 });
  if (blob.size > MAX_BYTES) throw new Error('слишком большая картинка');
  return blob;
}

export class Images {
  // onImage(от кого, blob)
  constructor({ send, onImage }) {
    Object.assign(this, { sendTo: send, onImage });
    this.out = new Map(); // sid -> {peer, link, fail}
    this.in = new Map(); // sid -> {peer, link, timer}
    this.seen = new Set(); // уже показанные: повтор бывает, если потерялось подтверждение
  }

  // true — дошло, false — не вышло за все попытки или участник ушёл.
  async send(peer, blob, still) {
    const id = crypto.randomUUID(), data = await blob.arrayBuffer();
    for (let i = 0; i < TRIES && still(); i++) if (await this._try(peer, id, data)) return true;
    return false;
  }

  _try(peer, id, data) {
    return new Promise((resolve) => {
      const sid = crypto.randomUUID();
      let timer;
      const end = (ok) => { clearTimeout(timer); this.out.delete(sid); link.close(); resolve(ok); };
      const moved = () => { clearTimeout(timer); timer = setTimeout(end, STALL_MS, false); };
      const link = new Link({ sid, send: (d) => this.sendTo(peer, { k: 'image', to: 'in', ...d }) });
      this.out.set(sid, { peer, link, fail: () => end(false) });
      moved();
      const ch = link.pc.createDataChannel('image');
      ch.bufferedAmountLowThreshold = BUFFER / 2;
      let at = 0;
      const pump = () => {
        moved();
        while (at < data.byteLength && ch.readyState === 'open' && ch.bufferedAmount < BUFFER) { ch.send(data.slice(at, at + CHUNK)); at += CHUNK; }
      };
      ch.onopen = () => { ch.send(JSON.stringify({ id, size: data.byteLength })); pump(); };
      ch.onbufferedamountlow = pump;
      ch.onmessage = (e) => { if (e.data === 'ok') end(true); else moved(); };
      link.offer();
    });
  }

  receive(from, d) {
    if (d.to === 'out') { const o = this.out.get(d.sid); if (o?.peer === from) o.link.receive(d); return; }
    let t = this.in.get(d.sid);
    if (!t) {
      if (d.desc?.type !== 'offer' || typeof d.sid !== 'string' || this.in.size >= MAX_INCOMING) return;
      t = this._accept(from, d.sid);
    }
    if (t.peer === from) t.link.receive(d);
  }

  _accept(peer, sid) {
    const link = new Link({ sid, send: (d) => this.sendTo(peer, { k: 'image', to: 'out', ...d }) });
    const t = { peer, link };
    const end = () => { clearTimeout(t.timer); this.in.delete(sid); link.close(); };
    const moved = () => { clearTimeout(t.timer); t.timer = setTimeout(end, STALL_MS); };
    this.in.set(sid, t);
    moved();
    link.pc.ondatachannel = ({ channel: ch }) => {
      ch.binaryType = 'arraybuffer';
      let head = null, got = 0, told = 0;
      const parts = [];
      ch.onmessage = ({ data }) => {
        moved();
        if (!head) {
          try { head = JSON.parse(data); } catch { return end(); }
          if (typeof head?.id !== 'string' || !(head.size > 0 && head.size <= MAX_BYTES)) end();
          return;
        }
        if (typeof data === 'string') return end();
        got += data.byteLength;
        if (got > head.size) return end();
        parts.push(data);
        if (got - told > BUFFER / 2) { told = got; ch.send('.'); } // отправитель видит, что дело движется
        if (got < head.size) return;
        const key = `${peer} ${head.id}`;
        if (!this.seen.has(key)) { this.seen.add(key); this.onImage(peer, new Blob(parts, { type: 'image/webp' })); }
        ch.send('ok');
        clearTimeout(t.timer);
        t.timer = setTimeout(end, 5000); // закроет отправитель; это на случай, если он пропал
      };
      ch.onclose = end;
    };
    return t;
  }

  drop(peer) {
    for (const o of [...this.out.values()]) if (o.peer === peer) o.fail();
    for (const [sid, t] of this.in) if (t.peer === peer) { clearTimeout(t.timer); t.link.close(); this.in.delete(sid); }
  }

  clear() {
    for (const x of [...this.out.values(), ...this.in.values()]) this.drop(x.peer);
    this.seen.clear();
  }
}
