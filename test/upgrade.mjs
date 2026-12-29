// Pass a trusted source checkout of tag v0.3.0. Never opens a live profile.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { mkdtemp, readdir, readFile, writeFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Assistant } from '../desktop/host/assistant.mjs';
import { verifiedFile } from '../desktop/host/files.mjs';

assert(process.argv[2], 'Pass the v0.3.0 source directory');
const oldRoot = resolve(process.argv[2]);
assert.equal(JSON.parse(await readFile(join(oldRoot, 'package.json'), 'utf8')).version, '0.3.0');
const { Store, digest } = await import(pathToFileURL(join(oldRoot, 'desktop/store.mjs')));
const dir = await realpath(await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'upgrade-')));
const old = new Store(dir);
const space = old.pref('current');
const other = old.space('资料室');
const origin = old.say(space, 'user', '小册子统一用 A5');
old.memorize(space, '小册子统一用 A5', origin);
old.pref('settings', { theme: 'dark', pose: 'focus', mini: true, review: true });
const due = Date.now() + 60000;
const reminder = old.create(space, 'reminder', '检查发布说明', 'scheduled', { at: due, repeat: 'once' });
const approval = old.create(space, 'assignment', '待批准工作', 'waiting', {
  prompt: '未确认的工作',
  mode: 'inspect',
  checks: [],
});
const interrupted = old.create(space, 'assignment', '尚未完成', 'running', {
  prompt: '中断的工作',
  mode: 'inspect',
  checks: [],
});
old.say(space, 'assistant', '正在处理', interrupted.id);
const task = old.create(other, 'document', '历史笔记', 'done', { format: 'note' });
const path = join(dir, 'note.txt'),
  content = Buffer.from('历史文档 17');
await writeFile(path, content);
const file = old.file(task, 'note.txt', path, content.length, digest(content));
old.say(other, 'assistant', '归档记录', task.id);
old.close();

for (let i = 0; i < 2; i++) {
  const app = new Assistant({ dir, luna: {} });
  try {
    await app.runtime.open();
    const snapshot = app.snapshot(space);
    assert.equal(snapshot.space.id, space);
    assert.equal(snapshot.home, space);
    assert.equal(snapshot.spaces.length, 2);
    assert.equal(snapshot.settings.mini, true);
    assert.equal(snapshot.settings.petMotion, true);
    assert.equal(snapshot.settings.petRoam, false);
    assert.equal(snapshot.settings.pose, 'focus');
    assert.equal(snapshot.settings.review, true);
    assert.equal(snapshot.memories[0].fact, '小册子统一用 A5');
    assert.equal(app.db.job(approval.id).state, 'waiting');
    assert.equal(app.db.job(reminder.id).payload.at, due);
    assert.equal(app.db.job(interrupted.id).state, 'interrupted');
    assert.equal(app.db.jobs("state='queued'").length, 0);
    assert.equal(snapshot.messages.filter(m => m.job === interrupted.id).length, 1);
    assert.deepEqual(await verifiedFile(app.db.get('SELECT * FROM files WHERE id=?', file)), content);
    assert.equal(app.snapshot(other).messages[0].body, '归档记录');
    assert.equal(app.db.get('PRAGMA integrity_check').integrity_check, 'ok');
    assert.equal(app.db.get('PRAGMA user_version').user_version, 4);
  } finally {
    await app.close();
  }
}
const backups = await readdir(join(dir, 'backups'));
assert.equal(backups.length, 1);
const snapshot = new DatabaseSync(join(dir, 'backups', backups[0]), { readOnly: true });
assert.equal(snapshot.prepare('PRAGMA integrity_check').get().integrity_check, 'ok');
assert.equal(snapshot.prepare('PRAGMA user_version').get().user_version, 2);
assert.equal(snapshot.prepare('SELECT state FROM jobs WHERE id=?').get(interrupted.id).state, 'running');
snapshot.close();
console.log(
  'PASS v0.3.0 upgrade, single prior database backup, restart, two conversations, memory, reminder, review, interruption and verified file',
);
