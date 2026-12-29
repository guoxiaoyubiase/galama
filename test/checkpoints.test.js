import test from 'node:test';
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Assistant } from '../desktop/host/assistant.mjs';
import { digest } from '../desktop/shared/content.mjs';
import { verifiedFile } from '../desktop/host/files.mjs';

async function fixture(t) {
  const base = await mkdtemp(join(await realpath(tmpdir()), 'galama-checkpoint-'));
  const dir = join(base, 'app');
  let app;
  t.after(async () => {
    await app?.close();
    await rm(base, { recursive: true, force: true });
  });
  async function reopen() {
    await app?.close();
    app = new Assistant({ dir, luna: {}, worker: {}, device: {} });
    await app.runtime.open();
    return app;
  }
  await reopen();
  const act = (op, params) => app.act({ action: 'checkpoints', op, windowId: 1, ...params });
  const change = async (op, id) => act(op, { id, confirm: true, revision: (await act('list')).revision });
  return { db: app.db, app, dir, act, change, reopen, base, space: app.db.pref('current') };
}
test('重置自动备份，重启后恢复主对话、交付文件和个人设置，不重放操作或私聊授权', async t => {
  const { app, db, space, act, change, reopen, dir } = await fixture(t);
  const note = '请核对两条记录';
  db.say(space, 'user', note);
  db.pref('settings', { instructions: '称呼我小松', theme: 'dark' });
  db.pref('privateChat', { id: 'never-save-this' });
  db.run('INSERT INTO private_requests VALUES(?,?,?,?)', 'test', 'never-save-this', 'turn', db.now());
  db.pref('bunny.permissionMode', 'bypassPermissions');
  const waiting = db.create(space, 'computer', '电脑工作', 'waiting', { approved: true });
  const scheduled = db.create(space, 'schedule', '每日提醒', 'scheduled', { at: db.now() + 86400000 });
  const linked = db.create(space, 'session', '原生会话', 'scheduled', { native: true });
  const done = db.create(space, 'compose', '已交付', 'done');
  const file = join(dir, '成果.md'),
    bytes = Buffer.from('第一版文件');
  await writeFile(file, bytes);
  db.file(done, '成果.md', file, bytes.length, digest(bytes), { root: dir, relative: '成果.md' });
  app.references.set(space, { job: done.id });
  const { backup } = await change('reset');
  assert.notEqual(db.pref('current'), space);
  assert.equal(db.pref('current'), await app.runtime.home());
  assert.equal(app.references.size, 0);
  assert.equal((await act('list')).messages, 0);
  assert.equal((await act('list')).backups[0].copied, 1);
  assert.equal(db.settings().instructions, '');
  assert.equal(db.pref('privateChat'), null);
  const disk = new DatabaseSync(join(dir, 'checkpoints', backup + '.db'), { readOnly: true });
  try {
    assert.equal(disk.prepare("select * from prefs where k='privateChat'").get(), undefined);
    assert.equal(
      disk.prepare("select name from sqlite_schema where name='private_requests'").get(),
      undefined,
    );
  } finally {
    disk.close();
  }
  await writeFile(file, '手工修改');
  const current = await reopen();
  current.db.usage('assistant', { model: 'gpt-6-luna', tokens: 500 });
  const visible = current.db.pref('current');
  current.db.say(visible, 'user', '重置后添加');
  const result = await change('restore', backup);
  assert.equal(result.recovered, 1);
  assert.equal(await current.runtime.home(), space);
  assert.equal(current.db.pref('current'), space);
  assert.equal(current.db.get('select * from messages order by n').body, note);
  assert.equal(current.db.settings().instructions, '称呼我小松');
  assert.equal(current.runtime.mode(), 'default');
  assert.equal(current.db.job(waiting.id).state, 'interrupted');
  assert.equal(current.db.job(waiting.id).payload.approved, undefined);
  assert.equal(current.db.job(scheduled.id).state, 'paused');
  assert.equal(current.db.job(linked.id).state, 'interrupted');
  assert.equal(current.db.pref('privateChat'), null);
  assert.equal(current.db.get('SELECT * FROM model_usage').tokens, 500);
  assert.equal(await readFile(file, 'utf8'), '手工修改');
  const f = current.db.get('select * from files');
  assert.notEqual(f.path, file);
  assert.deepEqual(await verifiedFile(f), bytes);
  await current.tick();
  assert.equal(current.inflight.size, 0);
  const list = await act('list');
  assert.equal(list.backups.length, 2);
  await change('restore', result.backup);
  assert.equal(current.db.get('select * from messages order by n').body, '重置后添加');
  await change('delete', backup);
  assert.ok(!(await act('list')).backups.some(r => r.id === backup));
  await assert.rejects(readFile(join(dir, 'checkpoints', backup + '.db')), { code: 'ENOENT' });
});
test('损坏、过期或伪造的备份请求不改变对话，运行和备份不能交叉', async t => {
  const { app, db, space, act, change, dir } = await fixture(t);
  const { revision } = await act('list');
  await assert.rejects(act('reset', { revision }), /重新打开/);
  await assert.rejects(act('save', { windowId: null }), /本机/);
  db.say(space, 'user', '保留本条');
  await assert.rejects(act('reset', { revision, confirm: true }), /变化/);
  await assert.rejects(change('restore', '../galama'), /备份缺失/);
  app.inflight.set('job', new AbortController());
  await assert.rejects(change('reset'), /还有工作/);
  app.inflight.clear();
  const operation = act('save');
  await assert.rejects(act('save'), /正在处理/);
  const { backup } = await operation;
  const path = join(dir, 'checkpoints', backup + '.db');
  const bytes = await readFile(path);
  bytes[bytes.length - 2] ^= 1;
  await writeFile(path, bytes);
  await assert.rejects(change('restore', backup), /校验失败/);
  assert.equal(db.pref('current'), space);
  assert.equal(db.last(space), 1);
  assert.equal((await act('list')).backups.length, 1);
});
test('备份文件内容不越过交付目录，文件不可用仍保留交付记录', async t => {
  const { base, space, db, act, change } = await fixture(t);
  const file = join(base, 'user.md'),
    bytes = Buffer.from('项目文件');
  await writeFile(file, bytes);
  db.file(db.create(space, 'compose', '项目文件', 'done'), '外部文件', file, bytes.length, digest(bytes));
  const { backup } = await act('save');
  const row = (await act('list')).backups[0];
  assert.equal(row.copied, 0);
  assert.equal(row.files, 1);
  await change('reset');
  await change('restore', backup);
  assert.equal(db.get('SELECT * FROM files').path, file);
  assert.deepEqual(await readFile(file), bytes);
});
