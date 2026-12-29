// Backups belong to the Galama host. A renderer may select a registered ID,
// never a database name, a directory, or a table. No ZCode data is replaced.
import { DatabaseSync } from 'node:sqlite';
import { createHash, randomUUID } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { mkdir, open, unlink, writeFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { digest } from '../shared/content.mjs';
import { ensure, relativeFile } from '../shared/spec.mjs';
import { canDisplay } from '../shared/scope.mjs';
import { folder, inside, target, verifiedFile } from './files.mjs';
import { clearRecall } from './recall.mjs';

// Keep metering and the backup catalog outside the rollback boundary.
// Private-chat credentials and transient approvals cannot travel in an archive.
const tables = [
  'prefs',
  'spaces',
  'messages',
  'assets',
  'reactions',
  'unread',
  'memory',
  'memory_source',
  'memory_retired',
  'jobs',
  'worklines',
  'line_messages',
  'brief_history',
  'recaps',
  'events',
  'files',
];
const stamp = db => db.get('SELECT total_changes() AS revision').revision;
const counts = db =>
  db.get(
    'SELECT (SELECT count(*) FROM spaces) AS spaces, (SELECT count(*) FROM messages) AS messages, (SELECT count(*) FROM files) AS files',
  );
const changes = '对话或任务刚有变化，请重新打开备份与恢复。';
const invalid = '备份缺失或校验失败，当前数据保持不变。';

async function fingerprint(path) {
  const hash = createHash('sha256');
  let size = 0;
  for await (const chunk of createReadStream(path)) {
    size += chunk.length;
    hash.update(chunk);
  }
  return { size, hash: hash.digest('hex') };
}

async function archivePath(db, id) {
  ensure(typeof id === 'string' && /^[0-9a-f-]{36}$/.test(id), invalid);
  const row = db.get('SELECT digest,bytes FROM checkpoints WHERE id=?', id);
  ensure(row, invalid);
  const { file, stat } = await target(join(db.dir, 'checkpoints'), id + '.db');
  ensure(stat.size === row.bytes && (await fingerprint(file)).hash === row.digest, invalid);
  return file;
}

async function managedBytes(db, file) {
  if (!inside(db.dir, file.path)) return;
  try {
    const bytes = await verifiedFile(file);
    if (bytes.length === file.size) return bytes;
  } catch (error) {
    // A moved or user-edited file is still listed with its original receipt.
    if (error.code && !['ENOENT', 'ENOTDIR'].includes(error.code)) throw error;
  }
}

async function save(db, reason) {
  const id = randomUUID(),
    dir = join(db.dir, 'checkpoints'),
    revision = stamp(db);
  await mkdir(dir, { recursive: true, mode: 0o700 });
  const file = join(await folder(dir), id + '.db');
  await (await open(file, 'wx', 0o600)).close();
  let count = 0;
  try {
    const disk = new DatabaseSync(file);
    try {
      disk.prepare('ATTACH DATABASE ? AS live').run(join(db.dir, 'galama.db'));
      disk.exec('BEGIN');
      for (const table of tables) {
        const filter = table === 'prefs' ? " WHERE k!='privateChat'" : '';
        disk.exec('CREATE TABLE main.' + table + ' AS SELECT * FROM live.' + table + filter);
      }
      disk.exec(
        'CREATE TABLE blobs (id TEXT PRIMARY KEY, content BLOB); COMMIT; DETACH DATABASE live; BEGIN',
      );
      const store = disk.prepare('INSERT INTO blobs VALUES (?,?)');
      for (const row of disk.prepare('SELECT * FROM files').iterate()) {
        const bytes = await managedBytes(db, row);
        if (!bytes) continue;
        store.run(row.id, bytes);
        count++;
      }
      disk.exec('COMMIT');
    } finally {
      disk.close();
    }
    const { hash, size } = await fingerprint(file);
    ensure(revision === stamp(db), changes);
    const stats = counts(db);
    db.run(
      'INSERT INTO checkpoints VALUES(?,?,?,?,?,?)',
      id,
      db.now(),
      reason,
      size,
      hash,
      JSON.stringify({ ...stats, copied: count }),
    );
    return id;
  } catch (e) {
    await unlink(file).catch(() => {});
    throw e;
  }
}

async function recoverFiles(db, path) {
  const disk = new DatabaseSync(path, { readOnly: true });
  const updated = [];
  try {
    for (const file of disk.prepare('SELECT * FROM files').iterate()) {
      if (await managedBytes(db, file)) continue;
      const bytes = disk.prepare('SELECT content FROM blobs WHERE id=?').get(file.id)?.content;
      if (!bytes) continue;
      ensure(bytes.length === file.size && digest(bytes) === file.digest, invalid);
      const meta = JSON.parse(file.meta);
      meta.relative = relativeFile(meta.relative || basename(file.path));
      ensure(canDisplay(meta.relative), invalid);
      const root = join(db.dir, 'recovered');
      await mkdir(root, { recursive: true });
      meta.root = join(await folder(root), randomUUID());
      await mkdir(meta.root);
      const dest = await target(meta.root, meta.relative, { create: true, missing: true });
      await writeFile(dest.file, bytes, { flag: 'wx' });
      await verifiedFile({ ...file, path: dest.file, meta });
      updated.push([dest.file, JSON.stringify(meta), file.id]);
    }
    return updated;
  } finally {
    disk.close();
  }
}

function replace(db, path, updated) {
  const previousEpoch = db.epoch(''),
    previousRevision = db.get('SELECT coalesce(max(rev),0) AS v FROM jobs').v;
  if (path) db.run('ATTACH DATABASE ? AS saved', path);
  try {
    db.tx(() => {
      for (const table of tables) {
        db.db.exec('DELETE FROM main.' + table);
        if (
          path &&
          (table !== 'assets' ||
            db.get("SELECT 1 FROM saved.sqlite_master WHERE type='table' AND name='assets'"))
        )
          db.db.exec('INSERT INTO main.' + table + ' SELECT * FROM saved.' + table);
      }
      db.run('DELETE FROM private_requests');
      db.run('DELETE FROM worker_history');
      if (!path) {
        const home = db.space('小狐娘');
        db.pref('current', home);
        db.pref('bunny.root', home);
        db.pref('bunny.initializedAtMs', db.now());
      }
      db.thread(db.pref('current'));
      db.thread(db.pref('bunny.root') || db.pref('current'));
      db.pref('epoch', Math.max(previousEpoch, db.epoch('')) + 1);
      db.pref('bunny.permissionMode', 'default');
      db.pref('settings', { ...db.settings(), review: true, daily: false, retainAttachments: false });
      db.run('UPDATE jobs SET rev=rev+?', previousRevision + 1);
      db.run('UPDATE worklines SET rev=rev+?', previousRevision + 1);
      for (const args of updated) db.run('UPDATE files SET path=?,meta=? WHERE id=?', ...args);
      for (const job of db.jobs(
        "state IN ('waiting','queued','blocked','running','routing','checking','applying','stopping','scheduled')",
      )) {
        delete job.payload.approved;
        if (job.state === 'scheduled' && job.kind !== 'session')
          db.change(job, 'paused', '从备份恢复，确认后才能继续跟进。');
        else db.finish(job, 'interrupted', '从备份恢复，没有再次发出操作。请先核对原任务。');
      }
    });
  } finally {
    if (path) db.db.exec('DETACH DATABASE saved');
  }
}

export async function checkpoints(engine, a) {
  const db = engine.db;
  ensure(Number.isInteger(a.windowId) && a.windowId > 0, '请在本机小狐娘里管理备份。');
  if (a.op === 'list')
    return {
      ...counts(db),
      revision: stamp(db),
      backups: db
        .all('SELECT id,ts,reason,bytes,stats FROM checkpoints ORDER BY ts DESC,rowid DESC')
        .map(({ stats, ...item }) => ({ ...item, ...JSON.parse(stats) })),
    };
  ensure(['save', 'delete', 'reset', 'restore'].includes(a.op), '不支持这项备份操作。');
  if (a.op !== 'save') ensure(a.confirm === true && a.revision === stamp(db), changes);
  if (a.op === 'delete') {
    const path = await archivePath(db, a.id);
    await unlink(path);
    db.run('DELETE FROM checkpoints WHERE id=?', a.id);
    return;
  }
  ensure(
    !engine.inflight.size &&
      !engine.pending.size &&
      !engine.ticking &&
      !engine.applying &&
      !engine.compacting.size &&
      !engine.control,
    '还有工作在处理，请等这一步结束再备份。',
  );
  const path = a.op === 'restore' ? await archivePath(db, a.id) : null;
  if (a.op !== 'save') ensure(a.revision === stamp(db), changes);
  const backup = await save(db, a.op);
  if (a.op === 'save') return { backup };
  const revision = stamp(db);
  const updated = path ? await recoverFiles(db, path) : [];
  if (path) await archivePath(db, a.id);
  ensure(revision === stamp(db) && !engine.closed, changes);
  replace(db, path, updated);
  clearRecall(db);
  engine.references.clear();
  engine.uploads.clear();
  engine.luna.model = db.settings().assistantModel;
  engine.luna.effort = db.settings().assistantEffort;
  engine.runtime.visibility(engine.runtime.reading(), db.pref('current'));
  engine.nextWatch = 0;
  engine.warning = '';
  engine.signal();
  return { backup, recovered: updated.length };
}
