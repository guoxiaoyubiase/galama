// PET is another presentation of the same composer, inside ZCode or floating above the desktop.
import { $, element, svg, span, btn, icon, safely, dateStamp } from './dom.js';
import { bridge, act } from './bridge.js';
import { ongoing, needed } from '../shared/labels.mjs';
import { trackPetShape } from './pet-shape.js';
import { createPlayer } from './pet-player.js';
import { petStatus, petActivity } from './pet-status.js';

export function createMini(desktop = false) {
  const root = document.documentElement;
  root.classList.add('mini');
  root.classList.toggle('desktopPet', desktop);
  const shell = $('shell'),
    tools = $('miniTools'),
    updates = $('miniUpdates'),
    profile = $('profile');
  profile.removeAttribute('aria-controls');
  profile.setAttribute('aria-label', '打开小狐娘');
  profile.title = desktop ? '点击回到对话，拖动调整位置，右键设置形象' : '点击回到对话，拖动调整位置';
  const hint = desktop ? '隐藏桌面 PET' : '隐藏迷你界面';
  const hide = btn(
    hint,
    null,
    () => act('settings', { values: { [desktop ? 'desktopPet' : 'mini']: false } }),
    'miniHide',
  );
  hide.title = hint;
  hide.setAttribute('aria-label', hint);
  const pen = icon('edit', '写消息', write);
  const alerts = icon('bell', '查看进展', () => toggle());
  const shrink = icon('down', '收起输入栏', collapse, 'miniFold');
  tools.replaceChildren(pen, element('span', 'miniDivider'), alerts);
  shell.append(hide, shrink);
  const message = btn(
    '',
    null,
    async () => {
      if (data?.petStop) {
        const c = data.control;
        if (c && c.space !== data.space.id) await act('switch', { id: c.space });
        return open(c?.selecting ? undefined : c?.id || 'activity');
      }
      if (status.decisions) return open('decisions');
      return toggle(!!status.agenda);
    },
    'petMessage',
  );
  const panic = btn('停止操作', 'stop', () => act('panic', { token: data?.petStop }), 'petStop');
  const handle = btn(
    '接管',
    'pause',
    async () => {
      const c = data?.control;
      if (!c || c.selecting) return open(c?.id);
      await act('control', {
        operation: c.paused ? 'resume' : 'pause',
        space: c.space,
        id: c.id,
        token: c.token,
        revision: c.revision,
      });
    },
    'petPause',
  );
  const bar = element('div', 'petControl', handle, panic);
  if (desktop) {
    shell.prepend(message);
    shell.insertBefore(bar, $('bottom'));
  }
  let moving = false,
    hover = false,
    canStep = false,
    motionKey;
  const player = createPlayer($('avatar'), running => {
    moving = running;
    shape?.(true);
    motion();
  });
  const shape = desktop
    ? trackPetShape(
        $('avatar'),
        [message, hide, shrink, tools, updates, bar, $('bottom'), $('toast')],
        bridge.mini,
        player.envelope,
      )
    : null;
  let writing = false,
    expanded = false,
    agenda = false,
    scheduled = [],
    dueTimer,
    status = {},
    rowsKey,
    data,
    drag,
    moved = false,
    geometry = '';
  function open(id) {
    if (desktop && expanded) collapse();
    bridge.mini({ kind: 'open', detail: id });
  }
  function motion() {
    if (!desktop || !data) return;
    const ready = moving && canStep && !drag;
    const key = [moving, ready, hover].join();
    if (motionKey === key) return;
    motionKey = key;
    bridge.mini({ kind: 'motion', moving, ready, hover });
  }
  if (desktop) {
    document.documentElement.addEventListener('pointerenter', () => {
      hover = true;
      motion();
    });
    document.documentElement.addEventListener('pointerleave', () => {
      hover = false;
      motion();
    });
    bridge.onPet(action => {
      if (action?.kind === 'walk') return player.walk(action.plan);
      if (action?.kind === 'gesture') return player.play(action.name);
      if (action === 'resize') shape(true);
      else if (action === 'write') write();
      else if (action === 'decisions') open('decisions');
      else if (action === 'activity' || action === 'plans') {
        writing = false;
        expanded = false;
        toggle(action === 'plans');
      }
    });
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
  function toggle(plans = false) {
    if (!data) return;
    if (expanded) return collapse();
    agenda = plans;
    if (!items().length) return open(plans ? 'plans' : 'activity');
    expanded = true;
    draw();
  }
  function items() {
    if (agenda)
      return scheduled.map(j => ({
        id: j.id,
        space: j.space,
        title: j.title,
        sub: [j.at ? dateStamp(j.at) : '跟进中', j.period || j.note].filter(Boolean).join(' · '),
      }));
    return petActivity(data);
  }
  function measure() {
    const width =
      expanded || writing
        ? 410
        : data?.petStop
          ? 238
          : desktop
            ? Math.max(174, Math.round((137 * (data?.settings?.petScale || 100)) / 100) + 51)
            : 170;
    const height = Math.ceil(shell.getBoundingClientRect().height) + 10;
    const signature = width + ':' + height;
    if (geometry === signature) return;
    geometry = signature;
    bridge.mini({ kind: 'size', width, height });
  }
  function draw() {
    if (!data) return;
    if (data.stopOnly) writing = expanded = false;
    const list = expanded ? items() : [];
    if (!list.length) expanded = agenda = false;
    $('text').placeholder =
      data.space.title && data.space.title !== '小狐娘'
        ? '发到「' + data.space.title + '」'
        : '给小狐娘发消息';
    root.classList.toggle('writing', writing);
    root.classList.toggle('expanded', expanded);
    const busy = data.typing.length > 0 || data.jobs.some(ongoing);
    const quiet = desktop && data.settings.petQuiet && !data.petStop;
    root.classList.toggle('quietPet', !!quiet);
    profile.classList.toggle('busy', busy);
    const badge = data.unread > 99 ? '99+' : String(data.unread);
    alerts.replaceChildren(svg(expanded ? 'down' : 'bell'));
    if (data.unread && !expanded && !quiet) alerts.append(span(badge, 'miniBadge'));
    const name = expanded ? '收起进展' : data.unread ? data.unread + ' 条未读，查看进展' : '查看进展';
    alerts.title = name;
    alerts.setAttribute('aria-label', name);
    if (desktop) {
      root.style.setProperty('--petScale', String(data.settings.petScale / 100));
      const c = data.control;
      bar.hidden = !data.petStop;
      handle.hidden = !c || c.selecting || !!c.replacing;
      handle.textContent = c?.paused ? '交还并继续' : '接管';
      panic.title = data.hotkey ? '立即停止 (Ctrl+Alt+F10)' : '立即停止当前操作';
      clearTimeout(dueTimer);
      status = petStatus(data, scheduled);
      if (status.delay) dueTimer = setTimeout(draw, status.delay + 20);
      const note = status.text || '';
      message.title = c && c.space !== data.space.id ? '回到正在操作的对话' : note;
      if (message.textContent !== note) message.textContent = note;
      message.hidden = !note || writing || quiet;
      hide.hidden = data.stopOnly;
      root.classList.toggle('rescue', !!data.stopOnly);
    }
    tools.hidden = writing || !!data.stopOnly;
    shrink.hidden = !writing;
    updates.hidden = !expanded;
    const moreDecisions = expanded && !agenda && data.jobs.filter(needed).length > 5;
    const rows = expanded
      ? JSON.stringify([agenda, list.slice(0, 5), moreDecisions, list.length > 5 || data.unread > 5])
      : '';
    if (rows !== rowsKey) {
      rowsKey = rows;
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
      if (moreDecisions) updates.append(btn('查看全部待处理', 'right', () => open('decisions'), 'miniMore'));
      else if (expanded && agenda)
        updates.append(btn('管理提醒与跟进', 'right', () => open('plans'), 'miniMore'));
      else if (expanded && (list.length > 5 || data.unread > 5))
        updates.append(btn('查看全部进展', 'right', () => open('activity'), 'miniMore'));
    }
    portrait(quiet);
    measure();
    shape?.();
  }
  profile.onpointerdown = e => {
    if (e.button !== 0) return;
    moved = false;
    drag = { x: e.screenX, y: e.screenY };
    if (desktop) bridge.mini({ kind: 'drag' });
    profile.setPointerCapture(e.pointerId);
    motion();
  };
  profile.onpointermove = e => {
    if (!drag) return;
    const dx = e.screenX - drag.x,
      dy = e.screenY - drag.y;
    if (!moved && Math.abs(dx) + Math.abs(dy) < 5) return;
    moved = true;
    player.carry(dx);
    drag = { x: e.screenX, y: e.screenY };
    bridge.mini({ kind: 'move', dx, dy });
  };
  profile.onpointerup =
    profile.onpointercancel =
    profile.onlostpointercapture =
      event => {
        if (!drag) return;
        player.carry();
        if (desktop)
          bridge.mini({
            kind: 'drop',
            moved,
            coast: event.type === 'pointerup' && moving && !reduce.matches && !expanded && !writing,
          });
        shape?.(true);
        drag = undefined;
        motion();
      };
  profile.onclick = e => {
    if (!moved || e.detail === 0) {
      if (!data?.petStop) player.play('wink');
      open();
    }
    moved = false;
  };
  new ResizeObserver(measure).observe(shell);
  const reduce = matchMedia('(prefers-reduced-motion: reduce)');
  function portrait(quiet) {
    const { settings, control, jobs, typing, unread } = data;
    const mood =
      control?.paused || control?.review || control?.selecting || jobs.some(needed)
        ? 'wave'
        : control || jobs.some(j => j.kind !== 'turn' && ongoing(j))
          ? 'focus'
          : typing.length
            ? 'study'
            : status.reaction || (!desktop && unread ? 'wave' : 'pet');
    const pose = settings.pose === 'auto' ? (quiet ? 'pet' : mood) : settings.pose;
    const free = mood === 'pet' && !writing && !expanded && !data.petStop && !status.text && !unread;
    canStep = free && ['pet', 'wave'].includes(pose);
    player.show(
      pose,
      mood,
      settings.petMotion !== false && !(desktop && settings.petQuiet) && !data.stopOnly,
      free,
    );
    motion();
  }
  return {
    render(snapshot) {
      data = snapshot;
      if (desktop)
        scheduled = data.jobs
          .filter(j => !j.tracking && j.state === 'scheduled')
          .sort((a, b) => (a.at || Infinity) - (b.at || Infinity));
      draw();
    },
    isWriting: () => writing,
    write,
    sent: collapse,
    escape() {
      if (desktop && data?.petStop) return panic.click();
      if (writing || expanded) collapse();
      else hide.click();
    },
  };
}
