import assert from 'node:assert/strict';
import test from 'node:test';
import { poses } from '../desktop/shared/labels.mjs';
import { atlas } from '../desktop/ui/pet-atlas.js';
import { poseAt, gestures } from '../desktop/ui/pet-motion.js';
import { stepMs, stride } from '../desktop/shared/pet-steps.mjs';
import { planStroll } from '../desktop/main/pet-geometry.mjs';

test('every costume has two ears, a tail, eyelids and independent motion with a stable resting stance', () => {
  assert.deepEqual(
    Object.keys(atlas).sort(),
    Object.keys(poses)
      .filter(k => k !== 'auto')
      .sort(),
  );
  for (const [key, parts] of Object.entries(atlas)) {
    assert.equal(parts.ears.length, 2);
    assert.ok(parts.tail[2].endsWith('Z'));
    assert.equal(parts.eyes.length, key === 'success' ? 1 : 2);
    const frames = Array.from({ length: 600 }, (_, i) => poseAt(key, i / 30));
    for (const m of frames) {
      assert.doesNotMatch(JSON.stringify(m), /:null|\[null|,null/);
      assert.equal(Math.abs(m.feetY), 0);
      for (const leg of m.legs) assert.ok(!leg.x && !leg.y && !leg.swing);
    }
    const span = read => Math.max(...frames.map(read)) - Math.min(...frames.map(read));
    assert.ok(span(m => m.tail) > 0.18);
    assert.ok(span(m => m.ears[0]) > 0.15 && span(m => m.ears[1]) > 0.15);
    assert.ok(span(m => m.eyes[0]) === 1 && span(m => m.eyes[1]) === 1);
    assert.ok(span(m => m.nod) > 1 && span(m => m.head) > 0.04);
    assert.ok(span(m => m.lookX) > 1.6);
    if (key === 'study') assert.ok(span(m => m.page) > 0.99);
    if (key === 'focus') assert.ok(span(m => m.fingers) > 0.8);
    if (key === 'wave' || key === 'glm') assert.ok(span(m => m.hand) > 0.39);
  }
});
test('winks, naps and jumps are finite overlays; carry, release and gaze are continuous', () => {
  for (const [key, duration] of Object.entries(gestures)) {
    const v = age => poseAt('pet', 0, { gesture: key, age });
    assert.deepEqual(v(duration), poseAt('pet', 0));
    for (let i = 0; i < duration * 30; i++) assert.doesNotMatch(JSON.stringify(v(i / 30)), /null/);
  }
  assert.deepEqual(poseAt('pet', 1.95, { gesture: 'wink', age: 0.37 }).eyes, [0, 1]);
  assert.deepEqual(poseAt('pet', 0, { gesture: 'nap', age: 2.2 }).eyes, [1, 1]);
  const carry = poseAt('pet', 0, { carry: 1, swing: -1 });
  assert.ok(carry.legs[0].x < carry.legs[1].x && carry.feetY < 0);
  assert.notEqual(poseAt('wave', 0, { land: 0.08 }).y, 0);
  assert.equal(poseAt('wave', 0, { land: 2 }).y, 0);
  assert.equal(poseAt('pet', 0, { lookX: -1, attention: 1 }).lookX, -1);
});
test('window and planted foot cancel one another for left and right steps', () => {
  for (const direction of [-1, 1]) {
    const route = { start: 1032, count: 7, direction, step: 32 };
    const sample = t => stride(route, route.start + t * stepMs);
    assert.equal(Math.abs(sample(-1).distance), 0);
    for (let n = 0; n < route.count * 2; n++) {
      const start = sample(n / 2);
      const foot = start.front ? 0 : 1;
      const world = step => step.distance + poseAt('pet', 1, { step }).legs[foot].x;
      for (let j = 0; j <= 24; j++) {
        const step = sample((n + j / 24) / 2);
        assert.ok(Math.abs(world(start) - world(step)) < 1e-7);
        const planted = poseAt('pet', 1, { step }).legs[foot];
        assert.ok(Math.abs(planted.y) + Math.abs(planted.swing) < 1e-7);
      }
    }
    assert.equal(sample(8).distance, 7 * 32 * direction);
    assert.equal(sample(8).done, true);
    assert.equal(sample(8).spread, 0);
  }
});
test('roaming stays on the home display and returns towards its original spot even after many walks', () => {
  for (const scale of [75, 100, 135]) {
    for (const work of [
      { x: -1920, width: 1920 },
      { x: 1566, width: 640 },
      { x: 0, width: 150 },
    ]) {
      const width = Math.min(work.width, Math.max(174, Math.round((137 * scale) / 100) + 51));
      for (const left of [0, (work.width - width) / 2, work.width - width]) {
        let x = left + work.x;
        const home = x + width / 2;
        for (let i = 0; i < 500; i++) {
          const route = planStroll({ x, width }, work, home, scale, i % 3 === 0, (i % 31) / 31);
          if (!route) {
            assert.equal(width, work.width);
            break;
          }
          x += Math.round(stride({ ...route, start: 0 }, 1e5).distance);
          assert.ok(x >= work.x && x + width <= work.x + work.width);
          assert.ok(Math.abs(x + width / 2 - home) <= 1 + (180 * scale) / 100);
        }
      }
    }
  }
});
