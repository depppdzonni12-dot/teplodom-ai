/* TeploDom AI — подключение модели Gemini через собственный прокси.

   Зачем. Внутри claude.ai странице доступна модель напрямую. На своём хостинге
   (Render, GitHub Pages и любой другой) её нет, поэтому блоки объяснения и
   распознавания фото показывают «модель недоступна». Этот файл подставляет
   на их место обращение к Gemini.

   КЛЮЧ GEMINI ЗДЕСЬ НЕ ХРАНИТСЯ и храниться не должен: всё, что лежит в
   JavaScript страницы, видно любому посетителю через F12. Запрос уходит на
   ваш прокси, и уже прокси добавляет ключ на своей стороне.

   Подключается ПЕРЕД основным скриптом страницы:
     <script src="ai-gemini.js"></script>

   Внутри claude.ai файл сам себя выключает и ничего не меняет. */

(function () {

  /* ╔══════════════════════════════════════════════════════════════════╗
     ║  ЕДИНСТВЕННОЕ, ЧТО НУЖНО ПОМЕНЯТЬ: адрес вашего прокси на Render ║
     ╚══════════════════════════════════════════════════════════════════╝ */
  var ENDPOINT = 'https://teplodom-proxy-o4x9.onrender.com/gemini';

  /* Внутри артефакта claude.ai модель уже есть — не вмешиваемся */
  if (window.claude && typeof window.claude.use === 'function') return;

  var READY = ENDPOINT.indexOf('https://') === 0 && ENDPOINT.indexOf('ЗАМЕНИТЕ') < 0;

  var MODELS = {
    quick:   'gemini-3.5-flash-lite',
    default: 'gemini-3.5-flash',
    complex: 'gemini-3.5-flash'
  };

  function blobToBase64(blob) {
    return new Promise(function (resolve, reject) {
      var r = new FileReader();
      r.onload = function () {
        var s = String(r.result || ''), i = s.indexOf(',');
        resolve(i > -1 ? s.slice(i + 1) : '');
      };
      r.onerror = function () { reject(new Error('Не удалось прочитать изображение')); };
      r.readAsDataURL(blob);
    });
  }

  /* Модель иногда оборачивает JSON в ```json … ``` — снимаем обёртку */
  function unfence(t) {
    var s = String(t || '').trim();
    if (s.indexOf('```') !== 0) return s;
    s = s.replace(/^```[a-zA-Z]*\s*/, '');
    var end = s.lastIndexOf('```');
    return (end > -1 ? s.slice(0, end) : s).trim();
  }

  function fail(code, message) {
    var e = new Error(message); e.code = code; e.message = message; return e;
  }

  async function call(input, opts) {
    opts = opts || {};
    if (!READY) throw fail('not_granted', 'В файле ai-gemini.js не задан адрес прокси.');

    var parts = [];
    if (typeof input === 'string') parts.push({ text: input });
    else if (Array.isArray(input)) parts.push({ text: input.map(function (m) {
      return (m && m.content) ? String(m.content) : '';
    }).join('\n\n') });
    else throw fail('error', 'Неверный запрос к модели');

    var imgs = Array.isArray(opts.images) ? opts.images.filter(Boolean) : [];
    for (var i = 0; i < imgs.length && i < 4; i++) {
      parts.push({ inlineData: {
        mimeType: imgs[i].type || 'image/jpeg',
        data: await blobToBase64(imgs[i])
      } });
    }

    var cfg = { temperature: 0.7, maxOutputTokens: 4096 };
    /* строгий JSON просим только там, где он действительно нужен */
    if (opts.json) cfg.responseMimeType = 'application/json';

    var payload = {
      model: MODELS[opts.modelTier] || MODELS.default,
      contents: [{ role: 'user', parts: parts }],
      generationConfig: cfg
    };

    var res;
    try {
      var ctl = new AbortController();
      var t = setTimeout(function () { ctl.abort(); }, 120000);
      try {
        res = await fetch(ENDPOINT, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload),
          signal: ctl.signal
        });
      } finally { clearTimeout(t); }
    } catch (e) {
      throw fail('error', 'Не удалось связаться с сервером модели: ' +
        ((e && e.name === 'AbortError')
          ? 'ответ не пришёл за 2 минуты. На бесплатном тарифе Render сервер засыпает — повторите запрос'
          : 'сетевая ошибка'));
    }

    var raw = '';
    try { raw = await res.text(); } catch (e) {}
    var data = null;
    try { data = JSON.parse(raw); } catch (e) {}

    var srv = '';
    if (data && data.error) srv = String(data.error.message || data.error || '').slice(0, 300);
    else if (!data && raw) srv = raw.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 200);
    var tail = srv ? ' — ' + srv : '';

    if (res.status === 429) throw fail('rate_limited', 'Слишком много запросов подряд. Подождите минуту.' + tail);
    if (res.status === 401 || res.status === 403) throw fail('not_granted', 'Прокси отклонил запрос: проверьте ключ и список разрешённых адресов.' + tail);
    if (!res.ok) throw fail('error', 'Сервер модели вернул ошибку ' + res.status + '.' + tail);
    if (!data) throw fail('error', 'Ответ сервера модели не разобрался.' + tail);
    if (data.error) throw fail('error', srv || 'Ошибка Gemini');

    var cand = data.candidates && data.candidates[0];
    if (!cand) throw fail('error', 'Модель не вернула ответ. Возможно, сработал фильтр безопасности.');

    var out = '', cps = (cand.content && cand.content.parts) || [];
    for (var k = 0; k < cps.length; k++) if (cps[k] && cps[k].text) out += cps[k].text;
    if (!out) throw fail('error', 'Модель вернула пустой ответ.');
    return out;
  }

  var sample = async function (input, opts) {
    return { text: await call(input, opts), truncated: false };
  };
  sample.json = async function (input, opts) {
    var raw = await call(input, Object.assign({ json: true }, opts || {}));
    try { return JSON.parse(unfence(raw)); }
    catch (e) { throw fail('error', 'Модель вернула не JSON. Повторите попытку.'); }
  };
  sample.limits = async function () { return { images: true }; };

  /* Сохранение файла обычной ссылкой на скачивание */
  var downloads = {
    save: async function (o) {
      var data = o && o.data;
      var blob = (data instanceof Blob) ? data
               : new Blob([String(data == null ? '' : data)],
                          { type: (o && o.mimeType) || 'text/plain;charset=utf-8' });
      var url = URL.createObjectURL(blob);
      var a = document.createElement('a');
      a.href = url; a.download = (o && o.filename) || 'file';
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(function () { URL.revokeObjectURL(url); }, 4000);
      return true;
    }
  };

  window.claude = {
    use: async function (name) {
      if (name === 'sample') return READY ? sample : null;
      if (name === 'downloads') return downloads;
      return null;
    }
  };

})();
