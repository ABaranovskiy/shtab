// Текстовый чат. Сообщения идут каждому участнику через сигнальный сервер и нигде не хранятся.
const MAX_TEXT = 2000;
const MAX_ITEMS = 300;
const URL_RE = /https?:\/\/[^\s<>"]+/gi;

const time = () => new Date().toLocaleTimeString('ru', { hour: '2-digit', minute: '2-digit' });

// Текст со ссылками. Только через textContent: сообщение не должно стать разметкой.
function fill(el, text, openLink) {
  let at = 0;
  for (const m of text.matchAll(URL_RE)) {
    const url = m[0].replace(/[.,;:!?)\]}»]+$/, '');
    const a = document.createElement('a');
    a.href = a.textContent = url;
    a.onclick = (e) => { e.preventDefault(); openLink(url); };
    el.append(text.slice(at, m.index), a);
    at = m.index + url.length;
  }
  el.append(text.slice(at));
}

export class Chat {
  // send(text) возвращает false, если отправить сейчас нельзя.
  constructor({ panel, list, form, input, send, openLink, onChange }) {
    Object.assign(this, { panel, list, input, openLink, onChange });
    this.unread = 0;
    form.onsubmit = (e) => {
      e.preventDefault();
      const text = input.value.trim().slice(0, MAX_TEXT);
      if (!text || send(text) === false) return;
      input.value = '';
      this._add('Вы', text, true);
    };
    input.maxLength = MAX_TEXT;
    input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
  }

  get opened() { return !this.panel.hidden; }

  toggle(open = !this.opened) {
    this.panel.hidden = !open;
    if (open) { this.unread = 0; this.list.scrollTop = this.list.scrollHeight; this.input.focus(); }
    this.onChange();
  }

  // Данные от другого участника: проверяем. true — сообщение показано.
  receive(nick, text) {
    if (typeof text !== 'string' || !text.trim()) return false;
    this._add(nick, text.trim().slice(0, MAX_TEXT), false);
    if (!this.opened) this.unread++;
    this.onChange();
    return true;
  }

  _add(nick, text, own) {
    const { list } = this;
    const stick = own || list.scrollHeight - list.scrollTop - list.clientHeight < 40; // не дёргаем, если читают старое
    const li = document.createElement('li'), head = document.createElement('div'), who = document.createElement('b'), body = document.createElement('p');
    li.classList.toggle('own', own);
    who.textContent = nick;
    head.append(who, ` ${time()}`);
    fill(body, text, this.openLink);
    li.append(head, body);
    list.append(li);
    while (list.children.length > MAX_ITEMS) list.firstChild.remove();
    if (stick) list.scrollTop = list.scrollHeight;
  }

  clear() {
    this.list.replaceChildren();
    this.input.value = '';
    this.unread = 0;
    this.toggle(false);
  }
}
