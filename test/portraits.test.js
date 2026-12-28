import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fixture } from './fixture.js';
import { Manager } from '../plugins/galama/lib/manager.js';
import { poses, Portraits, poseInterval } from '../plugins/galama/lib/portraits.js';

const state = () => ({ brain: { status: 'idle' }, settings: { portrait: 'auto' }, tasks: [] });

test('idle rotation is deterministic and uses four unique local images', async () => {
  const p = new Portraits(500);
  assert.deepEqual(Array.from({ length: 5 }, (_, step) => p.current(state(), 500 + step * poseInterval)),
    ['glm', 'study', 'focus', 'success', 'glm']);
  const images = await Promise.all(poses.map(name => readFile(new URL('../plugins/galama/art/' + name + '.png', import.meta.url))));
  for (const [index, image] of images.entries()) {
    assert.equal(image.subarray(0, 8).toString('hex'), '89504e470d0a1a0a');
    assert.ok(image.readUInt32BE(16) >= 512 && image.readUInt32BE(20) >= 512);
    assert.ok(image.length < 3 * 1024 * 1024, 'The host reads base64 as a text resource.');
    assert.equal(image[25], 6, 'RGBA PNG');
    assert.equal(images.findIndex(other => image.equals(other)), index);
  }
});

test('attention, execution and success take priority over idle rotation and a prior preview', () => {
  const s = state(), p = new Portraits(0);
  s.brain.status = 'running';
  assert.equal(p.current(s, 1), 'study');
  p.next(s, 10);
  assert.equal(p.current(s, 11), 'focus');
  assert.equal(p.current(s, 10 + poseInterval), 'study');
  s.tasks.push({ status: 'running' });
  assert.equal(p.current(s, 20), 'focus');
  s.brain.status = 'unknown';
  assert.equal(p.current(s, 30), 'study');
  s.brain.status = 'idle';
  s.tasks[0] = { status: 'passed', updated: 40 };
  assert.equal(p.current(s, 41), 'success');
  assert.equal(p.current(s, 40 + poseInterval), 'study');
  s.tasks[0] = { status: 'changes', updated: 60 };
  assert.equal(p.current(s, 61), 'study');
});

test('previews change no task or saved preference, pinned portraits persist across restarts', async t => {
  const { m, ctx, action, calls, topic } = await fixture(t);
  const first = m.snapshot();
  const stored = await readFile(m.ledger.file, 'utf8');
  assert.equal(first.portrait, 'glm');
  assert.equal(m.snapshot({ stamp: first.stamp, topic }).same, true);
  await action('nextPortrait');
  assert.equal(m.snapshot({ stamp: first.stamp, topic }).portrait, 'study');
  assert.equal(await readFile(m.ledger.file, 'utf8'), stored);
  await assert.rejects(action('settings', { ...m.state.settings, portrait: '../path' }), /形象/);
  await action('settings', { ...m.state.settings, portrait: 'focus' });
  await action('nextPortrait');
  const next = new Manager(ctx);
  await next.init();
  assert.equal(next.snapshot().portrait, 'success');
  assert.equal(next.state.settings.portrait, 'success');
  await next.change({ action: 'settings', ...next.state.settings, portrait: 'auto' });
  assert.equal(next.snapshot().portrait, 'glm');
  assert.equal(calls.length, 0);
});
