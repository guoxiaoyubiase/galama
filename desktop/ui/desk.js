// Inspect a paused or retained, isolated page. A quotation is
// inserted in the shared draft and never sends a request by itself.
import { element, icon, btn, safely, field } from './dom.js';
import { act } from './bridge.js';

export function browserToolbar(picture, append) {
  const bar = element('div', 'webToolbar');
  let current,
    key,
    busy = false,
    quoting = false,
    lastWheel = 0;
  bar.hidden = true;
  async function run(op, value) {
    if (!current || busy) return;
    const { space, turn } = current;
    busy = true;
    try {
      const { lease } = current;
      const result = lease
        ? await act('control', { ...lease, operation: 'browse', op, value })
        : await act('desk', { space, turn, op, value });
      if (op === 'quote' && result && current?.turn === turn) {
        append(result, current.local);
        quoteMode(false);
      }
    } finally {
      busy = false;
    }
  }
  const go = (op, value) => () => run(op, value);
  const box = element('div', 'quoteBox');
  box.hidden = true;
  picture.append(box);
  let drag;
  const quote = btn('引用文字', 'edit', () => quoteMode(!quoting), 'flat');
  const hint = element('span', 'quoteHint ell', '点击段落或拖选文字，引用到草稿');
  const menu = element('div', 'webMenu');
  const search = field('', '页内查找', 100);
  search.className = 'locateText';
  const cancel = () => quoteMode(false);
  const locate = () => run('find', search.value.trim());
  const lookup = () => {
    bar.replaceChildren(search, btn('查找', 'search', locate, 'flat'), icon('x', '取消查找', cancel));
    search.select();
  };
  bar.onkeydown = safely(e => {
    if (e.isComposing) return;
    if (e.key === 'Escape' && (quoting || search.isConnected)) {
      e.preventDefault();
      cancel();
    } else if (e.key === 'Enter' && e.target === search) {
      e.preventDefault();
      return locate();
    }
  });
  function endDrag() {
    box.hidden = true;
    drag = undefined;
  }
  function quoteMode(on) {
    quoting = on;
    endDrag();
    quote.setAttribute('aria-pressed', String(on));
    picture.classList.toggle('pickText', on);
    if (on) bar.replaceChildren(hint, btn('取消引用', null, cancel, 'flat'));
    else bar.replaceChildren(menu);
  }
  function point(e) {
    const r = picture.getBoundingClientRect();
    const clamp = x => Math.max(0, Math.min(0.99999, x));
    return [clamp((e.clientX - r.left) / r.width), clamp((e.clientY - r.top) / r.height)];
  }
  picture.onpointerdown = e => {
    if (!quoting || !current || busy || e.button !== 0 || drag) return;
    e.preventDefault();
    picture.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, start: point(e) };
  };
  picture.onpointermove = e => {
    if (!drag || drag.id !== e.pointerId) return;
    const [x, y] = drag.start,
      [a, b] = point(e);
    const dx = Math.abs(x - a),
      dy = Math.abs(y - b);
    box.hidden = dx * picture.clientWidth < 5 || dy * picture.clientHeight < 5;
    Object.assign(box.style, {
      left: Math.min(x, a) * 100 + '%',
      top: Math.min(y, b) * 100 + '%',
      width: dx * 100 + '%',
      height: dy * 100 + '%',
    });
  };
  picture.onpointerup = safely(e => {
    if (!drag || drag.id !== e.pointerId) return;
    const coords = box.hidden ? drag.start : [...drag.start, ...point(e)];
    endDrag();
    return run('quote', coords);
  });
  picture.onpointercancel = picture.onlostpointercapture = endDrag;
  picture.onwheel = safely(e => {
    if (!current || drag || e.ctrlKey || !e.deltaY) return;
    e.preventDefault();
    const now = performance.now();
    if (now - lastWheel < 330) return;
    lastWheel = now;
    return run('scroll', e.deltaY > 0 ? '下一屏' : '上一屏');
  });
  return {
    bar,
    render(preview, desk, control) {
      current = preview?.target === 'retained' && desk?.visible ? { ...desk, space: preview.space } : null;
      if (preview?.target === 'browser' && control?.manual && preview.id === control.id) {
        const { space, id, token, revision } = control;
        current = {
          space,
          turn: token + ':' + revision,
          lease: { id, space, token, revision },
          mobile: control.manual.mobile,
        };
      }
      bar.hidden = !current;
      picture.classList.toggle('interactiveWeb', !!current);
      if (key === current?.turn) return;
      key = current?.turn;
      quoteMode(false);
      if (!current) return;
      const select = element('select', 'webTabs');
      select.setAttribute('aria-label', '切换网页标签');
      for (const t of current.tabs || []) {
        const option = new Option(t.tabId + 1 + ' · ' + (t.title || t.url), String(t.tabId));
        option.disabled = !!t.asleep;
        option.selected = !!t.visible;
        select.add(option);
        if (t.visible) select.title = t.url || t.title;
      }
      select.onchange = safely(() => run('tab', Number(select.value)));
      search.value = '';
      menu.replaceChildren(
        ...(current.local || current.lease
          ? []
          : [
              icon('back', '浏览器后退', go('back')),
              icon('right', '浏览器前进', go('forward')),
              icon('rotate', '重新加载网页', go('reload')),
              select,
            ]),
        btn(current.mobile ? '桌面宽度' : '手机宽度', null, go('mobile', !current.mobile), 'flat'),
        icon('search', '页内查找', lookup),
        quote,
        ...(current.lease ? [] : [icon('x', '关闭保留的网页', go('close'))]),
      );
    },
  };
}
