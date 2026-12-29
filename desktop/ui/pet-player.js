import { stride } from '../shared/pet-steps.mjs';
import { showArt } from './art.js';
import { poseAt, gestures } from './pet-motion.js';
import { createRig } from './pet-rig.js';
import { motionMask } from './pet-shape.js';

// The image owns layout, accessibility and the static fallback. One actor per
// visible portrait. Nothing on a frame boundary touches IPC, storage or layout.
export function createPlayer(img, onActive = () => {}) {
  const frame = document.createElement('span'),
    canvas = document.createElement('canvas');
  frame.className = 'petFigure';
  canvas.setAttribute('aria-hidden', 'true');
  canvas.hidden = true;
  img.replaceWith(frame);
  frame.append(img, canvas);
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let visible = false,
    enabled = false,
    free = false,
    active = false,
    rig,
    ctx,
    key,
    mood,
    mask,
    request,
    next = 0,
    last = 0,
    elapsed = 0,
    strokeX,
    direction = 0,
    strokeAt = 0,
    reward = false,
    over = false,
    held = false,
    dropped = -Infinity,
    gesture,
    gestureAt = 0,
    walk;
  const signal = { lookX: 0, lookY: 0, attention: 0, carry: 0, swing: 0 };
  function delay() {
    next = elapsed + 9 + Math.random() * 12;
  }
  function play(action) {
    if (!active || !Object.hasOwn(gestures, action) || walk || held) return;
    gesture = action;
    gestureAt = elapsed;
    delay();
  }
  function display(value) {
    if (active === value) return;
    active = value;
    canvas.hidden = !active;
    frame.classList.toggle('playing', active);
    onActive(active);
  }
  function halt() {
    cancelAnimationFrame(request);
    rig = request = walk = gesture = mask = undefined;
    last = 0;
    signal.swing = signal.carry = signal.attention = 0;
    dropped = -Infinity;
    display(false);
  }
  function paint(now) {
    const dt = last ? Math.min(0.1, (now - last) / 1000) : 0;
    if (last && dt < 0.03) {
      request = requestAnimationFrame(paint);
      return;
    }
    last = now;
    elapsed += dt;
    if (reward) {
      gesture = 'cheer';
      gestureAt = elapsed;
      reward = false;
      delay();
    }
    if (gesture && elapsed - gestureAt >= gestures[gesture]) gesture = undefined;
    if (free && !held && !over && !walk && elapsed >= next) play(Math.random() < 0.3 ? 'nap' : 'wink');
    const ease = 1 - Math.exp(-dt * 14);
    signal.attention += (Number(over && !held) - signal.attention) * ease;
    signal.carry += (Number(held) - signal.carry) * ease;
    signal.swing *= Math.exp(-dt * 7);
    signal.land = elapsed - dropped;
    signal.gesture = gesture;
    signal.age = elapsed - gestureAt;
    signal.step = walk ? stride(walk, performance.timeOrigin + now) : undefined;
    if (signal.step?.done) {
      walk = undefined;
      delay();
    }
    signal.mood = mood;
    try {
      ctx.clearRect(0, 0, canvas.width, canvas.height);
      rig.draw(ctx, poseAt(key, elapsed, signal));
    } catch {
      return halt();
    }
    display(true);
    request = requestAnimationFrame(paint);
  }
  function sync() {
    if (
      !visible ||
      document.hidden ||
      !enabled ||
      reduced.matches ||
      !img.complete ||
      !key ||
      img.dataset.art !== key ||
      img.naturalHeight !== 372
    )
      return halt();
    if (rig) return;
    try {
      ctx = canvas.getContext('2d');
      if (!ctx) return;
      rig = createRig(img, key);
      canvas.width = rig.width;
      canvas.height = rig.height;
      delay();
      request = requestAnimationFrame(paint);
    } catch {
      halt();
    }
  }
  new IntersectionObserver(([entry]) => {
    visible = entry.isIntersecting;
    sync();
  }).observe(img);
  document.addEventListener('visibilitychange', sync);
  reduced.addEventListener('change', sync);
  canvas.addEventListener('contextlost', halt);
  canvas.addEventListener('contextrestored', sync);
  img.addEventListener('load', sync);
  img.addEventListener('error', halt);
  frame.addEventListener('pointerenter', () => {
    over = true;
    if (gesture === 'nap') {
      if (elapsed - gestureAt < 0.45) gesture = undefined;
      else gestureAt = Math.min(gestureAt, elapsed - 4.7);
    }
    delay();
  });
  frame.addEventListener('pointermove', event => {
    if (held || !active || event.buttons) return;
    const b = img.getBoundingClientRect();
    signal.lookX = Math.max(-1, Math.min(1, ((event.clientX - b.left) / b.width) * 2 - 1));
    signal.lookY = Math.max(-1, Math.min(1, ((event.clientY - b.top) / b.height) * 2 - 1));
    // Two deliberate strokes across the ears, not a single pass through the
    // transparent window. Dragging, typing and control take precedence.
    if (!free || signal.lookY > -0.16 || gesture === 'pet') return;
    const x = signal.lookX;
    if (strokeX === undefined || elapsed - strokeAt > 1.1) {
      strokeX = x;
      direction = 0;
      strokeAt = elapsed;
    } else if (Math.abs(x - strokeX) > 0.36) {
      const sign = Math.sign(x - strokeX);
      if (direction * sign < 0) play('pet');
      direction = sign;
      strokeX = x;
      strokeAt = elapsed;
    }
  });
  frame.addEventListener('pointerleave', () => {
    strokeX = undefined;
    over = false;
  });
  return {
    show(pose, mode, motion, relax = true) {
      if (pose !== key) {
        halt();
        key = pose;
      }
      if (mood !== mode || free !== relax) {
        reward = !!(
          motion &&
          visible &&
          !reduced.matches &&
          !held &&
          mood &&
          mood !== mode &&
          mode === 'success'
        );
        gesture = undefined;
        delay();
      }
      mood = mode;
      free = relax;
      enabled = motion;
      showArt(img, key);
      sync();
    },
    carry(dx) {
      if (dx === undefined) {
        if (held) dropped = elapsed;
        held = false;
        return;
      }
      held = true;
      gesture = walk = undefined;
      signal.swing = Math.min(1, Math.max(-1, signal.swing * 0.6 + dx / 15));
    },
    walk(plan) {
      walk = active ? plan : undefined;
      gesture = undefined;
      delay();
    },
    envelope() {
      if (active && rig) return { mask: (mask ??= motionMask(rig, key)), canvas };
    },
    play,
  };
}
