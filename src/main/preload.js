'use strict';
const { contextBridge, ipcRenderer } = require('electron');
const call = (ch) => (arg) => ipcRenderer.invoke(ch, arg);
contextBridge.exposeInMainWorld('shtab', {
  init: call('init'),
  saveSettings: call('settings'),
  enter: call('enter'),
  leave: call('leave'),
  send: call('send'),
  update: call('update'),
  updateCheck: call('update-check'),
  updateState: call('update-state'),
  sources: call('sources'),
  pick: call('pick'),
  recordHotkey: call('record-hotkey'),
  tray: call('tray'),
  autostart: call('autostart'),
  openLink: call('open-link'),
  overlay: call('overlay'),
  overlayToggle: call('overlay-toggle'),
  flash: call('flash'),
  diagnostics: call('diagnostics'),
  onEvent: (cb) => { ipcRenderer.on('event', (_e, m) => cb(m)); },
});
