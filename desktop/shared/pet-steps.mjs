// One clock for the native window and both feet. Each half-step has a
// planted foot. The planted boot moves exactly opposite the moving window.
export const stepMs = 780;
export function stride(walk, now) {
  const t = Math.max(0, Math.min(walk.count, (now - walk.start) / stepMs));
  const half = Math.floor(2 * t);
  const phase = 2 * t - half;
  const lift = Math.sin(phase * Math.PI);
  const progress = (1 - Math.cos(phase * Math.PI)) / 2;
  const spread = half % 2 ? 1 - progress : progress;
  const front = (half % 2 === 0) === walk.direction > 0;
  return {
    distance: (walk.direction * walk.step * (half + progress)) / 2,
    spread,
    lift,
    front,
    lean: Math.sin(t * Math.PI * 2) * walk.direction,
    done: t >= walk.count,
  };
}
