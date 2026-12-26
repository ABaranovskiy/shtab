'use strict';
const $ = (id) => document.getElementById(id);
const video = $('video');
let cb = {}, idle, prev = null;

const wake = () => {
  document.body.classList.remove('idle');
  clearTimeout(idle);
  idle = setTimeout(() => document.body.classList.add('idle'), 2500);
};
['mousemove', 'keydown', 'mousedown'].forEach((e) => addEventListener(e, wake));
wake();

const toggleFs = () => (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen());
$('fs').onclick = toggleFs;
video.ondblclick = toggleFs;
addEventListener('keydown', (e) => { if (e.code === 'KeyF' || e.code === 'F11') { e.preventDefault(); toggleFs(); } });
document.onfullscreenchange = () => { $('fs').textContent = document.fullscreenElement ? 'Свернуть' : 'На весь экран'; };

function setVolume(v) { video.volume = v; $('vol').value = Math.round(v * 100); $('volOut').textContent = `${Math.round(v * 100)}%`; }
$('vol').oninput = (e) => { const v = e.target.value / 100; setVolume(v); cb.onVolume?.(v); };
addEventListener('pagehide', () => cb.onClose?.());

window.opener.viewerReady(window, {
  init(o) { cb = o; $('nick').textContent = o.nick; document.title = `${o.nick} — демонстрация`; setVolume(o.volume); },
  setStream(s) { if (video.srcObject !== s) video.srcObject = s; video.play().catch(() => {}); },
  setStatus(t) { $('status').textContent = t; },
  setDeafened(on) { video.muted = on; },
  setSink(id) { video.setSinkId(!id || id === 'default' ? '' : id).catch(() => {}); },
  async setStats(pc) {
    for (const r of (await pc.getStats()).values()) {
      if (r.type !== 'inbound-rtp' || r.kind !== 'video') continue;
      const mbps = prev && r.timestamp > prev.t && r.bytesReceived >= prev.b ? ((r.bytesReceived - prev.b) * 8) / (r.timestamp - prev.t) / 1000 : 0;
      prev = { b: r.bytesReceived, t: r.timestamp };
      if (r.frameWidth) $('stats').textContent = `${r.frameWidth}×${r.frameHeight} · ${Math.round(r.framesPerSecond || 0)} к/с · ${mbps.toFixed(1)} Мбит/с`;
    }
  },
});
