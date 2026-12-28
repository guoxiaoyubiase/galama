// The panel and the optional desktop window use the same four local images.
// Only the index goes into status.txt. Explicit previews last until the next
// change of activity, or one minute, without changing the saved preference.
export const poses = Object.freeze(['glm', 'study', 'focus', 'success']);
export const poseInterval = 60_000;

function scene(state, now) {
  const busy = ['sending', 'running', 'stopping'];
  if ([state.brain, state.writer, ...state.tasks].some(j => ['attention', 'unknown'].includes(j?.status))) return 'study';
  if (state.tasks.some(j => busy.includes(j.status))) return 'focus';
  if (busy.includes(state.brain.status) || busy.includes(state.writer?.status)) return 'study';
  if (state.tasks.some(j => ['passed', 'accepted'].includes(j.status) && now - j.updated < poseInterval)) {
    return 'success';
  }
  if (state.tasks.some(j => ['review', 'changes', 'failed'].includes(j.status) && now - j.updated < poseInterval)) {
    return 'study';
  }
  return 'idle';
}

export class Portraits {
  constructor(now = Date.now()) {
    this.started = now;
  }

  current(state, now = Date.now()) {
    if (poses.includes(state.settings.portrait)) return state.settings.portrait;
    const mode = scene(state, now);
    if (this.preview && this.preview.scene === mode && now < this.preview.until) return this.preview.pose;
    this.preview = undefined;
    if (mode !== 'idle') return mode;
    return poses[Math.floor(Math.max(0, now - this.started) / poseInterval) % poses.length];
  }

  next(state, now = Date.now()) {
    const pose = poses[(poses.indexOf(this.current(state, now)) + 1) % poses.length];
    if (poses.includes(state.settings.portrait)) state.settings.portrait = pose;
    else this.preview = { pose, scene: scene(state, now), until: now + poseInterval };
    return pose;
  }
}
