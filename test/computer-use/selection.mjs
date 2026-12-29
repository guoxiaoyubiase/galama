// Only touch windows created by this test. Never use the user's pointer.
import assert from 'node:assert/strict';
import { Native } from '../../desktop/host/native.mjs';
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
    assert.ok(!('pointer' in (await session.observe())), 'the planner must not receive coordinates');
    console.log('PASS window video', before.bytes.length, after.bytes.length, 'bytes, independent readback');
    assert.deepEqual(await win.read(), ['窗口选择测试', '', 0, 0, 0, 1, 0]);
    await win.paint('BLANK');
    assert.deepEqual(await session.frame(), { unavailable: true }, 'hide both image and cursor');
    await win.paint('NORMAL');
    assert.deepEqual((await session.frame()).pointer, after.pointer);
    await win.paint('SLOW');
    const stalled = session.frame();
    await win.capturing();
    assert.ok((await stalled).unavailable, 'a late image must time out');
    assert.equal(session.frame(), stalled);
    assert.ok((await session.observe('新目标', true)).choices);
    assert.ok((await session.frame()).bytes);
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
