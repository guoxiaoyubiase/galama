// Only the CLI's own one-task database survives a round. Never reuse the
// provider profile, output logs, scratch files, environment or permissions.
import { DatabaseSync } from 'node:sqlite';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { dirname, join, relative } from 'node:path';
import { gzip, gunzip } from 'node:zlib';
import { promisify } from 'node:util';
import { digest } from '../shared/content.mjs';
import { remoteProject } from '../shared/scope.mjs';
import { ensure } from '../shared/spec.mjs';
import { target } from './files.mjs';

const pack = promisify(gzip),
  unpack = promisify(gunzip);
const path = 'cli/db/db.sqlite';
const limit = 32 * 1024 * 1024;
const validId = /^sess_[0-9a-f-]{36}$/i;
function enabled(db, job) {
  const p = job.payload,
    s = db.settings();
  return (
    s.memory &&
    s.workerHistory &&
    job.kind === 'assignment' &&
    !p.noMemory &&
    !p.inputAttachment &&
    !p.grantId &&
    !p.provider &&
    !remoteProject(p.root) &&
    !p.scheduledRun &&
    !p.buildTrigger &&
    !p.previousFile &&
    (!p.sourceItems?.length || (p.following && p.depends?.length === 1 && p.depends[0] === p.following)) &&
    (!p.n || p.n > db.thread(job.space).since) &&
    !db.get(
      "SELECT 1 FROM messages WHERE space=? AND (n=? OR job=?) AND (json_extract(extra,'$.noMemory') OR json_extract(extra,'$.private'))",
      job.space,
      p.n || 0,
      job.id,
    )
  );
}
function binding(job) {
  const p = job.payload;
  return digest(
    JSON.stringify([job.space, p.line, p.root, p.mode, p.verify || '', p.workerModel, p.workerEffort]),
  );
}
export function continuity(db, job, repair) {
  if (!enabled(db, job)) return;
  const p = job.payload,
    source = repair
      ? job.id
      : p.freshSession
        ? undefined
        : p.predecessor || p.following || p.previous || p.continueSession;
  const revision = db.epoch(job.space),
    version = db.epoch(job.space, 'memoryVersion');
  const permitted = () =>
    revision === db.epoch(job.space) && version === db.epoch(job.space, 'memoryVersion') && enabled(db, job);
  const saved =
    source &&
    db.get(
      'SELECT * FROM worker_history WHERE job=? AND space=? AND binding=?',
      source,
      job.space,
      binding(job),
    );
  return {
    workspace: saved?.workspace || job.id,
    prior: !!source,
    saved,
    permitted,
    commit(entry) {
      if (!entry || !permitted()) return;
      db.tx(() => {
        db.run(
          'INSERT OR REPLACE INTO worker_history VALUES(?,?,?,?,?,?,?,?,?,?)',
          job.id,
          job.space,
          binding(job),
          entry.workspace,
          entry.session,
          entry.baseline,
          entry.turns,
          digest(entry.blob),
          entry.blob,
          db.now(),
        );
        // Prefer the latest state of each session. Keep predecessors for
        // explicit branches, within a bounded local storage budget.
        db.run(
          'DELETE FROM worker_history WHERE job IN (SELECT job FROM (SELECT job,sum(length(data)) OVER (ORDER BY ts DESC,rowid DESC) AS total FROM worker_history) WHERE total>?)',
          64 * 1024 * 1024,
        );
      });
    },
  };
}

function singleSession(disk, scratch) {
  const rows = disk
    .prepare(
      'SELECT id,directory,last_outcome,(SELECT count(*) FROM message m WHERE m.session_id=s.id) AS turns FROM session s LIMIT 2',
    )
    .all();
  const record = rows[0];
  ensure(
    rows.length === 1 &&
      validId.test(record.id) &&
      !relative(record.directory, scratch) &&
      record.last_outcome === 'completed' &&
      record.turns > 0,
    'ZCode 后台会话未完成，无法接续。',
  );
  return record;
}
function inspect(file, fn) {
  const disk = new DatabaseSync(file, { readOnly: true });
  try {
    return fn(disk);
  } finally {
    disk.close();
  }
}
export async function restoreWorker(state, user, scratch, baseline) {
  const row = state?.saved;
  if (!row || row.baseline !== baseline || !state.permitted()) return;
  ensure(validId.test(row.session) && digest(row.data) === row.digest, '保存的任务记录已变化。请重新派发。');
  const file = join(user, '.zcode', path);
  await mkdir(dirname(file), { recursive: true });
  const bytes = await unpack(row.data, { maxOutputLength: limit });
  await writeFile(file, bytes, { flag: 'wx', mode: 0o600 });
  const record = inspect(file, disk => singleSession(disk, scratch));
  ensure(
    record.id === row.session && record.turns === row.turns && state.permitted(),
    '原任务会话范围已发生变化。',
  );
  return record;
}
export async function saveWorker(state, user, scratch, baseline, previous, key) {
  if (!state?.permitted()) return;
  const db = await target(join(user, '.zcode'), path);
  const dest = join(user, 'saved.sqlite');
  const current = inspect(db.file, disk => {
    const record = singleSession(disk, scratch);
    ensure(
      !previous || (previous.id === record.id && record.turns > previous.turns),
      'ZCode 未接续指定的后台会话。',
    );
    if (db.stat.size <= limit) disk.prepare('VACUUM INTO ?').run(dest);
    return record;
  });
  if (db.stat.size > limit) return;
  const raw = await readFile(dest);
  if (!raw.length || raw.length > limit || (key && raw.includes(key))) return;
  const blob = await pack(raw, { level: 2 });
  return { workspace: state.workspace, session: current.id, turns: current.turns, baseline, blob };
}
