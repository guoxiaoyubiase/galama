// Only touch windows created by this test. Never use the user's pointer.
import assert from 'node:assert/strict';
import { Native } from '../../desktop/host/native.mjs';
import { Previews } from '../../desktop/host/previews.mjs';
import { probe } from './probe.mjs';

const native = new Native();
const win = await probe();
const open = (title, confirm, signal = AbortSignal.timeout(20000)) =>
  native.session('window', signal, () => {}, { title, confirm });
try {
  const untouched = ['', '', 0, 0, 0, 1, 0];
  const name = win.name;
  let prompts = 0;
  const twin = await probe(name);
  try {
    for (const caption of [name, name.slice(0, -1), name + ' missing']) {
      await assert.rejects(
        open(caption, () => prompts++),
        /唯一/,
      );
    }
    assert.equal(prompts, 0);
    assert.deepEqual(await twin.read(), untouched);
  } finally {
    await twin.close();
  }
  const cancel = new AbortController();
  await assert.rejects(
    open(
      name,
      candidate => {
        assert.deepEqual(candidate, { app: 'WindowProbe', title: name });
        cancel.abort();
      },
      cancel.signal,
    ),
    { name: 'AbortError' },
  );
  assert.deepEqual(await win.read(), untouched);
  const session = await open(name, candidate => {
    assert.equal(candidate.title, name);
    prompts++;
  });
  try {
    assert.equal(prompts, 1);
    const [before, shared] = await Promise.all([session.frame(), session.frame()]);
    assert.equal(before, shared);
    assert.ok(before.bytes?.length > 500, JSON.stringify({ empty: before.unavailable }));
    assert.equal(before.bytes.readUInt16BE(), 0xffd8);
    assert.equal(before.pointer, undefined, 'no guessed pointer before the first operation');
    assert.deepEqual(await session.frame(before.sequence), { same: true }, 'static frame skips JPEG');
    const stale = (await session.observe()).choices[0];
    const { choices } = await session.observe('新目标', true);
    assert.ok(choices.every(c => !['主题', '忽略', '同步数据'].includes(c.label)));
    await assert.rejects(session.perform(stale, '月报'), /变化/);
    assert.deepEqual(await win.read(), untouched);
    await Promise.all([
      session.frame(),
      session.perform(
        choices.find(c => c.label === '标题'),
        '窗口选择测试',
      ),
    ]);
    const after = await session.frame();
    assert.ok(after.sequence >= before.sequence + 2);
    assert.equal(after.bytes.readUInt16BE(), 0xffd8);
    assert.ok(!after.bytes.equals(before.bytes));
    const [x, y] = after.pointer;
    assert.ok(
      x > 0 && x < 0.86 && y > 0.01 && y < 0.08,
      'tip must fall in the first field: ' + after.pointer,
    );
    assert.deepEqual((await session.frame()).pointer, after.pointer);
    const refresh = await session.frame(after.sequence);
    assert.ok(refresh.bytes && refresh.sequence > after.sequence, 'older viewers need the complete frame');
    assert.deepEqual(refresh.pointer, after.pointer);
    assert.deepEqual(await session.frame(refresh.sequence), { same: true });
    assert.ok(!('pointer' in (await session.observe())), 'the planner must not receive coordinates');
    console.log('PASS window video', before.bytes.length, after.bytes.length, 'bytes, independent readback');
    assert.deepEqual(await win.read(), ['窗口选择测试', '', 0, 0, 0, 1, 0]);
    await win.paint('BLANK');
    assert.deepEqual(
      await session.frame(refresh.sequence),
      { unavailable: true },
      'hide both image and cursor',
    );
    await win.paint('NORMAL');
    const restored = await session.frame(refresh.sequence);
    assert.ok(restored.bytes, 'a restored window must provide a fresh image');
    assert.deepEqual(restored.pointer, after.pointer);
    await win.paint('MOVE');
    const previews = new Previews();
    const task = {
      id: 'window-1',
      space: 'a',
      kind: 'computer',
      payload: { approved: true, target: 'window' },
    };
    const release = previews.open(task, new AbortController().signal, session.frame);
    const current = () => previews.current(task.space, task);
    const watch = since => previews.pull({ ...current(), since }, current);
    try {
      const [a, b] = await Promise.all([watch(0), watch(0)]);
      assert.ok(a.bytes?.length > 500);
      assert.equal(a.bytes, b.bytes, 'both viewers share one real JPEG');
      assert.deepEqual(a.pointer, restored.pointer, 'moving the window must not offset the pointer');
      const [steady, late] = await Promise.all([watch(a.sequence), watch(0)]);
      assert.deepEqual(steady, { same: true });
      assert.equal(late.sequence, a.sequence);
      assert.deepEqual(late.pointer, a.pointer);
      assert.ok(late.bytes.equals(a.bytes));
      console.log('PASS two viewers at different positions on a moved WinForms window');
    } finally {
      release();
    }
    await win.paint('SLOW');
    const stalled = session.frame();
    await win.capturing();
    assert.ok((await stalled).unavailable, 'a late image must time out');
    assert.equal(session.frame(), stalled);
    assert.ok((await session.observe('新目标', true)).choices);
    const settled = await session.frame();
    assert.ok(settled.bytes);
    await session.perform(
      (await session.observe()).choices.find(c => c.label === '区分大小写'),
      '',
    );
    const changed = await session.frame(settled.sequence);
    assert.ok(changed.bytes && changed.sequence > settled.sequence);
    const [left, top] = changed.pointer;
    assert.ok(
      left > 0.01 && left < 0.31 && top > 0.78 && top < 0.85,
      'tip must stay on the lower checkbox through DPI conversion: ' + changed.pointer,
    );
    assert.deepEqual(await session.frame(changed.sequence), { same: true });
    console.log('PASS static frames, refresh on action and full-frame pointer', changed.pointer);
    console.log(
      'PASS hidden window, stall timeout without frame queue, independent command reply and recovery',
    );
  } finally {
    session.dispose();
  }
  assert.deepEqual(await session.frame(), { hidden: true });
  const kill = new AbortController();
  const slow = await open(name, () => {}, kill.signal);
  await win.paint('SLOW');
  await win.capturing();
  const capture = slow.frame();
  await new Promise(resolve => setTimeout(resolve, 170));
  const at = Date.now();
  kill.abort();
  assert.ok((await capture).hidden, 'aborted frame was not discarded');
  assert.ok(Date.now() - at < 1200, 'stop must not wait for a slow window');
  console.log('PASS stop during a non-responding window', Date.now() - at, 'ms');
  console.log(
    'PASS duplicate, partial, missing and cancelled window targets; stale control, exact window readback',
  );
} finally {
  await native.dispose();
  await win.close();
}
