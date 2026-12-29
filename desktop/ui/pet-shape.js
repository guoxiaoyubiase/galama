// Limit the native hit region to the existing artwork and visible tools.
// Shape computation reads only the packaged portrait, never the desktop.
function silhouette(img, rect) {
  const w = Math.ceil(rect.width),
    h = Math.ceil(rect.height);
  if (!w || !h || !img.naturalWidth) return [];
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  const scale = Math.min(w / img.naturalWidth, h / img.naturalHeight);
  const width = img.naturalWidth * scale,
    height = img.naturalHeight * scale;
  ctx.drawImage(img, (w - width) / 2, (h - height) / 2, width, height);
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

export function trackPetShape(img, widgets, send) {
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
        shape = silhouette(img, avatar);
      } catch {}
      if (shape?.length) for (const row of shape) include(row, 6);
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
