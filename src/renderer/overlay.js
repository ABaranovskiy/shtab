'use strict';
const $ = (id) => document.getElementById(id);
window.overlay.onState(({ names, warn, note, pos }) => {
  document.body.className = `${pos.startsWith('b') ? 'b' : ''} ${pos.endsWith('r') ? 'r' : ''}`;
  $('note').textContent = note;
  $('note').hidden = !note;
  $('warn').hidden = !warn;
  $('names').replaceChildren(...names.map((n) => { const li = document.createElement('li'); li.textContent = n; return li; }));
});
