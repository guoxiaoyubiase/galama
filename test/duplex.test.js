import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, basename, dirname } from 'node:path';
import { setImmediate as tick } from 'node:timers/promises';
import { Assistant } from '../desktop/host/assistant.mjs';
import { InputError } from '../desktop/shared/spec.mjs';
import { _detect_cycle } from '../desktop/vendor/miniskydive/runtime.js';

const choose = (option, value = '') => ({ action: 'use', option, value });
const done = { action: 'done', option: 0, value: '' };
const reply = p => ({ output: JSON.stringify(p) });
const changes = '在正文输入「周报」。';

async function rig(t, { target = 'window', effect, frame, goal, status, browse } = {}) {
  const parent = await realpath(tmpdir());
  const tmp = await mkdtemp(join(parent, 'galama-duplex-'));
  const calls = [],
    ops = [],
    views = [];
  const actions =
    target === 'notepad'
      ? [{ kind: 'write', label: '空白记事本' }]
      : [
          { kind: 'fill', label: '标题' },
          { kind: 'fill', label: '正文' },
          { kind: 'click', label: '预览' },
        ];
  let disposed = 0,
    opened = 0;
  const open = async () => {
    opened++;
    return {
      frame,
      browse,
      descriptor: () => ({ mobile: false }),
      observe(goal, refresh) {
        views.push({ goal, refresh });
        return { body: status, choices: actions.filter(row => !ops.some(x => x.label === row.label)) };
      },
      async perform(item, value) {
        ops.push({ ...item, value });
        if (effect) await effect();
        return '核实 ' + item.label;
      },
      dispose() {
        disposed++;
      },
    };
  };
  const app = new Assistant({
    dir: join(tmp, 'db'),
    luna: {
      request({ input }, signal) {
        const channel = Promise.withResolvers();
        calls.push({ ...JSON.parse(input), signal, answer: x => channel.resolve(reply(x)) });
        return channel.promise; // Deliberately ignores abort to exercise late arrivals.
      },
    },
    device: { native: { session: open }, browserContext: { interactive: open } },
  });
  app.kick = () => {};
  const db = app.db,
    space = db.pref('current');
  const { id } = db.create(space, 'computer', '临时窗口', 'queued', {
    kind: 'computer',
    goal: goal || (target === 'notepad' ? '打开新记事本写入「周会」' : '在标题中填写「月报」，再点击预览。'),
    readText: Boolean(status),
    target,
    approved: true,
    needsApproval: true,
    ...(target === 'browser' ? { url: 'https://docs.python.org/' } : {}),
  });
  t.after(async () => {
    if (!app.closed) await app.close();
    assert.equal(disposed, opened);
    assert.ok(dirname(await realpath(tmp)) === parent && basename(tmp).startsWith('galama-duplex-'));
    await rm(tmp, { recursive: true, force: true, maxRetries: 3 });
  });
  const state = () => app.snapshot(space).control;
  const control = (operation, extra = {}) => {
    const { revision, token } = state() || {};
    return app.act({ action: 'control', id, space, token, operation, revision, ...extra });
  };
  const replace = goal => control('replace', { goal, confirm: true });
  const job = () => db.job(id);
  await app.tick();
  await tick();
  assert.equal(calls.length, 1, job().note);
  return { app, space, id, job, calls, ops, views, state, control, replace, closed: () => disposed };
}

test('paused manual inspection is bound to an idle lease, never an extra browser step', async t => {
  const pending = Promise.withResolvers(),
    input = [];
  const { control, state, calls, views, ops } = await rig(t, {
    target: 'browser',
    goal: '阅读网页，摘录原文',
    browse: (...args) => {
      input.push(args);
      return args[0] === 'quote' ? '摘录' : pending.promise;
    },
  });
  const manual = (op, value) => control('browse', { op, value });
  assert.equal(state().manual, undefined);
  await assert.rejects(manual('quote', [0.2, 0.3]));
  await control('pause');
  await tick();
  assert.deepEqual(state().manual, { mobile: false });
  const rev = state().revision;
  for (const op of ['tab', 'follow', 'reload', 'back', 'renew', 'use'])
    await assert.rejects(manual(op, 'next'));
  assert.equal(await manual('quote', [0.2, 0.3]), '摘录');
  assert.equal(state().revision, rev);
  const moving = manual('scroll', '下一屏');
  await assert.rejects(control('resume'));
  await assert.rejects(manual('quote', [0, 0]));
  pending.resolve();
  await moving;
  assert.deepEqual(input, [
    ['quote', [0.2, 0.3], true],
    ['scroll', '下一屏', true],
  ]);
  await assert.rejects(control('resume', { revision: rev }));
  assert.equal(state().count, 0);
  assert.equal(calls.length, 1);
  await control('resume');
  await tick();
  assert.equal(views.at(-1).refresh, true);
  assert.equal(state().manual, undefined);
  assert.equal(ops.length, 0);
  await control('stop');
  await tick();
});

test('pause aborts pending reasoning, resume re-observes, late old completion is inert', async t => {
  const { control, state, calls, views, ops, closed, job } = await rig(t);
  await control('pause');
  assert.equal(state().paused, true);
  assert.equal(calls[0].signal.aborted, true);
  await assert.rejects(control('resume', { revision: 0 }), /更新/);
  await tick();
  assert.equal(calls.length, 1);
  await control('resume');
  await tick();
  assert.equal(views[1].refresh, true);
  assert.equal(state().paused, false);
  calls[0].answer(choose(1, '月报'));
  await tick();
  assert.equal(ops.length, 0);
  calls[1].answer(choose(1, '月报'));
  await tick();
  calls[2].answer(choose(2));
  await tick();
  calls[3].answer(done);
  await tick();
  assert.deepEqual(
    ops.map(x => x.label),
    ['标题', '预览'],
  );
  assert.equal(closed(), 1);
  assert.equal(job().state, 'done');
  assert.equal(state(), undefined);
});

test('text replacement while deciding cannot dispatch the abandoned plan or change the approved target', async t => {
  const { app, control, calls, ops, replace, job, state, space } = await rig(t);
  await assert.rejects(replace('打开 https://docs.python.org/'), /更换/);
  await assert.rejects(replace('在窗口「另一个表单」里填写「周报」'), /更换/);
  await assert.rejects(replace('在窗口「A」点击「预览」，接着去窗口「B」点击「查找」'), /一个窗口/);
  await assert.rejects(replace('填写密码'), /受限/);
  await assert.rejects(control('replace', { goal: changes }), /确认/);
  await assert.rejects(control('stop', { token: 'old' }), /结束/);
  const other = app.db.space('另一段对话');
  assert.equal(app.snapshot(other).control, undefined);
  await assert.rejects(control('pause', { space: other }), /切换/);
  assert.equal(state().revision, 0);
  await replace(changes);
  await tick();
  assert.equal(state().revision, 1);
  assert.equal(calls[0].signal.aborted, true);
  assert.equal(calls[1].goal, changes);
  calls[0].answer(choose(1, '月报'));
  calls[1].answer(choose(2, '周报'));
  await tick();
  calls[2].answer(done);
  await tick();
  assert.deepEqual(
    ops.map(x => x.value),
    ['周报'],
  );
  assert.equal(job().payload.goal, changes);
  assert.equal(job().state, 'done');
  assert.ok(app.snapshot(space).messages.some(m => m.role === 'user' && m.body.includes(changes)));
});

test('a submitted effect completes once before a new goal is planned', async t => {
  const readback = Promise.withResolvers();
  const { calls, ops, replace, state, job } = await rig(t, { effect: () => readback.promise });
  calls[0].answer(choose(1, '月报'));
  await tick();
  assert.equal(state().executing, true);
  const editing = replace(changes);
  await tick();
  assert.equal(state().replacing, true);
  assert.equal(calls.length, 1);
  readback.resolve();
  await editing;
  await tick();
  assert.equal(calls[1].history[0].label, '标题');
  assert.deepEqual(calls[1].remaining.named, [{ kind: 'fill', label: '周报', field: '正文' }]);
  calls[1].answer(choose(1, '周报'));
  await tick();
  calls[2].answer(done);
  await tick();
  assert.equal(job().state, 'done');
  assert.deepEqual(
    ops.map(x => x.value),
    ['月报', '周报'],
  );
});

test('a one-shot write keeps its receipt and releases the lease when steering arrives during execution', async t => {
  const write = Promise.withResolvers();
  const { calls, ops, replace, state, job, closed } = await rig(t, {
    target: 'notepad',
    effect: () => write.promise,
  });
  calls[0].answer(choose(1, '周会'));
  await tick();
  assert.equal(state().executing, true);
  const replacement = replace('写入「日程」');
  write.resolve();
  await assert.rejects(replacement, /记事本/);
  await tick();
  assert.equal(job().state, 'done');
  assert.match(job().note, /核实 空白记事本/);
  assert.deepEqual(
    ops.map(x => x.value),
    ['周会'],
  );
  assert.equal(calls.length, 1);
  assert.equal(closed(), 1);
  assert.equal(state(), undefined);
});

test('readback failure ends the entire lease, including a pending revision', async t => {
  const readback = Promise.withResolvers();
  const { calls, ops, replace, job } = await rig(t, { effect: () => readback.promise });
  calls[0].answer(choose(1, '月报'));
  await tick();
  const edit = replace(changes);
  readback.reject(new InputError('不能核实'));
  await assert.rejects(edit, /结束/);
  await tick();
  assert.equal(calls.length, 1);
  assert.equal(ops.length, 1);
  assert.equal(job().state, 'attention');
  assert.match(job().note, /不能核实/);
});

for (const target of ['window', 'browser']) {
  test('stop cancels a paused ' + target + ' lease without a live model or reusing the session', async t => {
    const { app, calls, control, state, closed, job, ops } = await rig(t, { target });
    const old = state();
    await control('pause');
    await control('stop', { revision: 0 });
    await tick();
    calls[0].answer(choose(1, '月报'));
    await tick();
    assert.equal(job().state, 'stopped');
    assert.equal(closed(), 1);
    assert.equal(state(), undefined);
    assert.equal(ops.length, 0);
    await assert.rejects(control('resume', old), /已经结束/);
    const id = await app.act({ action: 'retry', id: old.id, rev: job().rev });
    assert.equal(app.db.job(id).state, 'waiting');
    assert.equal(app.db.job(id).payload.approved, undefined);
  });
}

test('MiniSkydive detects repeats and oscillations, never just a common prefix', () => {
  for (const [input, n] of [
    ['A', 0],
    ['AA', 1],
    ['ABAB', 2],
    ['ABCABC', 3],
    ['ABCABD', 0],
    ['ABABCC', 1],
  ])
    assert.equal(_detect_cycle([...input]), n);
});

test('preview requires a live job and foreground conversation and drops delayed frames', async t => {
  const pending = [];
  const { app, calls, control, space, job, closed } = await rig(t, {
    frame: () => {
      const request = Promise.withResolvers();
      pending.push(request);
      return request.promise;
    },
  });
  const { preview } = app.snapshot(space);
  const other = app.db.space('其他对话');
  const frame = extra => app.act({ action: 'frame', ...preview, ...extra });
  assert.ok(preview.token && preview.id === job().id);
  assert.equal(app.snapshot(other).preview, undefined);
  assert.equal(app.snapshot(space, 90, true).preview, undefined);
  const small = app.snapshot(other, 90, true);
  assert.equal(small.preview, undefined);
  assert.equal(small.control.space, space);
  assert.equal(small.control.id, job().id);
  for (const k of ['goal', 'candidate', 'lastAction', 'manual', 'onWindow', 'help'])
    assert.ok(!(k in small.control));
  assert.equal(app.snapshot(other).control, undefined);
  for (const extra of [{ space: other }, { token: 'old' }, { id: 'mismatch' }])
    assert.deepEqual(await frame(extra), { hidden: true });
  assert.equal(pending.length, 0);
  const a = frame();
  const peer = frame();
  assert.equal(pending.length, 1);
  const bytes = Buffer.from('local test window pixels');
  app.db.pref('current', other);
  pending[0].resolve({ sequence: 1, bytes });
  assert.deepEqual(await a, { hidden: true });
  assert.deepEqual(await peer, { hidden: true });
  assert.deepEqual(await frame(), { hidden: true });
  app.db.pref('current', space);
  const b = frame();
  const watching = frame();
  pending[1].resolve({ sequence: 2, bytes });
  assert.deepEqual(await b, { sequence: 2, bytes });
  assert.deepEqual(await watching, { sequence: 2, bytes });
  await control('pause');
  const c = frame();
  pending[2].reject(new Error('unresponsive'));
  assert.deepEqual(await c, { unavailable: true });
  const d = frame();
  await control('stop');
  await tick();
  assert.equal(closed(), 1);
  pending[3].resolve({ sequence: 3, bytes });
  assert.deepEqual(await d, { hidden: true });
  assert.deepEqual(await frame(), { hidden: true });
  assert.equal(app.snapshot(space).preview, undefined);
  for (const data of [app.snapshot(space), calls, job()])
    assert.ok(!JSON.stringify(data).includes(JSON.stringify(bytes)));
});

test('a resumed viewer receives pixels when the shared request reports no change', async t => {
  const pending = [];
  const { app, space, control } = await rig(t, {
    frame: since => {
      const request = Promise.withResolvers();
      pending.push({ since, ...request });
      return request.promise;
    },
  });
  const { preview } = app.snapshot(space);
  const frame = since => app.act({ action: 'frame', ...preview, since });
  const pixels = { sequence: 8, bytes: Buffer.from('picture'), pointer: [0.1, 0.4] };
  const initial = frame(0);
  pending[0].resolve(pixels);
  assert.deepEqual(await initial, pixels);
  const live = frame(8);
  const resumed = frame(0);
  const behind = frame(7);
  assert.equal(pending.length, 2);
  pending[1].resolve({ same: true });
  assert.deepEqual(await live, { same: true });
  assert.deepEqual(await resumed, pixels);
  assert.deepEqual(await behind, pixels);
  const late = frame(0);
  pending[2].resolve({ same: true });
  assert.deepEqual(await late, pixels);
  assert.deepEqual(
    pending.map(p => p.since),
    [0, 8, 8],
  );
  const dropped = frame(8);
  pending[3].resolve({ unavailable: true });
  assert.deepEqual(await dropped, { unavailable: true });
  const reconnect = frame(0);
  assert.equal(pending[4].since, 0);
  pending[4].resolve({ ...pixels, sequence: 9 });
  assert.equal((await reconnect).sequence, 9);
  await control('stop');
});

test('a missing named step soft pauses the original lease until the user continues', async t => {
  const { app, calls, state, ops, job, control, views, closed } = await rig(t);
  calls[0].answer(choose(1, '月报'));
  await tick();
  calls[1].answer({ action: 'handoff' });
  await tick();
  const paused = state();
  assert.equal(paused.paused, true);
  assert.match(paused.help, /预览/);
  assert.equal(app.detail(job().id).receipts.length, 1);
  assert.equal(closed(), 0);
  await control('resume');
  await tick();
  assert.equal(state().help, undefined);
  assert.ok(views.at(-1).refresh);
  assert.deepEqual(
    calls[2].options.map(x => x.label),
    ['预览'],
  );
  calls[2].answer(choose(2));
  await tick();
  calls[3].answer(done);
  await tick();
  assert.equal(job().state, 'done');
  assert.equal(job().payload.operation, undefined);
  assert.equal(app.detail(job().id).receipts.length, 2);
  assert.deepEqual(
    ops.map(x => x.label),
    ['标题', '预览'],
  );
});
test('a lost readback persists an uncertain boundary, never a retry that replays the effect', async t => {
  const { app, calls, job, ops, id } = await rig(t, {
    effect: async () => {
      throw new InputError('没有回读');
    },
  });
  calls[0].answer(choose(1, '月报'));
  await tick();
  assert.equal(job().state, 'attention');
  assert.equal(app.detail(id).operation, 'uncertain');
  assert.match(job().note, /可能已生效/);
  await assert.rejects(app.act({ action: 'retry', id, rev: job().rev }), /请先核对/);
  assert.equal(ops.length, 1);
  assert.equal(app.db.jobs("kind='computer'").length, 1);
});

test('permission to wait locally cannot be steered into sharing visible window text', async t => {
  const { calls, replace, job, control, ops } = await rig(t, {
    goal: '点击「预览」，再等到状态栏显示「处理完成」',
    status: '只在本机出现的文字\n处理完成',
  });
  assert.equal(calls[0].body, undefined);
  await assert.rejects(replace('读取状态栏文字'), /单独批准/);
  assert.equal(job().state, 'running');
  assert.equal(calls.length, 1);
  assert.equal(ops.length, 0);
  await control('stop');
});
