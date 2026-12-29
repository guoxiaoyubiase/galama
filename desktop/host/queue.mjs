// Awaited model calls and CLI tasks do not share a slot. Reserve a project
// through process shutdown, including when a user just cancelled an attempt.
import { AssignmentQueue } from '../vendor/minimax/bunny-core.js';
import { win32 } from 'node:path';
import { remoteProject } from '../shared/scope.mjs';

function includes(parent, other) {
  const path = win32.relative(parent, other);
  return path === '' || (path !== '..' && !path.startsWith('..\\') && !win32.isAbsolute(path));
}
export function sameProject(a, b) {
  const left = a.payload.root,
    right = b.payload.root;
  if (!left || !right) return !left && !right && a.space === b.space;
  if (remoteProject(left) || remoteProject(right)) return left === right;
  return includes(left, right) || includes(right, left);
}
function conflicts(a, b) {
  if (!sameProject(a, b)) return false;
  // Distinct worklines on one local root get independent copies. Never
  // overlap ambiguous scopes, nested roots, remote reads or test processes.
  const x = a.payload,
    y = b.payload;
  return !(
    a.space === b.space &&
    x.line &&
    y.line &&
    x.line !== y.line &&
    x.root &&
    x.root === y.root &&
    !remoteProject(x.root) &&
    !x.verify &&
    !y.verify
  );
}
// One immutable scheduling snapshot per tick. The Bunny queue decides FIFO
// admission. The host alone owns project locks, foreground I/O and the chat lane.
export async function admit(ready, running, paused, limit = 3) {
  const front = !running.some(j => j.kind === 'turn') && ready.find(j => j.kind === 'turn');
  const grants = new Set(front ? [front] : []);
  if (!paused && ready.some(j => j.kind !== 'turn')) {
    const active = running.filter(j => j.kind !== 'turn');
    const sessions = active.concat(ready.filter(j => j.kind !== 'turn')).map((job, sessionId) => ({
      sessionId,
      job,
      assignment:
        sessionId < active.length
          ? {}
          : {
              assignerSessionId: job.space,
              pendingStart: { queuedAt: job.ts ?? sessionId, content: job.id },
            },
    }));
    function permitted(record) {
      const { job, assignment } = record;
      if (!assignment.pendingStart) return true;
      if (job.kind === 'computer') return !active.some(j => j.kind === 'computer');
      return job.kind !== 'assignment' || !active.some(j => j.kind === 'assignment' && conflicts(j, job));
    }
    const queue = new AssignmentQueue(
      {
        limit,
        tasks: {
          list: ({ pendingStart }) =>
            pendingStart ? sessions.filter(s => s.assignment.pendingStart) : sessions,
          get: id => sessions[id].assignment,
          clearPendingStart: id => {
            delete sessions[id].assignment.pendingStart;
          },
        },
        sessions: {
          get: id => (permitted(sessions[id]) ? sessions[id] : undefined),
          update: (_id, reason) => {
            throw new Error(reason.errorMessage);
          },
        },
        facts: { status: () => ({ state: 'running' }) },
        worklines: { sessionSpace: id => sessions[id].job.payload?.line },
        conversation: {
          ingress: {
            submit: ({ sessionId }) => {
              const { job } = sessions[sessionId];
              grants.add(job);
              active.push(job);
            },
          },
        },
        logger: {
          warn: ({ error }) => {
            throw error;
          },
        },
      },
      {
        require: space => ({ sessionId: space }),
        origin: caller => caller.sessionId,
        mark: () => {},
      },
    );
    await queue.startPending();
  }
  return ready.filter(j => grants.delete(j));
}
