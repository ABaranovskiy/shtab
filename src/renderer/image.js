'use strict';
// Картинка из чата в отдельном окне. Адрес blob: приходит после #.
const $ = (id) => document.getElementById(id);
const img = $('img'), url = location.hash.slice(1);
if (url.startsWith('blob:')) img.src = url;
img.onclick = () => document.body.classList.toggle('full'); // по размеру окна / в натуральную величину
addEventListener('keydown', (e) => { if (e.key === 'Escape') window.close(); });
$('copy').onclick = async () => {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext('2d').drawImage(img, 0, 0);
  try {
    const png = await new Promise((r) => c.toBlob(r, 'image/png'));
    await navigator.clipboard.write([new ClipboardItem({ 'image/png': png })]);
    $('copy').textContent = 'Скопировано';
  } catch { $('copy').textContent = 'Не удалось'; }
  setTimeout(() => { $('copy').textContent = 'Копировать'; }, 1500);
};
$('save').onclick = () => {
  const c = document.createElement('canvas');
  c.width = img.naturalWidth; c.height = img.naturalHeight;
  c.getContext('2d').drawImage(img, 0, 0);
  c.toBlob((b) => {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(b);
    a.download = `Штаб ${new Date().toLocaleString('ru').replace(/[:.,]+/g, '-')}.png`;
    a.click();
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }, 'image/png');
};
