const CoinbookLanguage = (() => {
  const preference = 'coinbook.language';
  const choices = { el: 'Ελληνικά', en: 'English' };
  const supports = code => Object.hasOwn(choices, code);
  const locationUrl = new URL(window.location.href);
  let saved;
  try { saved = localStorage.getItem(preference); } catch { /* Storage is optional. */ }
  const requested = locationUrl.searchParams.get('lang');
  const language = supports(requested) ? requested : supports(saved) ? saved : 'el';
  const locale = language === 'en' ? 'en-GB' : 'el-GR';
  if (supports(requested)) {
    try { localStorage.setItem(preference, language); } catch { /* The URL retains the preference. */ }
  }

  function lookup(value) {
    if (language !== 'en' || typeof value !== 'string') return value;
    const trimmed = value.trim();
    if (!trimmed || !Object.hasOwn(coinbookEnglish, trimmed)) return value;
    return value.replace(trimmed, () => coinbookEnglish[trimmed]);
  }

  function text(source, ...values) {
    if (typeof source === 'string') return lookup(source);
    if (language !== 'en') return String.raw({ raw: source }, ...values);
    const original = source.map((part, index) => part + (index < values.length ? `{${index}}` : '')).join('');
    return lookup(original).replace(/\{(\d+)\}/g, (_, index) => values[Number(index)]);
  }

  function translateTree(root) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        if (node.nodeType === Node.ELEMENT_NODE && ['SCRIPT', 'STYLE'].includes(node.tagName)) {
          return NodeFilter.FILTER_REJECT;
        }
        return NodeFilter.FILTER_ACCEPT;
      },
    });
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      if (node.nodeType === Node.TEXT_NODE) {
        node.nodeValue = lookup(node.nodeValue);
        continue;
      }
      if (node.tagName === 'OPTION' && !node.hasAttribute('value')) {
        node.setAttribute('value', node.value);
      }
      for (const attribute of ['aria-label', 'alt', 'placeholder', 'title', 'content']) {
        const value = node.getAttribute(attribute);
        if (value) node.setAttribute(attribute, lookup(value));
      }
    }
  }

  function markup(html) {
    if (language !== 'en') return html;
    const template = document.createElement('template');
    template.innerHTML = html;
    translateTree(template.content);
    return template.innerHTML;
  }

  function serverMessage(message, fallback) {
    const translated = lookup(message);
    if (language === 'en' && translated === message && /[\u0370-\u03ff]/.test(message ?? '')) {
      return fallback;
    }
    return translated || fallback;
  }

  document.documentElement.lang = language;
  if (language === 'en') translateTree(document.documentElement);
  for (const picker of document.querySelectorAll('[data-language-picker]')) {
    for (const [code, name] of Object.entries(choices)) {
      const option = document.createElement('button');
      option.type = 'button';
      option.className = 'language-choice';
      option.dataset.language = code;
      option.lang = code;
      option.setAttribute('aria-pressed', String(code === language));
      const label = document.createElement('span');
      label.textContent = name;
      option.append(label);
      option.addEventListener('click', () => changeLanguage(code));
      picker.append(option);
    }
    picker.hidden = false;
  }

  function changeLanguage(code) {
    if (code === language) return;
    const target = new URL(window.location.href);
    try {
      localStorage.setItem(preference, code);
      target.searchParams.delete('lang');
    } catch {
      target.searchParams.set('lang', code);
    }
    if (target.href === window.location.href) window.location.reload();
    else window.location.replace(target);
  }

  return { text, markup, locale, serverMessage };
})();
