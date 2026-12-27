// Рисует assets/icon.png и icon-muted.png для трея (npx electron assets/make-icon.js)
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false });
  await w.loadURL('data:text/html,<canvas id=c width=256 height=256></canvas>');
  for (const [file, color, muted] of [['icon.png', '#4cc38a', false], ['icon-muted.png', '#f0716a', true]]) {
    const url = await w.webContents.executeJavaScript(`(() => { const x = c.getContext('2d');
      x.clearRect(0, 0, 256, 256);
      x.fillStyle = '#1c1f27'; x.beginPath(); x.roundRect(0, 0, 256, 256, 56); x.fill();
      x.fillStyle = '${color}'; [[44, 72], [88, 136], [132, 184], [176, 104]].forEach(([l, h]) => { x.beginPath(); x.roundRect(l, 128 - h / 2, 32, h, 16); x.fill(); });
      if (${muted}) for (const [s, lw] of [['#1c1f27', 64], ['#ffffff', 30]]) { x.strokeStyle = s; x.lineWidth = lw; x.lineCap = 'round'; x.beginPath(); x.moveTo(48, 48); x.lineTo(208, 208); x.stroke(); }
      return c.toDataURL('image/png'); })()`);
    fs.writeFileSync(path.join(__dirname, file), Buffer.from(url.split(',')[1], 'base64'));
  }
  app.quit();
});
