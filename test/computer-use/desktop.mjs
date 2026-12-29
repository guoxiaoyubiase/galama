// Two distinct, disposable WinForms applications. Keep the live model
// test and the local-only frame test in separate processes. No desktop
// pictures are logged, written to disk or passed to a model.
import assert from 'node:assert/strict';
import { mkdtemp, realpath } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Assistant } from '../../desktop/host/assistant.mjs';
import { Luna } from '../../desktop/host/luna.mjs';
import { Native } from '../../desktop/host/native.mjs';
import { probe } from './probe.mjs';
import { runComputer } from '../../desktop/host/computer.mjs';
import { windowScope } from '../../desktop/host/control-policy.mjs';

const frames = process.argv.includes('--frames');
const live = process.argv.includes('--live');
const transfer = process.argv.includes('--transfer');
assert.equal(
  [frames, live, transfer].filter(Boolean).length,
  1,
  'Choose local-only --frames or --transfer or metered --live',
);
const calls = [];
const luna = live ? new Luna(process.env.OPENAI_API_KEY, { onUsage: x => calls.push(x.model) }) : null;
delete process.env.OPENAI_API_KEY;
const native = new Native();
const probes = [];
const suffix = randomUUID().slice(0, 8);

function measure(bytes) {
  assert.equal(bytes.readUInt16BE(0), 0xffd8);
  for (let i = 2; i + 9 < bytes.length; ) {
    assert.equal(bytes[i], 0xff);
    if ([0xc0, 0xc1, 0xc2].includes(bytes[i + 1]))
      return [bytes.readUInt16BE(i + 7), bytes.readUInt16BE(i + 5)];
    i += 2 + bytes.readUInt16BE(i + 2);
  }
  throw Error('No frame dimensions');
}

async function localFrames() {
  const source = new AbortController();
  const sessions = [];
  try {
    for (const p of probes) {
      const session = await native.session('window', source.signal, () => {}, {
        desktop: true,
        title: p.name,
        confirm: async info => assert.equal(info.title, p.name),
      });
      sessions.push(session);
      const front = await session.activate();
      const view = await session.observe('', true);
      const field = view.choices.find(c => c.label === '标题' && c.kind === 'fill');
      assert.ok(field);
      await session.perform(field, '仅本地核对');
      const display = await p.monitor();
      const frame = await session.frame();
      assert.ok(frame.bytes);
      const [w, h] = measure(frame.bytes);
      assert.ok(Math.abs(w * display.height - h * display.width) <= Math.max(display.width, display.height));
      assert.ok(w <= 1600 && h <= 1000);
      assert.ok(display.hit(frame.pointer), 'cursor should point to the title field on the full display');
      frame.bytes.fill(0);
      console.log(
        'PASS full monitor and correct cursor, foreground',
        front,
        'display',
        display.width,
        display.height,
        'JPEG',
        w,
        h,
      );
    }
    await probes[0].paint('BLANK');
    assert.ok((await sessions[0].frame()).unavailable, 'a hidden target must stop capture');
    source.abort();
    assert.ok((await sessions[1].frame()).hidden);
    console.log('PASS hidden windows and cancelled sessions cannot supply frames');
  } finally {
    source.abort();
    for (const session of sessions) await session.dispose();
  }
}
// No network, no video consumer, two real .NET processes and real UIA.
// Change each endpoint *after* preflight to check both dispatch barriers.
async function localTransfer() {
  const [a, b] = probes;
  const goal =
    '请把窗口「' + a.name + '」中以「尚未」开头的状态文字复制到窗口「' + b.name + '」的「内容」输入框。';
  const payload = {
    goal,
    target: 'window',
    kind: 'computer',
    approved: true,
    operation: { receipts: [] },
    ...windowScope(goal),
  };
  for (const scenario of ['changed', 'occupied', 'before', 'valid', 'duplicate']) {
    for (const window of probes) await window.paint('RESET-FIELDS');
    if (scenario === 'before') await b.paint('TYPE-BODY');
    if (scenario === 'duplicate') await a.paint('DUPLICATE');
    const engine = { device: { native } };
    const signal = AbortSignal.timeout(32000);
    const log = [];
    const task = runComputer({
      engine,
      job: { id: scenario, space: 'x', payload },
      signal,
      progress: (...args) => log.push(args),
    });
    let last = -1;
    let rounds = 0;
    while (engine.control) {
      signal.throwIfAborted();
      const state = engine.control?.snapshot();
      if (state?.candidate && state.revision !== last) {
        const { candidate, revision } = state;
        assert.ok(revision > last);
        if (last >= 0) await assert.rejects(engine.control.control('allow', last));
        if (candidate.transfer) {
          assert.equal(candidate.transfer.text, '尚未预览');
          assert.equal(rounds, 2);
          assert.equal((await b.read())[1], '');
          if (scenario === 'changed') await a.paint('CHANGE-STATUS');
          if (scenario === 'occupied') await b.paint('TYPE-BODY');
        } else assert.equal(candidate.title, probes[rounds].name);
        await engine.control.control('allow', revision);
        rounds++;
        last = revision;
      }
      await sleep(20);
    }
    const result = await task;
    assert.doesNotMatch(JSON.stringify([log, result]), /尚未预览|尚未排版|我自己的内容/);
    assert.equal((await a.read())[1], '');
    const current = (await b.read())[1];
    if (scenario === 'valid') {
      assert.equal(result.receipts.length, 1, result.summary);
      assert.equal(current, '尚未预览');
    } else {
      assert.ok(result.attention && !result.receipts.length, result.summary);
      assert.equal(current, ['occupied', 'before'].includes(scenario) ? '我自己的内容' : '');
    }
    assert.equal(rounds, scenario === 'before' ? 2 : scenario === 'duplicate' ? 1 : 3, result.summary);
    console.log('PASS real local transfer', scenario, rounds, 'approvals; no values in receipts or progress');
  }
}
async function guided() {
  const dir = await realpath(await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'cross-')));
  const app = new Assistant({ dir, luna, device: { native } });
  const request = luna.request.bind(luna);
  let actions = 0;
  luna.request = (fields, ...args) => {
    const encoded = JSON.stringify(fields);
    assert.ok(!/private old entry|未批准的项目|data:image|input_image|\/9j\/4A/.test(encoded));
    if (fields.text?.format?.name === 'choose_visible_action') {
      actions++;
      const { options, history } = JSON.parse(fields.input);
      console.log(
        'decision',
        actions,
        options.map(x => x.kind + ' ' + x.label),
        history.length,
      );
    }
    return request(fields, ...args);
  };
  const [a, b] = probes;
  const snapshot = () => app.control?.snapshot();
  const job = id => app.db.job(id);
  const act = async (c, operation) =>
    app.act({
      action: 'control',
      space: c.space,
      id: c.id,
      token: c.token,
      revision: c.revision,
      operation,
      confirm: true,
    });
  async function until(check, label) {
    const end = Date.now() + 95000;
    while (!check()) {
      if (Date.now() > end) throw Error(label);
      await app.tick();
      await sleep(35);
    }
  }
  try {
    const goal =
      '@computer-use 请在整个桌面跨应用操作。先在窗口「' +
      a.name +
      '」的标题框中填写「早安记录」，再到窗口「' +
      b.name +
      '」的标题框中填写「午后记录」，最后回到窗口「' +
      a.name +
      '」点击「预览」。';
    const id = await app.act({ action: 'send', goal });
    await until(() => ['done', 'failed'].includes(job(id).state), 'routing');
    assert.equal(job(id).state, 'done', job(id).note);
    const jobs = app.db.jobs("kind='computer'");
    assert.equal(jobs.length, 1);
    const [j] = jobs;
    assert.equal(j.state, 'waiting');
    assert.ok(!j.payload.approved && j.payload.desktop);
    assert.deepEqual(
      j.payload.windows.map(w => w.title),
      probes.map(p => p.name),
    );
    await app.act({ action: 'approve', id: j.id, rev: j.rev });
    const done = () => !['queued', 'running'].includes(job(j.id).state);
    await until(() => snapshot()?.candidate?.position === 1 || done(), 'first confirmation');
    const first = snapshot();
    assert.equal(first?.candidate?.title, a.name, job(j.id).note);
    assert.equal(first.candidate.app, 'NotesProbe');
    assert.equal(first.desktop, true);
    assert.equal(app.snapshot().preview, undefined);
    await act(first, 'allow');
    await until(() => snapshot()?.candidate?.position === 2 || done(), 'second confirmation');
    const next = snapshot();
    assert.equal(next?.candidate?.title, b.name, job(j.id).note);
    assert.equal(next.candidate.app, 'PreviewProbe');
    assert.notEqual(first.revision, next.revision);
    await assert.rejects(act(first, 'allow'));
    assert.equal((await a.read())[0], '');
    assert.equal((await b.read())[0], '');
    console.log(
      'PASS preflight matched both processes, no action before both approvals, stale consent rejected',
    );
    await act(next, 'allow');
    await until(() => snapshot()?.count === 1 || done() || snapshot()?.help, 'first action');
    const lease = snapshot();
    assert.equal(lease?.count, 1, job(j.id).note);
    await act(lease, 'pause');
    await sleep(280);
    assert.ok(snapshot().paused);
    assert.equal(app.snapshot().preview?.target, 'desktop');
    assert.equal((await a.read())[0], '早安记录');
    assert.equal((await b.read())[0], '');
    await act(snapshot(), 'resume');
    await until(() => done() || snapshot()?.help, 'final result');
    const result = job(j.id);
    assert.equal(result.state, 'done', result.note);
    const log = app.detail(j.id).receipts;
    assert.equal(log.length, 3);
    assert.deepEqual((await a.read()).slice(0, 3), ['早安记录', '', 1]);
    assert.deepEqual((await b.read()).slice(0, 3), ['午后记录', '', 0]);
    assert.equal(app.snapshot().preview, undefined);
    assert.ok(calls.length >= 5 && calls.every(m => m === 'gpt-6-luna'));
    console.log(
      'PASS A → pause → B → A, two real title fields, one click, 3 scoped receipts, gpt-6-luna calls',
      calls.length,
    );
  } finally {
    await app.close();
  }
}
try {
  probes.push(await probe('Notes ' + suffix, 'NotesProbe'));
  probes.push(await probe('Viewer ' + suffix, 'PreviewProbe'));
  if (transfer) await localTransfer();
  else if (live) await guided();
  else await localFrames();
} finally {
  await native.dispose();
  for (const p of probes) await p.close();
}
