// subnav.js — the small sub-tab bar used inside a top-level tab (Macro & Markets, Crypto Indicators).
// The top-level tab count never changes; this only switches the page below the bar. The choice is remembered per tab.

const KEY = (tab) => `ft.sub.${tab}`;

export function savedSub(tab, valid, fallback) {
  try {
    const v = localStorage.getItem(KEY(tab));
    if (v && valid.includes(v)) return v;
  } catch (_) { /* private mode: no memory, still works */ }
  return fallback;
}

export function saveSub(tab, id) {
  try { localStorage.setItem(KEY(tab), id); } catch (_) { /* ignore */ }
}

/**
 * renderSubNav(el, items, active, onSelect): items = [{id, label}]. Draws buttons into el; clicking one calls
 * onSelect(id). Returns a function that marks another id active without re-rendering.
 */
export function renderSubNav(el, items, active, onSelect) {
  el.textContent = '';
  el.className = 'subnav';
  el.setAttribute('role', 'tablist');
  const btns = new Map();
  for (const it of items) {
    const b = document.createElement('button');
    b.type = 'button';
    b.className = 'subnav-btn' + (it.id === active ? ' active' : '');
    b.dataset.sub = it.id;
    b.setAttribute('role', 'tab');
    b.textContent = it.label;
    b.addEventListener('click', () => onSelect(it.id));
    el.append(b);
    btns.set(it.id, b);
  }
  return (id) => { for (const [k, b] of btns) b.classList.toggle('active', k === id); };
}
