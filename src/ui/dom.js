// Small DOM helpers shared by all UI modules.

/**
 * Create an element. attrs: class/className, style (object|string), dataset, on* handlers, html, text, any attribute.
 * children: string | Node | array (falsy entries skipped).
 * @returns {HTMLElement}
 */
export function el(tag, attrs, children) {
  const node = document.createElement(tag);
  if (attrs) {
    for (const [k, v] of Object.entries(attrs)) {
      if (v === undefined || v === null || v === false) continue;
      if (k === 'class' || k === 'className') node.className = v;
      else if (k === 'style') {
        if (typeof v === 'string') node.style.cssText = v;
        // custom properties ('--c') need setProperty: Object.assign on a CSSStyleDeclaration silently drops them
        else for (const [sk, sv] of Object.entries(v)) { if (sk.startsWith('--')) node.style.setProperty(sk, sv); else node.style[sk] = sv; }
      }
      else if (k === 'dataset') Object.assign(node.dataset, v);
      else if (k === 'html') node.innerHTML = v;
      else if (k === 'text') node.textContent = v;
      else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2).toLowerCase(), v);
      else node.setAttribute(k, v === true ? '' : v);
    }
  }
  append(node, children);
  return node;
}

export function append(node, children) {
  if (children === undefined || children === null || children === false) return node;
  if (Array.isArray(children)) { for (const c of children) append(node, c); return node; }
  node.append(children instanceof Node ? children : document.createTextNode(String(children)));
  return node;
}

export function clear(node) {
  while (node.firstChild) node.removeChild(node.firstChild);
  return node;
}

/**
 * A frosted panel. Returns {root, header, body, setTitle(text), close()}.
 * @param {string} title
 * @param {{className?: string, closable?: boolean, onClose?: Function}} [opts]
 */
export function panel(title, opts = {}) {
  const body = el('div', { class: 'panel-body' });
  const titleEl = el('div', { class: 'panel-title', text: title });
  const header = el('div', { class: 'panel-header' }, titleEl);
  const root = el('div', { class: `panel ${opts.className || ''}` }, [header, body]);
  const api = {
    root, header, body,
    setTitle(txt) { titleEl.textContent = txt; },
    close() { root.remove(); opts.onClose?.(); },
  };
  if (opts.closable !== false) {
    header.append(el('button', { class: 'icon-btn panel-close', 'aria-label': 'close', onclick: () => api.close(), html: '&times;' }));
  }
  return api;
}

const THIN = '\u202f'; // narrow no-break space
/** 12345 -> "12 345 €" with thin spaces. */
export function fmtNumber(n, decimals = 0) {
  const neg = n < 0;
  const s = Math.abs(n).toFixed(decimals);
  const [i, d] = s.split('.');
  const grouped = i.replace(/\B(?=(\d{3})+(?!\d))/g, THIN);
  return (neg ? '\u2212' : '') + grouped + (d ? ',' + d : '');
}

export function fmtMoney(n, { sign = false, decimals = 0 } = {}) {
  const r = Math.round(n * Math.pow(10, decimals)) / Math.pow(10, decimals);
  const body = fmtNumber(r, decimals);
  const prefix = sign && r > 0 ? '+' : '';
  return `${prefix}${body}${THIN}\u20ac`;
}

/** compact: 1 250 000 -> "1,25 M€", 45 000 -> "45 k€" */
export function fmtMoneyShort(n) {
  const a = Math.abs(n);
  const s = n < 0 ? '\u2212' : '';
  if (a >= 1e6) return `${s}${(a / 1e6).toFixed(a >= 1e7 ? 1 : 2).replace('.', ',')}${THIN}M\u20ac`;
  if (a >= 1e4) return `${s}${Math.round(a / 1e3)}${THIN}k\u20ac`;
  if (a >= 1e3) return `${s}${(a / 1e3).toFixed(1).replace('.', ',')}${THIN}k\u20ac`;
  return `${s}${Math.round(a)}${THIN}\u20ac`;
}

/** true when the event target is a text field (don't hijack hotkeys) */
export function isTyping(ev) {
  const t = ev.target;
  return !!t && (t.tagName === 'INPUT' || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
}
