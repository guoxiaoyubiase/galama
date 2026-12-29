// A single opt-in PET. Its web contents never join ZCode's workspace registry,
// get the ZCode preload, or own a separate assistant, conversation or draft.
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { ensure, safeError } from '../shared/spec.mjs';

import { petScales, poses } from '../shared/labels.mjs';

import { stride } from '../shared/pet-steps.mjs';
import {
  home,
  inside,
  petBounds,
  petGlide,
  planStroll,
  rememberPosition,
  restorePosition,
} from './pet-geometry.mjs';
const shortcut = 'Control+Alt+F10';
export function createPet({
  BaseWindow,
  WebContentsView,
  screen,
  ipcMain,
  globalShortcut,
  Menu,
  base,
  open,
  call,
  stop,
  save,
}) {
  const url = pathToFileURL(join(base, '../renderer/galama/index.html')).href + '#desktop-pet';
  let win,
    web,
    anchor,
    placement,
    drag,
    glide,
    idleTimer,
    walk,
    moving = false,
    ready = false,
    hover = false,
    occupied = false,
    registered = false,
    operator,
    prefs = {},
    enabled = false,
    closing = false,
    size;
  const present = () => win && !win.isDestroyed() && web && !web.isDestroyed();
  const send = (name, value) => {
    if (present()) web.send('galama:pet:event', name, value);
  };
  function position(snap = false, pointer) {
    if (!present()) return;
    const area = screen.getDisplayNearestPoint(pointer || inside(anchor)).workArea;
    const bounds = petBounds(anchor, size, area, snap);
    win.setBounds(bounds);
    win.contentView.children[0].setBounds({ x: 0, y: 0, width: bounds.width, height: bounds.height });
  }
  function currentBounds() {
    const { x, y } = win.getBounds();
    const { width, height } = win.contentView.children[0].getBounds();
    return { x, y, width, height };
  }
  function canWalk() {
    return (
      present() &&
      enabled &&
      !operator &&
      !occupied &&
      !glide &&
      !drag &&
      moving &&
      ready &&
      !prefs.petQuiet &&
      prefs.petMotion &&
      ['auto', 'pet', 'wave'].includes(prefs.pose)
    );
  }
  function pauseWalk() {
    clearTimeout(idleTimer);
    idleTimer = undefined;
    if (!walk) return;
    clearInterval(walk.timer);
    walk = undefined;
    if (present()) {
      rememberBounds();
      send('pet', { kind: 'walk' });
    }
  }
  function schedule() {
    if (!canWalk() || (!walk?.manual && (hover || !prefs.petRoam))) return pauseWalk();
    if (!walk && !idleTimer) idleTimer = setTimeout(() => stroll(false), 25000 + Math.random() * 35000);
  }
  function stroll(manual) {
    pauseWalk();
    if (!canWalk() || (!manual && (hover || !prefs.petRoam))) return;
    const bounds = currentBounds();
    const area = screen.getDisplayNearestPoint(inside(anchor)).workArea;
    const plan = planStroll(bounds, area, restorePosition(placement, screen).x, prefs.petScale, manual);
    if (!plan) return;
    const clock = () => performance.timeOrigin + performance.now();
    plan.start = clock() + 100;
    send('pet', { kind: 'walk', plan });
    let previous = bounds.x;
    const timer = setInterval(() => {
      if (!canWalk()) return pauseWalk();
      const frame = stride(plan, clock());
      const x = Math.round(bounds.x + frame.distance);
      if (previous !== x) {
        win.setBounds({ ...bounds, x });
        previous = x;
      }
      if (frame.done) {
        pauseWalk();
        schedule();
      }
    }, 16);
    walk = { timer, manual };
  }
  function settle() {
    clearInterval(glide);
    glide = undefined;
    if (!present()) return;
    rememberBounds();
    placement = rememberPosition(anchor, screen.getDisplayNearestPoint(inside(anchor)));
    if (enabled) save(placement).catch(() => {});
    schedule();
  }
  function release(input) {
    const { last, vx, vy } = drag;
    drag = undefined;
    if (!input.moved) return;
    let previous = performance.now();
    const pointer = screen.getCursorScreenPoint();
    if (
      !input.coast ||
      !prefs.petInertia ||
      operator ||
      prefs.petQuiet ||
      previous - last > 85 ||
      Math.hypot(vx, vy) < 0.55
    ) {
      position(true, pointer);
      return settle();
    }
    const bounds = currentBounds();
    const tick = petGlide(bounds, screen.getDisplayNearestPoint(pointer).workArea, vx, vy);
    glide = setInterval(() => {
      if (!present()) return settle();
      const now = performance.now();
      const { x, y, done } = tick(now - previous);
      previous = now;
      // setPosition reuses the rounded outer size. At 125% that can
      // grow the window by a pixel on every frame of an inertial move.
      win.setBounds({ ...bounds, x, y });
      if (done) settle();
    }, 16);
  }
  function destroy() {
    pauseWalk();
    moving = ready = hover = false;
    clearInterval(glide);
    glide = undefined;
    drag = undefined;
    if (screen)
      for (const evt of ['display-added', 'display-removed', 'display-metrics-changed'])
        screen.removeListener(evt, relocate);
    if (web && !web.isDestroyed()) web.close({ waitForBeforeUnload: false });
    if (win && !win.isDestroyed()) win.destroy();
    win = web = null;
  }
  function relocate() {
    if (!present()) return;
    pauseWalk();
    clearInterval(glide);
    drag = glide = undefined;
    anchor = restorePosition(placement, screen);
    position();
    send('pet', 'resize');
    schedule();
  }
  function rememberBounds() {
    const bounds = currentBounds();
    anchor = { x: bounds.x + Math.round(bounds.width / 2), y: bounds.y + bounds.height };
  }
  function contextMenu(owner, event, details) {
    if (!present() || owner !== win || details.isEditable) return;
    event.preventDefault();
    if (glide) settle();
    pauseWalk();
    const update = values => {
      if (win === owner && enabled) call({ action: 'settings', values }).catch(() => {});
    };
    const choices = (labels, key) =>
      Object.entries(labels).map(([value, label]) => ({
        type: 'radio',
        label,
        checked: String(prefs[key]) === value,
        click: () => update({ [key]: key === 'petScale' ? Number(value) : value }),
      }));
    const showPanel = action => {
      if (win === owner && enabled) {
        owner.focus();
        web.focus();
        send('pet', action);
      }
    };
    const displays = screen.getAllDisplays?.() || [];
    const move = id => {
      if (win !== owner) return;
      const display = screen.getAllDisplays?.().find(d => d.id === id) || screen.getPrimaryDisplay();
      anchor = home(display.workArea);
      position();
      settle();
      send('pet', 'resize');
    };
    const perform = (label, name) => ({
      label,
      click: () => {
        if (win === owner && enabled && !operator && moving) send('pet', { kind: 'gesture', name });
      },
    });
    const items = [{ label: '打开小狐娘', click: () => open() }];
    if (operator) {
      const { token } = operator;
      items.unshift({
        label: registered ? '紧急停止    Ctrl+Alt+F10' : '紧急停止',
        click: () => {
          if (operator?.token === token) stop(token).catch(() => {});
        },
      });
    }
    if (enabled)
      items.push(
        { label: '写消息', click: () => showPanel('write') },
        { label: '查看进展', click: () => showPanel('activity') },
        { label: '待处理', click: () => showPanel('decisions') },
        { label: '待办与跟进', click: () => showPanel('plans') },
        { type: 'separator' },
        {
          label: '动作',
          enabled: moving && !operator,
          submenu: [
            perform('摸摸头', 'pet'),
            perform('眨眨眼', 'wink'),
            perform('欢呼', 'cheer'),
            perform('打个盹', 'nap'),
            {
              label: '走两步',
              enabled: canWalk(),
              click: () => {
                if (win === owner) stroll(true);
              },
            },
          ],
        },
        { label: '形象', submenu: choices(poses, 'pose') },
        { label: '大小', submenu: choices(petScales, 'petScale') },
        {
          label: '角色动画',
          type: 'checkbox',
          checked: !!prefs.petMotion,
          click: item => update({ petMotion: item.checked }),
        },
        {
          label: '空闲漫步',
          type: 'checkbox',
          checked: !!prefs.petRoam,
          click: item => update({ petRoam: item.checked }),
        },
        {
          label: '拖动惯性',
          type: 'checkbox',
          checked: !!prefs.petInertia,
          click: item => update({ petInertia: item.checked }),
        },
        {
          label: '安静模式',
          type: 'checkbox',
          checked: !!prefs.petQuiet,
          click: item => update({ petQuiet: item.checked }),
        },
        ...(displays.length > 1
          ? [
              {
                label: '移到屏幕',
                submenu: displays.map((d, i) => ({
                  label:
                    (d.id === screen.getPrimaryDisplay().id ? '主屏' : '屏幕 ' + (i + 1)) +
                    ' · ' +
                    Math.round(d.bounds.width * d.scaleFactor) +
                    ' × ' +
                    Math.round(d.bounds.height * d.scaleFactor),
                  click: () => move(d.id),
                })),
              },
            ]
          : []),
        { label: '回到主屏', click: () => move(screen.getPrimaryDisplay().id) },
        { type: 'separator' },
        { label: '隐藏桌面 PET', click: () => update({ desktopPet: false }) },
      );
    Menu.buildFromTemplate(items).popup({
      window: owner,
      callback: () => {
        if (win === owner) schedule();
      },
    });
  }
  function show(saved) {
    size = { width: 170, height: 224 };
    placement = saved;
    anchor = restorePosition(saved, screen);
    const owner = (win = new BaseWindow({
      ...petBounds(anchor, size, screen.getDisplayNearestPoint(inside(anchor)).workArea),
      title: '小狐娘',
      frame: false,
      transparent: true,
      backgroundColor: '#00000000',
      useContentSize: true,
      resizable: false,
      hasShadow: false,
      show: false,
      skipTaskbar: true,
      minimizable: false,
      maximizable: false,
      fullscreenable: false,
      alwaysOnTop: true,
    }));
    const view = new WebContentsView({
      webPreferences: {
        preload: join(base, '../preload/galama-pet.cjs'),
        partition: 'galama-desktop-pet',
        sandbox: true,
        contextIsolation: true,
        nodeIntegration: false,
        webviewTag: false,
        devTools: false,
        spellcheck: false,
        navigateOnDragDrop: false,
      },
    });
    const content = (web = view.webContents);
    view.setBackgroundColor('#00000000');
    owner.contentView.addChildView(view);
    owner.setAlwaysOnTop(true, 'floating');
    content.on('context-menu', (e, params) => contextMenu(owner, e, params));
    content.setWindowOpenHandler(() => ({ action: 'deny' }));
    for (const evt of ['will-navigate', 'will-attach-webview']) content.on(evt, e => e.preventDefault());
    for (const evt of ['display-added', 'display-removed', 'display-metrics-changed'])
      screen.on(evt, relocate);
    owner.on('close', e => {
      if (closing || win !== owner) return;
      e.preventDefault();
      if (enabled) call({ action: 'settings', values: { desktopPet: false } }).catch(() => {});
    });
    owner.once('closed', () => {
      if (win === owner) {
        win = null;
        destroy();
      }
    });
    function unavailable() {
      if (web !== content || closing) return;
      destroy();
      // A full-desktop run must never continue with its emergency panel gone.
      if (operator?.desktop) stop(operator.token).catch(() => {});
    }
    content.once('render-process-gone', unavailable);
    relocate();
    content
      .loadURL(url)
      .then(() => {
        if (web !== content || !present()) return;
        owner.showInactive();
      })
      .catch(unavailable);
  }
  function set(data = {}) {
    enabled = !!data.desktopPet;
    operator = data.operator;
    occupied = !!(data.busy || data.unread);
    schedule();
    if (operator && glide) settle();
    if (operator && !registered) {
      try {
        registered = globalShortcut.register(shortcut, () => {
          if (operator) stop(operator.token).catch(() => {});
        });
      } catch {}
    }
    if (!operator && registered) {
      globalShortcut.unregister(shortcut);
      registered = false;
    }
    if (closing || !(enabled || operator?.desktop)) {
      if (win || web) destroy();
      return;
    }
    if (!present()) {
      try {
        show(data.petPosition);
      } catch {
        destroy();
        if (operator?.desktop) stop(operator.token).catch(() => {});
      }
    }
    send('update');
  }
  function geometry(input) {
    if (input.kind === 'motion') {
      moving = input.moving === true;
      ready = input.ready === true;
      hover = input.hover === true;
      schedule();
    } else if (input.kind === 'size' && Number.isFinite(input.width) && Number.isFinite(input.height)) {
      if (glide) settle();
      pauseWalk();
      size = { width: input.width, height: input.height };
      position();
      schedule();
    } else if (input.kind === 'shape' && win.setShape && !drag) {
      // Windows rounds physical edges outwards, Chromium rounds its CSS
      // viewport separately. A one-DIP difference at 125/150/175% is valid.
      // Reject stale layouts and validate every band against its source.
      const view = win.contentView.children[0].getBounds();
      const { width, height, regions } = input;
      if (
        !Number.isSafeInteger(width) ||
        !Number.isSafeInteger(height) ||
        Math.abs(width - view.width) > 1 ||
        Math.abs(height - view.height) > 1
      )
        return;
      ensure(
        Array.isArray(regions) &&
          regions.length > 0 &&
          regions.length <= 100 &&
          regions.every(
            ({ x, y, width: w, height: h }) =>
              [x, y, w, h].every(Number.isSafeInteger) &&
              x >= 0 &&
              y >= 0 &&
              w > 0 &&
              h > 0 &&
              x + w <= width &&
              y + h <= height,
          ),
        '桌面形象范围无效。',
      );
      try {
        win.setShape(regions);
      } catch {
        /* Older hosts still support the transparent window. */
      }
    } else if (input.kind === 'drag') {
      if (glide) settle();
      pauseWalk();
      const pointer = screen.getCursorScreenPoint(),
        b = currentBounds();
      drag = {
        dx: b.x + Math.round(b.width / 2) - pointer.x,
        dy: b.y + b.height - pointer.y,
        pointer,
        last: performance.now(),
        vx: 0,
        vy: 0,
      };
    } else if (input.kind === 'move' && drag) {
      // Use the global DIP cursor, including negative coordinates. Never add
      // CSS pixel deltas from a monitor with a different scale factor.
      const pointer = screen.getCursorScreenPoint();
      const now = performance.now();
      const ms = now - drag.last;
      if (ms >= 8) {
        drag.vx = (pointer.x - drag.pointer.x) / ms;
        drag.vy = (pointer.y - drag.pointer.y) / ms;
        drag.pointer = pointer;
        drag.last = now;
      }
      anchor = { x: pointer.x + drag.dx, y: pointer.y + drag.dy };
      position(false, pointer);
    } else if (input.kind === 'drop' && drag) {
      release(input);
      schedule();
    } else if (input.kind === 'open') open(input.detail);
  }
  ipcMain.handle('galama:pet', async (event, { name, input } = {}) => {
    try {
      ensure(
        present() &&
          event.sender === web &&
          event.senderFrame === web.mainFrame &&
          event.senderFrame.url === url,
        '桌面形象已关闭。',
      );
      ensure(input && JSON.stringify(input).length < 32000, '请求过长。');
      if (name === 'mini') {
        geometry(input);
        return { ok: true };
      }
      ensure(name === 'action', '请在小狐娘主界面操作。');
      if (input.action === 'panic') {
        ensure(operator && operator.token === input.token, '本次操作已经结束。');
        await stop(input.token);
        return { ok: true };
      }
      if (input.action === 'snapshot') {
        const value = await call({ action: 'snapshot', mini: true });
        if (web !== event.sender) throw new Error('桌面形象已关闭。');
        prefs = value.settings;
        schedule();
        return {
          ok: true,
          value: { ...value, petStop: operator?.token, hotkey: registered, stopOnly: !enabled },
        };
      }
      // This view cannot approve work, inspect pixels or access a project.
      const a = input.action;
      const permitted =
        ['portrait', 'draft', 'send', 'stopReply', 'switch', 'attach', 'dropAttachment'].includes(a) ||
        (a === 'reference' && !input.job && !input.message) ||
        (a === 'control' && ['stop', 'pause', 'resume', 'replace'].includes(input.operation));
      if (a === 'settings') input = { action: a, values: { desktopPet: false } };
      else ensure(permitted && (enabled || a === 'portrait' || a === 'control'), '请回到小狐娘主界面操作。');
      return { ok: true, value: await call(input) };
    } catch (e) {
      return { ok: false, error: safeError(e) };
    }
  });
  return {
    set,
    send,
    close() {
      closing = true;
      set();
    },
  };
}
