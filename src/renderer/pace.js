// Скорость раздачи файла одному участнику. Файл не должен мешать голосу, поэтому следим за задержкой своих же данных:
// если она растёт, значит, в канале копится очередь, и мы сбавляем раньше, чем начнутся потери.
const START = 1e6, MIN = 1e5, MAX = 3e7; // байт/с. Выше канал данных Chromium теряет пакеты пачками и почти встаёт
const TARGET = 30; // мс: такую очередь считаем нормальной
const ROUND = 100; // мс между решениями
const STUCK_MS = 2000;

export class Pace {
  // limit — предел после прошлой неудачи: см. stuck
  constructor(at = 0, now = performance.now(), limit = MAX) {
    this.rate = Math.min(START, limit);
    this.limit = limit;
    this.peak = 0; // лучшая настоящая скорость
    this.starting = true; // предел канала ещё не нащупали: разгоняемся быстрее
    this.base = Infinity; // задержка пустого канала
    this.marks = []; // [сколько отправлено, когда]
    this.got = at;
    this.tokens = 0;
    this.last = this.lowSince = now;
    this.round = { from: now, got: at, min: Infinity };
    this.heard = 0; // время последнего учтённого отчёта о голосе
  }

  // Сколько мс подождать перед отправкой n байт; 0 — можно слать. at — сколько уже отправлено.
  take(n, at, now = performance.now()) {
    this.tokens = Math.min(Math.max(n, this.rate * 0.016), this.tokens + (now - this.last) / 1000 * this.rate);
    this.last = now;
    // Не больше, чем канал успеет передать за его задержку с небольшим запасом: ошибка в скорости не раздует очередь.
    const room = this.rate * (Math.min(this.base, 1000) + 70) / 1000 + 32768;
    if (at + n - this.got > room) return 5;
    if (this.tokens < n) return Math.max(1, (n - this.tokens) / this.rate * 1000);
    this.tokens -= n;
    this.marks.push([at + n, now]);
    return 0;
  }

  // Получатель сообщил, сколько до него дошло.
  ack(got, now = performance.now()) {
    if (!(got > this.got)) return;
    this.got = got;
    let sent;
    while (this.marks.length && this.marks[0][0] <= got) sent = this.marks.shift()[1];
    if (sent === undefined) return;
    this.base = Math.min(this.base, now - sent);
    const r = this.round;
    r.min = Math.min(r.min, now - sent);
    const ms = now - r.from;
    if (ms < Math.max(ROUND, Math.min(this.base, 500))) return;
    const real = (got - r.got) / ms * 1000, queue = r.min - this.base;
    this.round = { from: now, got, min: Infinity };
    this.peak = Math.max(this.peak, real);
    this.limit = Math.min(MAX, this.limit * 1.001);
    if (this.starting && queue < TARGET / 2) { if (real > this.rate * 0.6) this.rate *= 1.4; }
    else if (this.starting || queue > TARGET * 3) { this.starting = false; this.rate = Math.min(this.rate, real) * 0.8; }
    else if (queue > TARGET || real > this.rate * 0.6) this.rate *= queue < TARGET ? 1 + 0.04 * (1 - queue / TARGET) : 1 - 0.1 * Math.min(1, queue / TARGET - 1);
    this._limit();
    // Долго еле ползём — вероятно, путь изменился и прежняя задержка больше не ориентир.
    if (this.rate > MIN * 1.5) this.lowSince = now;
    else if (now - this.lowSince > 5000) { this.base = Infinity; this.lowSince = now; }
  }

  // Потери голоса у участника: report = {loss, at}. Каждый отчёт учитываем один раз.
  voice(report) {
    if (!report || report.at === this.heard) return;
    this.heard = report.at;
    if (report.loss < 0.05) return;
    this.starting = false;
    this.rate *= 0.6;
    this._limit();
  }

  // Передача встала: после пачки потерь канал данных сам почти не оправляется, его надо открыть заново с пределом next.
  stuck(now = performance.now()) { return this.marks.length > 0 && now - this.marks[0][1] > STUCK_MS + Math.min(this.base, 1000); }

  get next() { return Math.max(MIN * 5, Math.min(this.limit, this.peak) * 0.7); }

  _limit() { this.rate = Math.max(MIN, Math.min(this.limit, this.rate)); }
}
