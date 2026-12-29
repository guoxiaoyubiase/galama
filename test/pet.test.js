import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { petStatus, petActivity } from '../desktop/ui/pet-status.js';
import { createPet } from '../desktop/main/pet.mjs';
import { petBounds, petGlide, rememberPosition, restorePosition } from '../desktop/main/pet-geometry.mjs';

const main = { x: 0, y: 0, width: 1920, height: 1040 };
const left = { x: -1366, y: -240, width: 1366, height: 760 };
const top = { x: 0, y: -940, width: 1280, height: 940 };
const compact = { width: 188, height: 224 };
test('desktop PET fits the work area for negative coordinates, neighbouring screens and changing sizes', () => {
  assert.deepEqual(petBounds({ x: -1300, y: -300 }, compact, left), { ...compact, x: left.x, y: left.y });
  assert.deepEqual(petBounds({ x: 1820, y: 1034 }, compact, main, true), { ...compact, x: 1732, y: 816 });
  assert.equal(petBounds({ x: 1820, y: 1034 }, compact, main).x, 1726);
  for (const work of [main, left, top, { x: 5, y: -30, width: 115, height: 82 }]) {
    for (const size of [compact, { width: 410, height: 500 }, { width: 150, height: 130 }]) {
      for (const pos of [
        { x: -820, y: 30 },
        { x: 10000, y: -300 },
        { x: 0, y: 0 },
      ]) {
        const b = petBounds(pos, size, work, true);
        assert.ok(b.x >= work.x && b.y >= work.y);
        assert.ok(b.x + b.width <= work.x + work.width && b.y + b.height <= work.y + work.height);
      }
    }
  }
});
test('optional glide slows down predictably, respects work areas and settles even after a delayed tick', () => {
  const area = { x: -1920, y: -240, width: 1850, height: 950 };
  for (const [vx, vy] of [
    [0, 0],
    [2, 0],
    [-5, 3],
    [-130, 120],
  ]) {
    const step = petGlide({ ...compact, x: -1914, y: 464 }, area, vx, vy);
    let last;
    for (let n = 1; n <= 30; n++) {
      const pos = step(16);
      assert.ok(
        pos.x >= area.x &&
          pos.y >= area.y &&
          pos.x + compact.width <= area.x + area.width &&
          pos.y + compact.height <= area.y + area.height,
      );
      last = pos;
      if (last.done) break;
    }
    assert.ok(last.done);
    if (vx < 0) assert.ok(last.x > -1914 && last.y < 464);
  }
  const stalled = petGlide({ ...compact, x: 20, y: 120 }, main, 4, 2)(8000);
  assert.ok(stalled.x < 80 && stalled.done);
});
test('desktop position survives DPI, rotation, work-area changes, temporary disconnect and reconnect', () => {
  const a = { id: 11, workArea: main, scaleFactor: 1 },
    b = { id: 27, workArea: left, scaleFactor: 1.5 };
  let displays = [a, b];
  const screen = { getAllDisplays: () => displays, getPrimaryDisplay: () => a };
  const original = { x: -683, y: 330 };
  const saved = rememberPosition(original, b);
  assert.deepEqual(restorePosition(saved, screen), original);
  assert.deepEqual(restorePosition(original, screen), original);
  displays = [a];
  assert.deepEqual(restorePosition(saved, screen), { x: 1788, y: 996 });
  displays = [a, { id: 27, scaleFactor: 1.25, workArea: { x: 2050, y: -80, width: 880, height: 1600 } }];
  assert.deepEqual(restorePosition(saved, screen), { x: 2490, y: 1120 });
  displays = [b, a];
  assert.deepEqual(restorePosition(saved, screen), original);
  assert.equal(
    restorePosition(rememberPosition({ x: 320, y: 0 }, { id: 27, workArea: top }), {
      ...screen,
      getAllDisplays: () => [{ id: 27, workArea: top }],
    }).y,
    0,
  );
});
function setup(prefs = {}) {
  const events = [],
    hotkeys = new Map(),
    windows = [],
    saves = [],
    calls = [],
    stops = [];
  const ipcMain = {
    handle(key, func) {
      this.run = func;
    },
  };
  let web, menu;
  const screen = Object.assign(new EventEmitter(), {
    point: { x: 1750, y: 862 },
    getCursorScreenPoint() {
      return this.point;
    },
    getPrimaryDisplay() {
      return { workArea: main };
    },
    getDisplayNearestPoint(p) {
      return { workArea: p.x < 0 ? left : p.y < 0 ? top : main };
    },
  });
  class BaseWindow extends EventEmitter {
    contentView = {
      children: [],
      addChildView(child) {
        this.children.push(child);
      },
    };
    constructor(opts) {
      super();
      windows.push(this);
      this.opts = opts;
    }
    setAlwaysOnTop() {}
    showInactive() {
      this.visible = true;
    }
    setBounds(b) {
      this.bounds = b;
    }
    getBounds() {
      return this.bounds;
    }
    destroy() {
      this.dead = true;
      this.emit('closed');
    }
    isDestroyed() {
      return this.dead;
    }
    focus() {}
  }
  class WebContentsView {
    constructor({ webPreferences: p }) {
      assert.ok(p.sandbox && p.contextIsolation && !p.nodeIntegration && !p.webviewTag);
      web = this.webContents = Object.assign(new EventEmitter(), {
        mainFrame: {},
        loadURL: async url => {
          web.mainFrame.url = url;
        },
        send: (...args) => events.push(args),
        isDestroyed() {
          return this.dead;
        },
        close() {
          this.dead = true;
        },
        focus() {},
        setWindowOpenHandler() {},
      });
    }
    setBounds(value) {
      this.bounds = value;
    }
    getBounds() {
      return this.bounds;
    }
    setBackgroundColor() {}
  }
  const pet = createPet({
    BaseWindow,
    WebContentsView,
    ipcMain,
    screen,
    Menu: {
      buildFromTemplate(items) {
        return {
          popup() {
            menu = items;
          },
        };
      },
    },
    globalShortcut: { register: (k, fn) => !!hotkeys.set(k, fn), unregister: k => hotkeys.delete(k) },
    base: process.cwd(),
    open: () => {},
    save: async p => saves.push(p),
    stop: async id => stops.push(id),
    call: async input => {
      calls.push(input);
      return { settings: { pose: 'auto', petScale: 100, petMotion: true, ...prefs } };
    },
  });
  const invoke = (input, name = 'mini', w = web) =>
    ipcMain.run({ sender: w, senderFrame: w.mainFrame }, { name, input });
  return {
    pet,
    screen,
    windows,
    hotkeys,
    saves,
    stops,
    events,
    calls,
    invoke,
    web: () => web,
    menu() {
      web.emit('context-menu', { preventDefault() {} }, {});
      return menu;
    },
  };
}
test('a drag uses global DIPs, persists on drop, stays on the correct edge and recovers from unplugging a monitor', async () => {
  const { pet, screen, windows, saves, invoke } = setup();
  pet.set({ desktopPet: true });
  const owner = windows[0];
  assert.ok(owner.opts.alwaysOnTop && owner.opts.skipTaskbar && owner.opts.transparent);
  await invoke({ kind: 'size', ...compact });
  await invoke({ kind: 'drag' });
  screen.point = { x: -1210, y: 50 };
  await invoke({ kind: 'move', dx: 3, dy: 300 });
  assert.ok(owner.bounds.x < 0);
  assert.equal(saves.length, 0);
  await invoke({ kind: 'drop', moved: true });
  const saved = saves[0];
  pet.set({});
  assert.ok(owner.dead);
  pet.set({ desktopPet: true, petPosition: saved });
  const next = windows.at(-1);
  await invoke({ kind: 'size', ...compact });
  assert.deepEqual(next.bounds, owner.bounds);
  screen.point = { x: -1210, y: 50 };
  await invoke({ kind: 'drag' });
  screen.point = { x: 830, y: -3 };
  await invoke({ kind: 'move' });
  await invoke({ kind: 'drop', moved: true });
  assert.equal(saves.at(-1).y, 0);
  await invoke({ kind: 'size', width: 410, height: 460 });
  assert.equal(next.bounds.y, -460);
  screen.getDisplayNearestPoint = () => ({ workArea: main });
  screen.emit('display-removed');
  assert.ok(next.bounds.y >= 0);
  pet.close();
  assert.equal(screen.listenerCount('display-removed'), 0);
});
test('PET masks follow the render view at fractional DPI, without accepting a stale or out-of-bounds shape', async () => {
  const { pet, windows, invoke } = setup();
  pet.set({ desktopPet: true });
  const w = windows[0],
    shapes = [];
  w.getContentBounds = () => ({ width: 236, height: 316 });
  w.setShape = regions => shapes.push(regions);
  await invoke({ kind: 'size', width: 236, height: 315 });
  const mask = {
    kind: 'shape',
    width: 236,
    height: 315,
    regions: [{ x: 50, y: 245, width: 130, height: 60 }],
  };
  assert.ok((await invoke(mask)).ok);
  assert.deepEqual(shapes, [mask.regions]);
  await invoke({ ...mask, height: 316 });
  await invoke({ ...mask, width: 235, height: 314 });
  assert.equal(shapes.length, 3);
  await invoke({ ...mask, height: 317 });
  await invoke({ ...mask, width: '236' });
  assert.equal((await invoke({ ...mask, regions: [{ x: 0, y: 310, width: 30, height: 6 }] })).ok, false);
  await invoke({ kind: 'size', width: 188, height: 264 });
  await invoke(mask);
  assert.equal(shapes.length, 3);
  pet.close();
});

test('context menu uses the existing preferences, while a PET document cannot approve, capture, set model or cross IPC boundaries', async () => {
  const { pet, calls, web, invoke, menu, events } = setup();
  pet.set({ desktopPet: true });
  const w = web();
  const action = input => invoke(input, 'action');
  assert.ok((await action({ action: 'snapshot' })).ok);
  const list = menu();
  list.find(item => item.label === '拖动惯性').click({ checked: true });
  assert.equal(calls.at(-1).values.petInertia, true);
  list
    .find(item => item.label === '大小')
    .submenu.find(item => item.label === '大')
    .click();
  assert.equal(calls.at(-1).values.petScale, 135);
  list.find(item => item.label === '写消息').click();
  assert.deepEqual(events.at(-1), ['galama:pet:event', 'pet', 'write']);
  list.find(item => item.label === '待处理').click();
  assert.deepEqual(events.at(-1), ['galama:pet:event', 'pet', 'decisions']);
  for (const input of [
    { action: 'approve' },
    { action: 'reference', message: 3 },
    { action: 'reference', job: 'unknown' },
    { action: 'stop', id: 'other' },
    { action: 'frame' },
    { action: 'control', operation: 'accept' },
    { action: 'control', operation: 'allow', confirm: true },
    { action: 'sessions' },
  ]) {
    assert.equal((await action(input)).ok, false);
  }
  assert.ok((await action({ action: 'reference', space: 'current' })).ok);
  await action({ action: 'settings', values: { review: false, desktopPet: true } });
  assert.deepEqual(calls.at(-1).values, { desktopPet: false });
  pet.set({});
  pet.set({ desktopPet: true });
  assert.equal((await invoke({ action: 'send' }, 'action', w)).ok, false);
  pet.close();
});
test('temporary stop control survives hiding the PET, tracks the current lease and releases the hotkey', async () => {
  const { pet, windows, stops, hotkeys, invoke } = setup();
  const active = { token: 'one', desktop: true };
  pet.set({ desktopPet: true, operator: active });
  pet.set({ operator: active });
  assert.equal(windows.length, 1);
  const snapshot = await invoke({ action: 'snapshot' }, 'action');
  assert.ok(snapshot.value.stopOnly && snapshot.value.hotkey);
  assert.equal((await invoke({ action: 'send', text: 'not allowed' }, 'action')).ok, false);
  pet.set({ operator: { ...active, token: 'two' } });
  assert.equal((await invoke({ action: 'panic', token: 'one' }, 'action')).ok, false);
  hotkeys.get('Control+Alt+F10')();
  assert.deepEqual(stops, ['two']);
  pet.set();
  assert.ok(windows[0].dead);
  assert.equal(hotkeys.size, 0);
  pet.close();
});

test('a lost emergency panel stops only the current whole-screen operation', async () => {
  const { pet, windows, web, stops, hotkeys } = setup();
  pet.set({ desktopPet: true, operator: { token: 'window', desktop: false } });
  const stale = web();
  stale.emit('render-process-gone');
  assert.deepEqual(stops, []);
  pet.set({ operator: { token: 'screen', desktop: true } });
  stale.emit('render-process-gone');
  assert.deepEqual(stops, []);
  web().emit('render-process-gone');
  assert.deepEqual(stops, ['screen']);
  assert.ok(windows.every(w => w.dead));
  pet.close();
  assert.equal(hotkeys.size, 0);
});

test('one PET bubble prioritizes control, decisions, ten-second completion notices and then the next local reminder', () => {
  const now = 1770000000000;
  const data = {
    space: { id: 'A' },
    settings: { proactive: true },
    typing: [],
    jobs: [{ id: 'w', state: 'running', title: '不可在桌面泄露' }],
    notices: [],
  };
  const soon = [{ at: now + 80000 }];
  const status = (ms = 0) => petStatus(data, soon, now + ms);
  assert.match(status().text, /2 分钟后/);
  assert.equal(status().delay, 20000);
  assert.match(status(20000).text, /1 分钟后/);
  assert.ok(status().agenda);
  data.jobs.push({ id: 'j', state: 'done' });
  data.notices.push({ when: now, job: 'j', body: '个人回复' });
  assert.deepEqual(status(1000), { text: '有任务完成了', reaction: 'success', delay: 9000 });
  data.jobs.at(-1).state = 'failed';
  assert.equal(status(1000).reaction, 'wave');
  assert.ok(status(10000).agenda);
  assert.equal(status(10000).reaction, undefined);
  data.jobs.push({ state: 'waiting' });
  assert.deepEqual(status(), { text: '1 项等你处理', decisions: true });
  data.settings.petQuiet = true;
  assert.deepEqual(status(), {});
  data.control = { space: 'B', count: 2, selecting: true, review: true };
  assert.deepEqual(status(), { text: '等待核对原文' });
  data.control = { space: 'B', count: 2 };
  assert.deepEqual(status(), { text: '其他对话 · 已核实 2 步' });
  delete data.control;
  data.settings.petQuiet = false;
  data.settings.pause = true;
  data.jobs.pop();
  assert.equal(status(90000).text, '1 项任务进行中');
});

test('the PET puts an older decision before five newer jobs and keeps the source conversation and latest reply', () => {
  const jobs = Array.from({ length: 6 }, (_, i) => ({
    id: 'task-' + i,
    space: 'A',
    kind: 'session',
    state: 'running',
    title: '正在工作',
  }));
  jobs.push({ id: 'ask', space: 'B', kind: 'session', state: 'attention', title: '待批准', note: '请核对' });
  const notices = [
    { job: 'ask', space: 'B', title: '不重复列出' },
    { space: 'A', n: 72, title: '最新回复', body: '在这里' },
  ];
  const rows = petActivity({ jobs, notices });
  assert.equal(rows.length, 8);
  assert.deepEqual(rows[0], { id: 'ask', space: 'B', title: '待批准', sub: '请核对' });
  assert.deepEqual(rows[1], { id: undefined, space: 'A', n: 72, title: '最新回复', sub: '在这里' });
  assert.equal(rows[2].id, 'task-0');
  assert.equal(jobs[0].id, 'task-0');
});

test('desktop walks are opt-in, bounded by host policy and interrupted without saving a position', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  const { pet, invoke, events, saves, menu } = setup({ petRoam: true });
  try {
    const data = { desktopPet: true };
    pet.set(data);
    await invoke({ action: 'snapshot' }, 'action');
    const ready = (v = {}) => invoke({ kind: 'motion', moving: true, ready: true, hover: false, ...v });
    const plans = () =>
      events.filter(([, event, step]) => event === 'pet' && step.kind === 'walk').map(([, , v]) => v.plan);
    t.mock.timers.tick(61000);
    assert.deepEqual(plans(), []);
    await ready({ hover: true });
    t.mock.timers.tick(61000);
    assert.deepEqual(plans(), []);
    await ready();
    t.mock.timers.tick(61000);
    assert.ok(plans()[0].direction === -1);
    await ready({ hover: true });
    assert.equal(plans().length, 2);
    assert.equal(plans()[1], undefined);
    await ready();
    t.mock.timers.tick(61000);
    assert.ok(plans().at(-1));
    pet.set({ ...data, busy: true });
    assert.equal(plans().at(-1), undefined);
    for (const block of [{ busy: true }, { unread: true }, { operator: { token: 't', desktop: true } }]) {
      pet.set({ ...data, ...block });
      await ready();
      const actions = menu().find(i => i.label === '动作');
      const walk = actions.submenu.find(i => i.label === '走两步');
      assert.ok(!walk.enabled);
      walk.click();
      t.mock.timers.tick(61000);
      assert.equal(plans().length, 4);
    }
    pet.set(data);
    await ready({ ready: false });
    t.mock.timers.tick(61000);
    assert.equal(plans().length, 4);
    await ready();
    t.mock.timers.tick(61000);
    assert.ok(plans().at(-1));
    pet.set({});
    t.mock.timers.tick(61000);
    assert.equal(plans().length, 6);
    assert.equal(saves.length, 0);
  } finally {
    pet.close();
  }
});

test('passive actors and fixed busts cannot be made to wander via a renderer event', async t => {
  t.mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  for (const overrides of [{ petRoam: false }, { petQuiet: true }, { petMotion: false }, { pose: 'study' }]) {
    const { pet, events, invoke } = setup({ petRoam: true, ...overrides });
    pet.set({ desktopPet: true });
    await invoke({ action: 'snapshot' }, 'action');
    await invoke({ kind: 'motion', moving: true, ready: true, hover: false });
    await invoke({ kind: 'walk', plan: { count: 10000 } });
    t.mock.timers.tick(70000);
    assert.equal(
      events.some(([, , v]) => v?.kind === 'walk' && v.plan),
      false,
    );
    pet.close();
  }
});
