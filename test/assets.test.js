import test from 'node:test';
import assert from 'node:assert/strict';
import { realpath, mkdtemp, rm, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { retain, openAsset, listAssets, dropAsset } from '../desktop/host/assets.mjs';
import { conversation } from '../desktop/host/conversation.mjs';
import { submit, recoverTurn } from '../desktop/host/turns.mjs';
import { Store } from '../desktop/host/store.mjs';

async function fixture(t) {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'galama-upload-'));
  const db = new Store(dir);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const space = db.pref('current');
  function save(s, text, flags = {}, line) {
    const id = randomUUID();
    const n = db.say(s, 'user', '查看附件', null, { filename: '说明.txt', ...flags });
    if (line) db.run('INSERT INTO line_messages VALUES(?,?)', n, line);
    retain(db, s, n, id, { name: '说明.txt', content: text });
    return { id, n };
  }
  const read = (goal = '上次上传的附件', line) =>
    conversation(
      db,
      db.thread(space),
      db.last(space) + 1,
      { recall: [], memoryLine: line },
      { scope: { selected: [] }, signal: new AbortController().signal, epoch: db.epoch(space), goal },
    );
  return { space, db, save, read };
}
test('retention is opt-in, ID only, verified on every read, reset and revocation prevent model access', async t => {
  const { space, db, save, read } = await fixture(t);
  save(space, 'not saved');
  assert.deepEqual(listAssets(db, space), []);
  db.pref('settings', { retainAttachments: true });
  const other = db.space('secondary');
  const { id, n } = save(space, 'a'.repeat(7199) + '😀末尾');
  const detached = save(other, 'other');
  assert.throws(() => openAsset(db, space, detached.id));
  assert.throws(() => dropAsset(db, other, id));
  assert.ok(!read('明天去哪里').assets);
  const h = read(),
    path = h.assets[0].asset_id;
  assert.equal(h.assets.length, 1);
  const page = await h.call('read', { path, offset: 0 });
  assert.equal(page.next_offset, 7199);
  assert.equal((await h.call('read', { path, offset: page.next_offset })).text, '😀末尾');
  assert.equal(h.sources([n])[0].message, n);
  for (const bad of ['C:/album.txt', '../' + path, 'asset_' + detached.id])
    assert.ok((await h.call('read', { path: bad })).error);
  db.boundary(space);
  await assert.rejects(h.call('read', { path }), /范围/);
  assert.equal(read().assets, undefined);
  assert.equal(openAsset(db, space, id).content.length, 7203);
  db.run('UPDATE assets SET data=? WHERE id=?', Buffer.from('changed'), id);
  assert.throws(() => openAsset(db, space, id));
  dropAsset(db, space, id);
  assert.deepEqual(listAssets(db, space), []);
});
test('when a matter is selected only retained assets bound to that matter can be sent', async t => {
  const { space, db, save, read } = await fixture(t);
  db.pref('settings', { retainAttachments: true });
  save(space, 'unassigned');
  save(space, 'other', {}, 'elsewhere');
  save(space, 'private', { private: true }, 'scope');
  const kept = save(space, 'matching', {}, 'scope');
  const h = read('查说明.txt', 'scope');
  assert.deepEqual(
    h.assets.map(i => i.message_id),
    [String(kept.n)],
  );
  const path = h.assets[0].asset_id;
  assert.equal((await h.call('read', { path })).text, 'matching');
  db.pref('settings', { retainAttachments: false });
  assert.ok((await h.call('read', { path })).error);
  assert.equal(read().assets, undefined);
});

test('multiple original files with the same name in one turn resolve to distinct verified contents', async t => {
  const { space, db, save, read } = await fixture(t);
  db.pref('settings', { retainAttachments: true });
  const { id, n } = save(space, '甲');
  const second = randomUUID();
  retain(db, space, n, second, { name: '说明.txt', content: '乙' });
  const history = read('说明.txt 附件');
  assert.equal(history.assets.length, 2);
  for (const [i, file] of history.assets.entries()) {
    assert.equal(file.asset_id, 'asset_' + [id, second][i]);
    assert.equal(file.position, i + 1);
    const value = await history.call('read', { path: file.asset_id });
    assert.equal(value.text, i ? '乙' : '甲');
    assert.equal(value.asset_id, file.asset_id);
    assert.equal(value.message_id, String(n));
  }
  dropAsset(db, space, second);
  await assert.rejects(history.call('read', { path: 'asset_' + second }), /范围发生变化/);
  assert.ok((await read().call('read', { path: 'asset_' + second })).error);
  assert.deepEqual(
    listAssets(db, space).map(f => f.id),
    [id],
  );
  assert.equal(openAsset(db, space, id).content, '甲');
});
test('v3 to v4 backup is taken once and existing attachments are preserved', async t => {
  const dir = await mkdtemp(join(await realpath(tmpdir()), 'galama-v3-test-'));
  let db = new Store(dir);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const space = db.pref('current');
  db.pref('settings', { retainAttachments: true });
  const n = db.say(space, 'user', '原有消息', null, { filename: '说明.txt' });
  const id = randomUUID();
  retain(db, space, n, id, { name: '说明.txt', content: '甲' });
  db.db.exec(
    'DROP INDEX asset_scope; ALTER TABLE assets RENAME TO preview;CREATE TABLE assets(id TEXT PRIMARY KEY, space TEXT NOT NULL,n INTEGER NOT NULL UNIQUE,title TEXT NOT NULL,ts INTEGER,image INTEGER,digest TEXT NOT NULL,data BLOB NOT NULL); INSERT INTO assets SELECT * FROM preview;DROP TABLE preview; PRAGMA user_version=3',
  );
  db.close();
  db = new Store(dir);
  assert.equal(db.get('pragma user_version').user_version, 4);
  assert.equal(openAsset(db, space, id).content, '甲');
  retain(db, space, n, randomUUID(), { name: '说明.txt', content: '乙' });
  db.close();
  db = new Store(dir);
  assert.equal(listAssets(db, space).length, 2);
  const copies = (await readdir(join(dir, 'backups'))).filter(n => n.startsWith('before-0.6.0-'));
  assert.equal(copies.length, 1);
});

test('an interrupted attachment draft requires its exact conversation, all selected files and a fresh gesture', async t => {
  const { db, space } = await fixture(t);
  db.pref('settings', { retainAttachments: true });
  const files = [
    { id: randomUUID(), name: 'same.csv', content: '飞鸟,37' },
    { id: randomUUID(), name: 'same.csv', content: '高原,58' },
  ];
  const engine = { db, references: new Map(), uploads: new Map(), device: { take: () => ({ files }) } };
  const id = submit(engine, db.thread(space), { goal: '核对合计', attachment: randomUUID() });
  db.finish(db.job(id), 'interrupted', '模拟中断');
  const attempt = () => recoverTurn(engine, db.thread(space), { id, rev: db.job(id).rev });
  engine.uploads.clear();
  assert.deepEqual(
    attempt().files.map(f => f.content),
    files.map(f => f.content),
  );
  assert.equal(db.jobs("state='queued'").length, 0);
  assert.equal(db.all("SELECT * FROM messages WHERE role='user'").length, 1);
  db.pref('pin:' + space, 'other');
  assert.throws(attempt);
  db.pref('pin:' + space, '');
  db.pref('settings', { retainAttachments: false });
  assert.throws(attempt);
  db.pref('settings', { retainAttachments: true });
  engine.references.set(space, { job: 'test' });
  assert.throws(attempt);
  engine.references.clear();
  const old = files[0].id;
  db.run('UPDATE assets SET data=? WHERE id=?', Buffer.from('tampered'), old);
  assert.throws(attempt);
  dropAsset(db, space, old);
  assert.throws(attempt);
});
