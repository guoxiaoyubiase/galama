import assert from 'node:assert/strict';
import test from 'node:test';
import { DatabaseSync } from 'node:sqlite';
import { mkdir, mkdtemp, realpath, rm, writeFile, stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Store } from '../desktop/host/store.mjs';
import { continuity, saveWorker, restoreWorker } from '../desktop/host/continuity.mjs';
import { stagePause, checkRevision } from '../desktop/host/zcode.mjs';
import { scan, verifiedFile } from '../desktop/host/files.mjs';

async function sample(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'galama-history-'));
  const db = new Store(dir);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const space = db.pref('current');
  const user = join(dir, 'a'),
    scratch = join(dir, 'work');
  const folder = join(user, '.zcode', 'cli', 'db');
  await mkdir(folder, { recursive: true });
  const cli = new DatabaseSync(join(folder, 'db.sqlite'));
  const id = 'sess_' + randomUUID();
  cli.exec(
    'CREATE TABLE session(id TEXT, directory TEXT,last_outcome TEXT); CREATE TABLE message(session_id TEXT)',
  );
  cli.prepare('insert into session values(?,?,?)').run(id, scratch, 'completed');
  cli.prepare('insert into message values(?)').run(id);
  cli.close();
  const p = {
    root: join(dir, 'project'),
    mode: 'inspect',
    line: 'matter1',
    workerModel: 'gpt-6-luna',
    n: db.say(space, 'user', '核对版本'),
  };
  const job = db.create(space, 'assignment', '核对版本', 'done', p);
  const state = continuity(db, job);
  const entry = await saveWorker(state, user, scratch, 'a');
  state.commit(entry);
  const candidate = (extra = {}) =>
    continuity(
      db,
      db.create(space, 'assignment', '核对版本', 'running', { ...p, predecessor: job.id, ...extra }),
    );
  return { candidate, db, state, entry, id, space, dir, scratch };
}

test('Only the exact authorized workline, mode, assistant and project may reuse the verified CLI database', async t => {
  const { candidate, db, space, id, dir, scratch } = await sample(t);
  assert.equal(candidate().saved.session, id);
  assert.equal(candidate({ freshSession: true }).saved, undefined);
  assert.equal(candidate({ freshSession: true }).prior, false);
  const profile = join(dir, 'b');
  assert.equal(await restoreWorker(candidate(), profile, scratch, 'changed'), undefined);
  assert.equal((await restoreWorker(candidate(), profile, scratch, 'a')).id, id);
  for (const other of [
    { line: 'other' },
    { root: dir },
    { mode: 'produce' },
    { workerModel: 'different' },
    { verify: 'node-check' },
  ])
    assert.equal(candidate(other).saved, undefined);
  for (const blocked of [
    { root: 'zcode-remote://lab/dir' },
    { inputAttachment: {} },
    { grantId: 'private' },
    { scheduledRun: true },
    { previousFile: 'one' },
    { noMemory: true },
  ])
    assert.equal(candidate(blocked), undefined);
  const privateId = db.say(space, 'user', '不加入记忆');
  assert.equal(candidate({ n: privateId }), undefined);
  db.run("UPDATE worker_history SET digest='outdated'");
  await assert.rejects(restoreWorker(candidate(), join(dir, 'c'), scratch, 'a'), /已变化/);
});
test('A reset drops cached workers and cancels a late checkpoint', async t => {
  const { db, space, state, entry } = await sample(t);
  db.boundary(space);
  state.commit(entry);
  assert.equal(db.get('SELECT count(*) AS n FROM worker_history').n, 0);
  assert.equal(state.permitted(), false);
});
test('a pause retains only changed files, checks their preimages and discards an invalidated draft', async t => {
  const { dir, scratch } = await sample(t);
  await mkdir(scratch);
  await writeFile(join(scratch, 'keep.md'), '只读');
  await writeFile(join(scratch, 'edit.md'), '原文');
  const before = await scan(scratch);
  const work = { scratch, before, root: join(dir, 'project'), baselines: new Map() };
  const dest = join(dir, 'private', 'draft');
  const draft = join(scratch, 'edit.md');
  await writeFile(draft, '新内容');
  await stagePause(work, dest, () => false);
  await assert.rejects(stat(dest), { code: 'ENOENT' });
  let rows;
  await stagePause(work, dest, files => {
    rows = files;
    return true;
  });
  assert.equal(rows.length, 1);
  const row = { ...rows[0], meta: JSON.stringify(rows[0]) };
  assert.equal(row.relative, 'edit.md');
  assert.equal((await verifiedFile(row)).toString(), '新内容');
  checkRevision(row, before.files.get('edit.md').digest);
  assert.throws(() => checkRevision(row, 'later edit'), /已变化/);
  await writeFile(row.path, '本机改动');
  await assert.rejects(verifiedFile(row), /已在其他程序中改变/);
  await writeFile(join(scratch, '.env'), 'ignore');
  await assert.rejects(stagePause(work, join(dir, 'bad'), assert.fail), /不能核对/);
  await rm(join(scratch, '.env'));
  await rm(draft);
  await assert.rejects(stagePause(work, join(dir, 'bad'), assert.fail), /删除/);
});
