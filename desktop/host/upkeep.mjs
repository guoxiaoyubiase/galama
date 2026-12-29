// Idle upkeep never dispatches work. All evidence stays in its source
// conversation and workline. An edit invalidates a candidate before publication.
import {
  BunnySpaceTidyService,
  IDLE_MS,
  MIN_PASS_INTERVAL_MS,
  WriteReviewBlockedError,
} from '../vendor/minimax/bunny-core.js';
import { ensure, safeError } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';
import { usable } from './recall.mjs';

const dailyKey = space => 'upkeep:' + space;
const repeated = (last, now) =>
  last &&
  (new Date(last).toDateString() === new Date(now).toDateString() || now - last < MIN_PASS_INTERVAL_MS);
const labels = { decision: '决定', rule: '约定', open: '待定', result: '交付' };
const quietSince = db =>
  db.get("SELECT coalesce(max(ts),0) AS latest FROM messages WHERE role='user'").latest;

function evidence(db, space) {
  const thread = db.thread(space);
  let cursor = Math.max(thread.since, db.pref(dailyKey(space)) || 0),
    size = 0;
  const waiting = new Set((db.pref('upkeep.wait:' + space) || []).filter(n => n > thread.since));
  const items = [];
  for (const row of db.db
    .prepare(
      "SELECT m.*,j.kind,j.state,coalesce((SELECT line FROM line_messages WHERE n=m.n LIMIT 1),json_extract(j.payload,'$.line'),'') AS line " +
        "FROM messages m LEFT JOIN jobs j ON j.id=m.job WHERE m.space=? AND (m.n>? OR m.n IN (SELECT value FROM json_each(?))) AND m.role IN ('user','assistant') ORDER BY m.n LIMIT 500",
    )
    .iterate(space, cursor, JSON.stringify([...waiting]))) {
    // Wait for unfinished work, whose final result can replace this same row.
    // Save its ID for a separate pass instead of holding up every later message.
    if (items.length >= 80 || size > 22000) break;
    cursor = Math.max(cursor, row.n);
    waiting.delete(row.n);
    if (!usable(row) || JSON.parse(row.extra).provider || row.kind === 'session') continue;
    const user = row.role === 'user';
    if (!user && (row.kind === 'turn' || !['done', 'attention'].includes(row.state))) {
      if (row.kind && ['queued', 'waiting', 'blocked', 'running', 'checking', 'paused'].includes(row.state))
        waiting.add(row.n);
      continue;
    }
    if (row.line && !db.get('SELECT 1 FROM worklines WHERE id=? AND space=? AND archived=0', row.line, space))
      continue;
    const text = row.body.slice(0, 1300);
    items.push({ n: row.n, user, line: row.line, text, ts: row.ts });
    size += text.length;
  }
  return { items, cursor, waiting: [...waiting] };
}

function commit(db, space, batch, notes, epoch) {
  return db.tx(() => {
    const groups = new Map();
    let saved = 0;
    for (const note of notes.slice(0, 16)) {
      const source = batch.items.find(r => r.n === note?.n);
      const quote = typeof note?.quote === 'string' ? note.quote.trim() : '';
      if (
        !source ||
        quote.length < 2 ||
        quote.length > 280 ||
        !source.text.includes(quote) ||
        sensitive(quote) ||
        !Object.hasOwn(labels, note.kind) ||
        source.user === (note.kind === 'result')
      )
        continue;
      const row = db.get('SELECT * FROM messages WHERE n=? AND space=?', source.n, space);
      if (!row || !usable(row) || !row.body.includes(quote)) continue;
      const group = groups.get(source.line) || [];
      if (group.some(r => r.quote === quote)) continue;
      group.push({ message: source.n, kind: labels[note.kind], quote });
      groups.set(source.line, group);
      // Only honor an explicit, still-unprocessed request to remember a quote.
      // Never overwrite an existing decision, or infer global preferences here.
      if (
        note.kind === 'rule' &&
        /记住|记下来|帮我记|remember\b/iu.test(source.text) &&
        !db.get('SELECT 1 FROM memory WHERE origin=?', source.n)
      ) {
        saved += db.remember(
          space,
          source.n,
          [{ kind: 'fact', fact: quote, quote, scope: 'space' }],
          epoch,
          source.line || undefined,
        );
      }
    }
    for (const [line, rows] of groups) {
      db.run(
        'INSERT INTO recaps(space,line,ts,body,sources) VALUES (?,?,?,?,?)',
        space,
        line,
        db.now(),
        rows.map(r => r.kind + ' · ' + r.quote).join('\n'),
        JSON.stringify(rows),
      );
    }
    db.pref(dailyKey(space), batch.cursor);
    db.pref('upkeep.wait:' + space, batch.waiting);
    return { saved, groups: groups.size };
  });
}

async function organize(engine, spaces, signal) {
  const db = engine.db;
  const stats = { saved: 0, groups: 0, tidied: 0, refused: 0 };
  const still = () => {
    signal.throwIfAborted();
    ensure(!engine.closed && db.settings().memory, '记忆已关闭。');
  };
  for (const space of spaces) {
    still();
    const batch = evidence(db, space);
    const epoch = db.epoch(space),
      version = db.epoch(space, 'memoryVersion');
    const notes = batch.items.length ? await engine.luna.collectNotes(batch.items, signal) : [];
    still();
    ensure(
      db.epoch(space) === epoch && db.epoch(space, 'memoryVersion') === version,
      '记忆已更改，跳过本次整理。',
    );
    const result = commit(db, space, batch, notes, epoch);
    stats.saved += result.saved;
    stats.groups += result.groups;
  }
  const targets = db.all(
    'SELECT id,space,name,objective AS goal,context AS summary,CAST(rev AS TEXT) AS revision FROM worklines WHERE archived=0 AND space IN (SELECT value FROM json_each(?)) AND length(context)>10000',
    JSON.stringify(spaces),
  );
  const service = new BunnySpaceTidyService({
    nowMs: engine.now,
    warn() {
      stats.refused++;
    },
    spaces: {
      list: () => targets,
      async publish({ id, revision, summary, nowMs }) {
        still();
        const target = targets.find(r => r.id === id);
        const unchanged = () =>
          db.get('SELECT 1 FROM worklines WHERE id=? AND rev=? AND archived=0', id, Number(revision));
        ensure(unchanged(), '事项已被编辑。');
        if (sensitive(summary) || !(await engine.luna.checkBrief(target.summary, summary, signal)))
          throw new WriteReviewBlockedError('简报复核未通过。');
        still();
        ensure(unchanged(), '事项已被编辑。');
        db.run(
          'UPDATE worklines SET context=?,updatedAtMs=?,rev=rev+1 WHERE id=? AND rev=?',
          summary,
          nowMs,
          id,
          Number(revision),
        );
      },
    },
    model: {
      async run({ summary, briefing }) {
        still();
        return { status: 'ok', summary: await engine.luna.tidyBrief(summary, briefing, signal) };
      },
    },
  });
  const result = await service.run();
  still();
  ensure(result.reason !== 'failed', '简报模型暂时不可用，已保留原文。');
  stats.tidied = result.tidied;
  return stats;
}

export function upkeep(engine, { manual = false, space } = {}) {
  const { db } = engine,
    now = db.now(),
    s = db.settings();
  if (
    engine.closed ||
    engine.maintenance ||
    engine.upkeep ||
    !s.memory ||
    !engine.luna.ready ||
    !engine.luna.collectNotes ||
    engine.inflight.size
  ) {
    if (manual) ensure(false, '请先开启记忆、检查模型连接，并等待当前工作结束。');
    return;
  }
  if (!manual) {
    if (!s.daily || s.pause || !s.proactive || now < engine.nextDaily) return;
    engine.nextDaily = now + 60000;
    if (repeated(db.pref('upkeep.last'), now) || quietSince(db) + IDLE_MS > now) return;
  }
  const spaces = manual ? [space] : db.all('SELECT id FROM spaces ORDER BY created').map(t => t.id);
  const controller = new AbortController();
  engine.upkeep = controller;
  engine.inflight.set('upkeep', controller);
  const operation = organize(engine, spaces, controller.signal)
    .then(stats => {
      if (!manual) db.pref('upkeep.last', now);
      engine.dailyFailures = 0;
      db.pref('upkeep.status', { ts: db.now(), ...stats });
      return stats;
    })
    .catch(error => {
      if (!controller.signal.aborted) {
        engine.dailyFailures = (engine.dailyFailures || 0) + 1;
        engine.nextDaily = now + Math.min(3600000, 60000 * 2 ** (engine.dailyFailures - 1));
        db.pref('upkeep.status', { ts: db.now(), error: safeError(error) });
      }
      if (manual) throw error;
    })
    .finally(() => {
      engine.upkeep = null;
      engine.inflight.delete('upkeep');
      engine.signal();
    });
  engine.run(operation);
  engine.signal();
  return operation;
}
