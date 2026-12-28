// Сколько канала оставить видео зрителю, чтобы до него доходил голос.
// Потери голоса — признак забитого канала: быстро уменьшаем битрейт, а когда потери пройдут, понемногу возвращаем.
const BAD = 0.05, GOOD = 0.02;
const MIN = 0.15;
const PAUSE_MS = 180000;

export class Throttle {
  constructor() {
    this.factor = 1; // доля от выбранного битрейта
    this.cap = 1; // выше этой доли в прошлый раз начались потери: дальше поднимаемся осторожно
    this.clean = this.stuck = this.at = this.pausedTill = 0;
  }

  // loss — доля потерь (0..1) в отчёте собеседника, at — время отчёта, мс. true — доля битрейта изменилась.
  report(loss, at) {
    if (at === this.at) return false; // отчёты приходят раз в несколько секунд, опрашиваем чаще
    this.at = at;
    const was = this.factor;
    if (loss >= BAD) {
      this.clean = 0;
      if (at < this.pausedTill) return false;
      if (this.factor > MIN) {
        this.cap = this.factor * 0.85;
        this.factor = Math.max(MIN, this.factor / 2);
        this.stuck = 0;
      } else if (++this.stuck >= 2) { // не помогло: дело не в видео, незачем портить картинку
        this.factor = this.cap = 0.5;
        this.stuck = 0;
        this.pausedTill = at + PAUSE_MS;
      }
    } else if (loss > GOOD) this.clean = 0;
    else if (++this.clean >= 2) {
      this.factor = Math.min(1, this.factor < this.cap ? Math.min(this.cap, this.factor * 1.25) : this.factor * 1.05);
    }
    return this.factor !== was;
  }
}
