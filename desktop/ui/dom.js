const $ = id => document.getElementById(id);
const sheet = $('sheet');
let toastTimer;
const paths = {
  react: 'M20.5 10.5a9 9 0 1 1-7-7M8 14q4 5 8 0M9 10h.1M15 10h.1M19 1v6M16 4h6',
  more: 'M5 12h.1m6.9 0h.1m6.9 0h.1',
  pane: 'M3 6a2.6 2.6 0 1 0 5.2 0A2.6 2.6 0 1 0 3 6M12 6h9M3 17a2.6 2.6 0 1 0 5.2 0A2.6 2.6 0 1 0 3 17M12 17h9',
  reply: 'M4 5v6a3 3 0 0 0 3 3h13m-5-5 5 5-5 5',
  image:
    'M3 6a3 3 0 0 1 3-3h12a3 3 0 0 1 3 3v12a3 3 0 0 1-3 3H6a3 3 0 0 1-3-3V6m0 9 5-4 10 10m-2-15a2 2 0 1 0 0 4 2 2 0 1 0 0-4',
  menu: 'M4 6h16M4 12h12M4 18h16',
  edit: 'M13 5H5a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-7M9 15l.8-3.8L19 2l3 3.1-9.2 9.2z',
  x: 'M5 5l14 14M5 19L19 5',
  plus: 'M5 12h14M12 5v14',
  send: 'M12 20V4M5 11l7-7 7 7',
  down: 'M5 9l7 7 7-7',
  maximize: 'M4 10V4h6m4 0h6v6m0 4v6h-6m-4 0H4v-6',
  restore: 'M10 4v6H4m10-6v6h6m0 4h-6v6m-4 0v-6H4',
  jump: 'M12 4v16m-7-7 7 7 7-7',
  right: 'M9 5l7 7-7 7',
  back: 'M15 5l-7 7 7 7',
  settings:
    'M4 6h5m4 0h7M4 12h10m4 0h2M4 18h2m4 0h10M9 6a2 2 0 1 0 4 0 2 2 0 0 0-4 0M14 12a2 2 0 1 0 4 0 2 2 0 0 0-4 0M6 18a2 2 0 1 0 4 0 2 2 0 0 0-4 0',
  activity: 'M3 12h4l3-8 4 16 3-8h4',
  time: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0M12 7v5l3 2',
  chat: 'M21 11a9 8 0 0 1-9 8 10 9 0 0 1-4-.8l-5 1.7 1.6-4.5A9 8 0 1 1 21 11',
  memory: 'M12 5a10 10 0 0 0-9-1v15a10 10 0 0 1 9 1 10 10 0 0 1 9-1V4a10 10 0 0 0-9 1v15',
  bell: 'M5 16c4-4-2-11 7-12 9 1 3 8 7 12v1H5zM10 20q2 2 4 0M12 2v2',
  folder: 'M3 18V6a2 2 0 0 1 2-2h4l2 3h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z',
  file: 'M5 3h9l5 5v13H5zM14 3v6h5M9 13h6m-6 4h4',
  sheet: 'M3 4h18v16H3zM3 10h18M3 15h18M10 10v10',
  link: 'M10 14a4 4 0 0 0 6 0l4-4a4.3 4.3 0 0 0-6-6l-2 2M14 10a4 4 0 0 0-6 0l-4 4a4.3 4.3 0 0 0 6 6l2-2',
  arrow: 'M5 19 19 5M6 5h13v13',
  download: 'M12 3v12m-5-5 5 5 5-5M4 17v3h16v-3',
  paper: 'M8 12l6-6c4-4 9 1 5 5L10 20c-5 4-11-2-7-7L13 3m2 6-6 6c-1.5 1.5-3 0-1.5-1.5',
  computer: 'M3 4h18v13H3zM12 17v3M8 21h8',
  pick: 'M4 3l15 7-6 2 5 6-3 2-5-6-2 6z',
  cursor: 'M2 2v17l4.7-4.4 3.5 7.7 3.5-1.6-3.5-7.4h6.7Z',
  copy: 'M9 8h10a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H9a2 2 0 0 1-2-2v-9a2 2 0 0 1 2-2zM4 15H3V5a2 2 0 0 1 2-2h10v1',
  pause: 'M8 5v14M16 5v14',
  play: 'M6 4v16l14-8z',
  stop: 'M6 6h12v12H6z',
  check: 'M4 13l5 5L20 6',
  shield: 'M12 3 4 6v5c0 5.5 3.8 8.5 8 10 4.2-1.5 8-4.5 8-10V6L12 3z M8.8 11.7l2.1 2.2 4.5-4.7',
  code: 'M7 7l-5 5 5 5M17 7l5 5-5 5M14 4l-4 16',
  help: 'M22 12a10 10 0 1 1-20 0 10 10 0 0 1 20 0M9 9a3 3 0 1 1 4.6 2.53C12.4 12.2 12 12.7 12 14m0 3h.01',
  search: 'M17 10a7 7 0 1 1-14 0 7 7 0 1 1 14 0M15 15l6 6',
  rotate: 'M3 11a9 9 0 0 1 15-5l2 2m0-5v5h-5M21 13a9 9 0 0 1-15 5l-2-2m0 5v-5h5',
  exit: 'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',
  remove: 'M3 6h18M6 7l1 14h10l1-14M10 10v7M14 10v7M9 6V3h6v3',
};
function element(tag, cls, ...list) {
  const n = document.createElement(tag);
  if (cls) n.className = cls;
  n.append(...list.filter(v => v != null && v !== false));
  return n;
}
function svg(name) {
  const ns = 'http://www.w3.org/2000/svg',
    s = document.createElementNS(ns, 'svg'),
    p = document.createElementNS(ns, 'path');
  s.setAttribute('viewBox', '0 0 24 24');
  s.setAttribute('aria-hidden', 'true');
  p.setAttribute('d', paths[name] || paths.activity);
  if (name === 'stop') p.setAttribute('fill', 'currentColor');
  s.append(p);
  return s;
}
const span = (s, cls = 'ell') => element('span', cls, s);
const para = (s, cls = '') => element('p', 'note ' + cls, s);
const section = s => element('div', 'section', s);
const rule = () => element('div', 'rule');
const group = (...items) => element('div', 'group', ...items);
const actions = (...items) => element('div', 'actions', ...items);
function toast(t) {
  const n = $('toast');
  if (n.parentNode !== (sheet.open ? sheet : document.body)) (sheet.open ? sheet : document.body).append(n);
  n.hidden = false;
  n.textContent = t;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => (n.hidden = true), 4600);
}
const safely =
  fn =>
  async (...args) => {
    try {
      return await fn(...args);
    } catch (e) {
      toast(e?.message || '未能完成，请重试。');
    }
  };
function btn(label, icon, fn, cls = 'pill') {
  const b = element('button', cls, icon ? svg(icon) : null, label ? span(label) : null);
  b.type = 'button';
  b.onclick = safely(fn);
  return b;
}
function icon(name, label, fn, cls = '') {
  const b = btn('', name, fn, 'icon ' + cls);
  b.title = label;
  b.setAttribute('aria-label', label);
  return b;
}
function row(name, title, sub, fn, shade, extra) {
  const lead = !name ? null : shade ? element('span', 'ico ' + shade, svg(name)) : svg(name);
  const parts = [
    lead,
    element('span', 'main', span(title, 'label ell'), sub && element('small', 'ell', sub)),
    extra,
  ];
  const r = element(fn ? 'button' : 'div', 'row', ...parts);
  if (fn) r.onclick = safely(fn);
  r.title = [title, sub].filter(Boolean).join(' · ');
  return r;
}
function field(value, ph, max = 60, tag = 'input') {
  const n = element(tag, tag === 'textarea' ? 'field' : '');
  if (tag === 'input') n.type = 'text';
  n.value = value || '';
  n.placeholder = ph;
  n.maxLength = max;
  n.setAttribute('aria-label', ph);
  return n;
}
function dateStamp(t, withTime = true) {
  if (!t) return '';
  const d = new Date(t),
    now = new Date(),
    y = new Date(now);
  y.setDate(now.getDate() - 1);
  const day =
    d.toDateString() === now.toDateString()
      ? '今天'
      : d.toDateString() === y.toDateString()
        ? '昨天'
        : (d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + ' 年 ') +
          (d.getMonth() + 1) +
          ' 月 ' +
          d.getDate() +
          ' 日';
  return day + (withTime ? ' ' + timeOnly(t) : '');
}
const timeOnly = t =>
  new Date(t).toLocaleTimeString('zh-CN', { hour: '2-digit', minute: '2-digit', hour12: false });
const size = n =>
  n < 1024 ? n + ' B' : n < 1048576 ? (n / 1024).toFixed(1) + ' KB' : (n / 1048576).toFixed(1) + ' MB';

export {
  $,
  element,
  svg,
  span,
  para,
  section,
  rule,
  group,
  actions,
  toast,
  safely,
  btn,
  icon,
  row,
  field,
  dateStamp,
  timeOnly,
  size,
};
export function setting(s, updateSettings, key, label, sub, iconName) {
  const yes = s[key];
  const r = row(iconName, label, sub, () => updateSettings({ [key]: !yes }), null, span('', 'check'));
  r.classList.toggle('on', yes);
  r.setAttribute('role', 'switch');
  r.setAttribute('aria-checked', String(yes));
  return r;
}
