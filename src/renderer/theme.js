// Новогоднее оформление (winter.css). S.theme: 'auto' — по календарю, 'winter' — всегда, 'plain' — никогда.
const root = document.documentElement;
const DAYS = { one: 'день', few: 'дня', many: 'дней', other: 'дня' };

// С 15 декабря по 14 января, до старого Нового года включительно.
export const inSeason = (d) => (d.getMonth() === 11 && d.getDate() >= 15) || (d.getMonth() === 0 && d.getDate() <= 14);

export function greeting(d) {
  if (!inSeason(d)) return '';
  if (d.getMonth() === 0) return `С Новым ${d.getFullYear()} годом!`;
  const left = 32 - d.getDate();
  return left === 1 ? 'Новый год уже этой ночью!' : `До Нового года ${left} ${DAYS[new Intl.PluralRules('ru').select(left)]}`;
}

export function startTheme(mode, label) {
  const render = () => {
    const now = new Date();
    const winter = mode() === 'winter' || (mode() === 'auto' && inSeason(now));
    root.classList.toggle('winter', winter);
    label.textContent = winter ? greeting(now) : '';
    label.hidden = !label.textContent;
  };
  // Окно не в фокусе — анимация стоит, чтобы не отнимать видеокарту у игры.
  // Сам Chromium её не остановит: у окна выключен backgroundThrottling.
  const focus = () => root.classList.toggle('still', !document.hasFocus());
  addEventListener('focus', () => { focus(); render(); });
  addEventListener('blur', focus);
  setInterval(render, 60000); // Штаб неделями висит в трее, а дата меняется
  focus();
  render();
  return render;
}
