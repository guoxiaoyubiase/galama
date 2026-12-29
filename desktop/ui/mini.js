// PET is another presentation of the same composer, inside the ZCode window.
import { $, element, svg, span, btn, icon, safely } from './dom.js';
import { bridge, act } from './bridge.js';
import { ongoing, needed, stateLabel } from '../shared/labels.mjs';
import { showArt } from './art.js';

export function createMini() {
  const root = document.documentElement;
  root.classList.add('mini');
  const shell = $('shell'),
    tools = $('miniTools'),
    updates = $('miniUpdates'),
    profile = $('profile');
  profile.removeAttribute('aria-controls');
  profile.setAttribute('aria-label', '打开小狐娘');
  profile.title = '点击回到对话，拖动调整位置';
  const hide = btn('隐藏迷你界面', null, () => act('settings', { values: { mini: false } }), 'miniHide');
  hide.title = '隐藏迷你界面';
  hide.setAttribute('aria-label', hide.title);
  const pen = icon('edit', '写消息', write);
  const alerts = icon('bell', '查看进展', toggle);
  const shrink = icon('down', '收起输入栏', collapse, 'miniFold');
  tools.replaceChildren(pen, element('span', 'miniDivider'), alerts);
  shell.append(hide, shrink);
  let writing = false,
    expanded = false,
    data,
    drag,
    moved = false,
    geometry = '';
  function open(id) {
    bridge.mini({ kind: 'open', detail: id });
  }
  function write() {
    writing = true;
    expanded = false;
    draw();
    $('text').focus({ preventScroll: true });
  }
  function collapse() {
    writing = false;
    expanded = false;
    $('text').blur();
    draw();
  }
  function toggle() {
    if (!data) return;
    if (!items().length) return open('activity');
    expanded = !expanded;
    draw();
  }
  function items() {
    const jobs = data.jobs.filter(j => j.kind !== 'turn' && (ongoing(j) || needed(j)));
    const active = jobs.map(j => ({
      id: j.id,
      space: j.space,
      title: j.title,
      sub: j.note || stateLabel(j),
    }));
    const unread = data.notices
      .filter(n => !jobs.some(j => j.id === n.job))
      .map(n => {
        const j = data.jobs.find(job => job.id === n.job && job.kind !== 'turn');
        return { id: j?.id, space: n.space, n: n.n, title: n.matter || j?.title || n.title, sub: n.body };
      });
    // Keep the latest reply reachable even with five or more ongoing jobs.
    if (!unread.length) return active;
    return [unread[0], ...active, ...unread.slice(1)];
  }
  function measure() {
    const width = expanded || writing ? 410 : 170;
    const height = Math.ceil(shell.getBoundingClientRect().height) + 10;
    const signature = width + ':' + height;
    if (geometry === signature) return;
    geometry = signature;
    bridge.mini({ kind: 'size', width, height });
  }
  function draw() {
    if (!data) return;
    const list = items();
    if (!list.length) expanded = false;
    root.classList.toggle('writing', writing);
    root.classList.toggle('expanded', expanded);
    const busy = data.typing.length > 0 || data.jobs.some(ongoing);
    profile.classList.toggle('busy', busy);
    const badge = data.unread > 99 ? '99+' : String(data.unread);
    alerts.replaceChildren(svg(expanded ? 'down' : 'bell'));
    if (data.unread && !expanded) alerts.append(span(badge, 'miniBadge'));
    const name = expanded ? '收起进展' : data.unread ? data.unread + ' 条未读，查看进展' : '查看进展';
    alerts.title = name;
    alerts.setAttribute('aria-label', name);
    tools.hidden = writing;
    shrink.hidden = !writing;
    updates.hidden = !expanded;
    updates.replaceChildren();
    if (expanded)
      for (const entry of list.slice(0, 5)) {
        const item = element('button', 'miniItem', span(entry.title), element('small', 'ell', entry.sub));
        item.onclick = safely(async () => {
          if (entry.space !== data.space.id) await act('switch', { id: entry.space });
          open(entry.id || (entry.n ? { space: entry.space, message: entry.n } : undefined));
        });
        updates.append(item);
      }
    if (expanded && (list.length > 5 || data.unread > 5))
      updates.append(btn('查看全部进展', 'right', () => open('activity'), 'miniMore'));
    measure();
  }
  profile.onpointerdown = e => {
    if (e.button !== 0) return;
    moved = false;
    drag = { x: e.screenX, y: e.screenY };
    profile.setPointerCapture(e.pointerId);
  };
  profile.onpointermove = e => {
    if (!drag) return;
    const dx = e.screenX - drag.x,
      dy = e.screenY - drag.y;
    if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    moved = true;
    drag = { x: e.screenX, y: e.screenY };
    bridge.mini({ kind: 'move', dx, dy });
  };
  profile.onpointerup = profile.onpointercancel = () => {
    drag = undefined;
  };
  profile.onclick = e => {
    if (!moved || e.detail === 0) open();
    moved = false;
  };
  new ResizeObserver(measure).observe(shell);
  return {
    render(snapshot) {
      data = snapshot;
      const pose = data.settings.pose === 'auto' ? (data.unread ? 'wave' : 'pet') : data.settings.pose;
      showArt($('avatar'), pose);
      draw();
    },
    isWriting: () => writing,
    write,
    sent: collapse,
    escape() {
      if (writing || expanded) collapse();
      else hide.click();
    },
  };
}
