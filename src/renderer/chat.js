// Чат. Текст идёт каждому участнику через сигнальный сервер, картинки и файлы — напрямую (images.js, files.js). Нигде не хранится.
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
  // sendImage(blob) возвращает обещание с никами тех, до кого не дошло, или false.
  constructor({ panel, list, form, input, attach, send, sendImage, openLink, onChange }) {
    Object.assign(this, { panel, list, input, attach, openLink, onChange });
    this.image = null; // картинка, приложенная к сообщению
    attach.querySelector('button').onclick = () => this.setImage(null);
    this.unread = 0;
    form.onsubmit = (e) => {
      e.preventDefault();
      const text = input.value.trim().slice(0, MAX_TEXT);
      if (text) {
        if (send(text) === false) return;
        input.value = '';
        this._add('Вы', text, true);
      }
      if (this.image) {
        const blob = this.image, sent = sendImage(blob);
        if (!sent) return;
        this.setImage(null);
        const li = this._add('Вы', blob, true), note = document.createElement('small');
        note.textContent = 'Отправляется…';
        li.append(note);
        sent.then((failed) => {
          note.textContent = failed.length ? `Не дошло: ${failed.join(', ')}. Слабая связь или старая версия Штаба` : '';
          note.classList.toggle('bad', failed.length > 0);
        });
      }
    };
    input.maxLength = MAX_TEXT;
    input.onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); form.requestSubmit(); } };
  }

  // Сначала показываем, что уйдёт: в буфере может оказаться не тот снимок.
  setImage(blob) {
    const img = this.attach.querySelector('img');
    if (this.image) URL.revokeObjectURL(img.src);
    this.image = blob;
    this.attach.hidden = !blob;
    if (blob) { img.src = URL.createObjectURL(blob); this.input.focus(); } else img.removeAttribute('src');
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
    return this._received(nick, text.trim().slice(0, MAX_TEXT));
  }

  async receiveImage(nick, blob) {
    try { (await createImageBitmap(blob)).close(); } catch { return false; } // не картинка
    return this._received(nick, blob);
  }

  // Карточка файла (files.js): своя или от друга.
  addFile(nick, el) { if (nick) this._received(nick, el); else this._add('Вы', el, true); }

  _received(nick, content) {
    this._add(nick, content, false);
    if (!this.opened) this.unread++;
    this.onChange();
    return true;
  }

  // content — текст, Blob с картинкой или готовый элемент
  _add(nick, content, own) {
    const { list } = this;
    const stick = own || list.scrollHeight - list.scrollTop - list.clientHeight < 40; // не дёргаем, если читают старое
    const li = document.createElement('li'), head = document.createElement('div'), who = document.createElement('b'), body = content instanceof Element ? content : document.createElement(content instanceof Blob ? 'img' : 'p');
    li.classList.toggle('own', own);
    who.textContent = nick;
    head.append(who, ` ${time()}`);
    if (content instanceof Blob) {
      body.src = URL.createObjectURL(content);
      body.alt = `Картинка от ${nick}`;
      body.onclick = () => window.open(`shtab://app/image.html#${body.src}`);
      body.onload = () => { if (stick) list.scrollTop = list.scrollHeight; };
    } else if (body !== content) fill(body, content, this.openLink);
    li.append(head, body);
    list.append(li);
    while (list.children.length > MAX_ITEMS) this._remove(list.firstChild);
    if (stick) list.scrollTop = list.scrollHeight;
    return li;
  }

  _remove(li) {
    for (const img of li.querySelectorAll('img')) URL.revokeObjectURL(img.src);
    li.remove();
  }

  clear() {
    for (const li of [...this.list.children]) this._remove(li);
    this.setImage(null);
    this.input.value = '';
    this.unread = 0;
    this.toggle(false);
  }
}
