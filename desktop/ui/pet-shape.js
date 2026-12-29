// Limit the native hit region to the existing artwork and visible tools.
// Shape computation reads only the packaged portrait, never the desktop.
import { poseAt } from './pet-motion.js';
import { stride, stepMs } from '../shared/pet-steps.mjs';

export const padding = 6;
// Cache a swept silhouette including both extremes of the ears, charms
// and feet. The native region must not chase a tail at the frame rate.
export function motionMask(rig, key) {
  const mask = document.createElement('canvas');
  mask.width = rig.width;
  mask.height = rig.height;
  const context = mask.getContext('2d');
  for (const [t, extra] of [
    [0.18, {}],
    [0.88, { carry: 1, swing: 1 }],
    [1.6, { carry: 1, swing: -1 }],
    [2.33, { gesture: 'nap', age: 1.2 }],
    [1.3, { gesture: 'nap', age: 2 }],
    [1.11, { gesture: 'pet', age: 0.67, attention: 0.35, lookX: -1 }],
    [3.65, { gesture: 'pet', age: 0.67, lookX: 1 }],
    [2.89, { gesture: 'pet', age: 1.33 }],
    [3.55, { gesture: 'cheer', age: 0.33 }],
    [2.41, { gesture: 'cheer', age: 0.55 }],
    [4.57, { step: stride({ start: 0, count: 1, step: 32, direction: 1 }, stepMs / 2) }],
  ])
    rig.draw(context, poseAt(key, t, extra));
  return mask;
}

export function silhouette(img, rect, mask) {
  const w = Math.ceil(rect.width),
    h = Math.ceil(rect.height);
  if (!w || !h || !img.naturalWidth) return [];
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const source = mask || img;
  const rawWidth = mask?.width || img.naturalWidth,
    rawHeight = mask?.height || img.naturalHeight;
  const scale = Math.min(w / rawWidth, h / rawHeight);
  const width = rawWidth * scale,
    height = rawHeight * scale;
  ctx.drawImage(source, (w - width) / 2, (h - height) / 2, width, height);
  const pixels = ctx.getImageData(0, 0, w, h).data;
  const rows = [];
  for (let y = 0; y < h; y += 4) {
    let left = w,
      right = -1;
    for (let t = y; t < Math.min(h, y + 4); t++) {
      for (let x = 0; x < w; x++)
        if (pixels[(t * w + x) * 4 + 3] > 12) {
          left = Math.min(left, x);
          right = Math.max(right, x);
        }
    }
    if (right >= left)
      rows.push({ left: rect.left + left, top: rect.top + y, width: right - left + 1, height: 4 });
  }
  return rows;
}

export function trackPetShape(img, widgets, send, envelope) {
  let last, queue;
  function refresh() {
    if (queue) return;
    queue = requestAnimationFrame(() => {
      queue = undefined;
      const width = innerWidth,
        height = innerHeight;
      const avatar = img.getBoundingClientRect();
      const parts = widgets.map(n => n.getBoundingClientRect()).filter(r => r.width && r.height);
      const signature = JSON.stringify([img.dataset.pose, img.complete, width, height, avatar, ...parts]);
      if (signature === last) return;
      last = signature;
      const regions = [];
      function include(rect, margin) {
        const x = Math.max(0, Math.floor(rect.left - margin)),
          y = Math.max(0, Math.floor(rect.top - margin));
        const right = Math.min(width, Math.ceil(rect.left + rect.width + margin)),
          bottom = Math.min(height, Math.ceil(rect.top + rect.height + margin));
        if (right > x && bottom > y) regions.push({ x, y, width: right - x, height: bottom - y });
      }
      let shape;
      try {
        const live = envelope();
        shape = silhouette(img, live?.canvas.getBoundingClientRect() || avatar, live?.mask);
      } catch {}
      if (shape?.length) for (const row of shape) include(row, padding);
      else include(avatar, 5);
      for (const item of parts) include(item, 8);
      send({ kind: 'shape', width, height, regions });
    });
  }
  const observer = new ResizeObserver(refresh);
  for (const item of [img, ...widgets]) observer.observe(item);
  img.addEventListener('load', () => {
    last = undefined;
    refresh();
  });
  window.addEventListener('resize', refresh);
  return (force = false) => {
    if (force) last = undefined;
    refresh();
  };
}
