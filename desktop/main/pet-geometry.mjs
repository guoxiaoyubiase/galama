// Coordinates are DIPs within each monitor's work area. Never override
// ZCode's process-wide device scale or interpolate over monitor gaps.
const clamp = (value, low, high) => Math.max(low, Math.min(high, Math.round(value)));
export function home(work) {
  return { x: work.x + work.width - 132, y: work.y + work.height - 44 };
}
// The saved point is the centre of the bottom edge. A vertical stack of
// monitors shares that edge, so use the last pixel *inside* the old PET.
export const inside = point => ({ x: point.x, y: point.y - 1 });
export function petBounds(anchor, size, work, snap = false) {
  const width = Math.min(work.width, clamp(size.width, 150, 462));
  const height = Math.min(work.height, clamp(size.height, 90, 560));
  const near = (v, lo, hi) => (snap && v - lo <= 14 ? lo : snap && hi - v <= 14 ? hi : clamp(v, lo, hi));
  return {
    width,
    height,
    x: near(anchor.x - width / 2, work.x, work.x + work.width - width),
    y: near(anchor.y - height, work.y, work.y + work.height - height),
  };
}
// Velocity in display-independent pixels per millisecond. Only direct
// dragging crosses displays. A short free glide stays on the release
// display and loses speed at taskbar or work-area edges.
export function petGlide(bounds, area, vx, vy) {
  let { x, y } = bounds;
  const { width, height } = bounds;
  const scale = Math.min(1, 1.8 / Math.hypot(vx, vy));
  vx *= scale;
  vy *= scale;
  let elapsed = 0;
  return ms => {
    elapsed += ms;
    ms = Math.min(32, ms);
    const decay = Math.exp(-ms / 120);
    x += vx * 120 * (1 - decay);
    y += vy * 120 * (1 - decay);
    const right = area.x + area.width - width;
    const bottom = area.y + area.height - height;
    vx *= decay * (x < area.x || x > right ? -0.32 : 1);
    vy *= decay * (y < area.y || y > bottom ? -0.32 : 1);
    x = Math.min(right, Math.max(area.x, x));
    y = Math.min(bottom, Math.max(area.y, y));
    return { x: Math.round(x), y: Math.round(y), done: elapsed >= 450 || Math.hypot(vx, vy) < 0.04 };
  };
}

// Keep the original screen choice when a display is briefly unavailable.
// Legacy records have only x/y and are valid until the next manual move.
export function rememberPosition(anchor, display) {
  const { id, workArea: w } = display;
  if (!Number.isSafeInteger(id) || id === -1 || !(w.width > 0 && w.height > 0)) return anchor;
  const portion = v => Math.max(0, Math.min(1, v));
  return { ...anchor, id, u: portion((anchor.x - w.x) / w.width), v: portion((anchor.y - w.y) / w.height) };
}
export function restorePosition(saved, screen) {
  const fallback = () => home(screen.getPrimaryDisplay().workArea);
  if (!saved || ![saved.x, saved.y].every(Number.isSafeInteger)) return fallback();
  if (
    !Number.isSafeInteger(saved.id) ||
    ![saved.u, saved.v].every(v => v >= 0 && v <= 1 && Number.isFinite(v))
  )
    return { x: saved.x, y: saved.y };
  const work = screen.getAllDisplays().find(d => d.id === saved.id)?.workArea;
  if (!work) return fallback();
  return {
    x: clamp(work.x + work.width * saved.u, work.x, work.x + work.width - 1),
    y: clamp(work.y + work.height * saved.v, work.y + 1, work.y + work.height),
  };
}

// A stroll never leaves the current work area or drifts across the desktop.
// The centre of the last manually saved position remains the home base.
export function planStroll(bounds, work, homeX, scale, manual, random = Math.random()) {
  const { x, width } = bounds,
    centre = x + width / 2;
  const reach = (180 * scale) / 100;
  const step = (32 * ((148 * scale) / 100) * 1.08) / 414;
  const left = Math.min(x - work.x, centre - homeX + reach);
  const right = Math.min(work.x + work.width - width - x, homeX + reach - centre);
  const direction = left > right ? -1 : 1;
  const room = Math.floor(Math.max(left, right) / step);
  if (room < 1) return;
  const count = Math.min(room, manual ? 3 : 5 + Math.floor(random * 5));
  return { step, direction, count };
}
