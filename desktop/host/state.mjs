// Adapt the desktop's durable assignment and workline records to Bunny's
// incremental state block. Only commit the delivery baseline with the reply.
import {
  renderTaskDelta,
  renderContextDelta,
  spaceContextRevision,
  taskRow,
} from '../vendor/minimax/bunny-core.js';
import { sensitive } from '../shared/content.mjs';
import { states } from '../shared/labels.mjs';

const statuses = {
  queued: 'queued',
  blocked: 'queued',
  running: 'running',
  checking: 'reviewing',
  waiting: 'waiting_approval',
  paused: 'waiting_answer',
  attention: 'review_failed',
  interrupted: 'failed',
  failed: 'failed',
  stopped: 'stopped',
};
const clean = s =>
  sensitive(s)
    ? ''
    : s
        .replace(/[\r\n\t]+/g, ' ')
        .trim()
        .slice(0, 240);
function assignment(row, space, index, now) {
  const completion =
    row.state === 'done'
      ? { state: 'completed', at: row.updated, reason: row.reviewed ? 'review_passed' : undefined }
      : undefined;
  return {
    session: { sessionId: row.id, updatedAtMs: row.updated },
    state: row.awaiting ? 'waiting_answer' : statuses[row.state] || 'completed',
    assignment: { assignerSessionId: space, completion },
    stalled: row.state === 'running' && now - row.updated >= 600000,
    detail: [String(index + 1), clean(row.title), states[row.state], clean(row.note)].filter(Boolean),
  };
}
export function changesSinceReply(db, space, activities, scope) {
  const key = 'changes:' + space,
    saved = db.pref(key);
  const baseline = saved ? new Map(saved) : undefined;
  const tasks = activities.flatMap((j, i) =>
    j.kind === 'assignment' ? [assignment(j, space, i, db.now())] : [],
  );
  const changes = renderTaskDelta({
    tasks,
    baseline,
    sessionId: space,
    partial: true,
    explained: new Set(),
    render: (item, label) => taskRow(label, item.detail),
  });
  const edited = renderContextDelta({
    spaces: scope.selected,
    baseline,
    safe: clean,
    read: id => {
      const row = scope.selected.find(s => s.id === id);
      return { goal: row.objective, summary: row.context, revision: spaceContextRevision(row.context) };
    },
  });
  const next = new Map(baseline);
  for (const [k, v] of [...changes.updates, ...edited.updates]) {
    next.delete(k);
    if (v !== null) next.set(k, v);
  }
  return {
    lines: [...changes.lines, ...edited.lines.slice(0, 8)],
    commit: () => db.pref(key, [...next].slice(-240)),
  };
}

// A brief never overwrites the owner's notes. Show the last real task and
// open decisions, even after a restart without a fresh model turn.
export function progress(db, space, line, limit = 4) {
  const since = db.get('SELECT ts FROM messages WHERE n=?', db.thread(space).since)?.ts || 0;
  return db
    .all(
      'SELECT j.id,j.title,j.state,j.updated,j.note FROM jobs j LEFT JOIN messages m ON j.id=m.job ' +
        "WHERE j.space=? AND json_extract(j.payload,'$.line')=? AND j.kind NOT IN ('forget','manage','digest','turn') " +
        "AND j.state!='archived' AND j.updated>? AND COALESCE(json_extract(m.extra,'$.private'),0)=0 AND COALESCE(json_extract(m.extra,'$.noMemory'),0)=0 " +
        "ORDER BY j.state IN ('waiting','attention','interrupted','failed') DESC,j.updated DESC,j.rowid DESC LIMIT ?",
      space,
      line,
      since,
      limit,
    )
    .map(r => ({ id: r.id, title: clean(r.title), state: r.state, updated: r.updated, note: clean(r.note) }));
}
