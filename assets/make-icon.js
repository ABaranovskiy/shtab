// Рисует assets/icon.png (npx electron assets/make-icon.js)
const { app, BrowserWindow } = require('electron');
const fs = require('fs'), path = require('path');
app.whenReady().then(async () => {
  const w = new BrowserWindow({ show: false });
  await w.loadURL('data:text/html,<canvas id=c width=256 height=256></canvas>');
  const url = await w.webContents.executeJavaScript(`(() => { const x = c.getContext('2d');
    x.fillStyle = '#1c1f27'; x.beginPath(); x.roundRect(0, 0, 256, 256, 56); x.fill();
    x.fillStyle = '#4cc38a'; [[44, 72], [88, 136], [132, 184], [176, 104]].forEach(([l, h]) => { x.beginPath(); x.roundRect(l, 128 - h / 2, 32, h, 16); x.fill(); });
    return c.toDataURL('image/png'); })()`);
  fs.writeFileSync(path.join(__dirname, 'icon.png'), Buffer.from(url.split(',')[1], 'base64'));
  app.quit();
});
