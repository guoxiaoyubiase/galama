// Awaited model calls and CLI tasks do not share a slot. Reserve a project
// through process shutdown, including when a user just cancelled an attempt.
import { win32 } from 'node:path';

function includes(parent, other) {
  const path = win32.relative(parent, other);
  return path === '' || (path !== '..' && !path.startsWith('..\\') && !win32.isAbsolute(path));
}
export function sameProject(a, b) {
  const left = a.payload.root,
    right = b.payload.root;
  if (!left || !right) return !left && !right && a.space === b.space;
  return includes(left, right) || includes(right, left);
}
export function admit(ready, running, paused) {
  const granted = [];
  const slots = [...running];
  for (const job of ready) {
    if (job.kind === 'turn') {
      if (slots.some(j => j.kind === 'turn')) continue;
    } else {
      if (paused || slots.filter(j => j.kind !== 'turn').length >= 3) continue;
      if (job.kind === 'assignment' && slots.some(j => j.kind === 'assignment' && sameProject(j, job)))
        continue;
    }
    slots.push(job);
    granted.push(job);
  }
  return granted;
}
