import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setImmediate as advance } from 'node:timers/promises';
import { Assistant } from '../desktop/assistant.mjs';
import { Store, digest } from '../desktop/store.mjs';
import { admit, sameProject } from '../desktop/queue.mjs';
import { checkRevision, evidenceBudget } from '../desktop/zcode.mjs';
import { materialize } from '../desktop/actions.mjs';
import { follow } from '../desktop/follow.mjs';
import { applyFile } from '../desktop/files.mjs';

async function workspace(t, close) {
  const base = await realpath(tmpdir());
  const root = await mkdtemp(join(base, 'galama-unit-'));
  t.after(async () => {
    await close?.();
    const actual = await realpath(root);
    assert.ok(actual === root && dirname(actual) === base && basename(actual).startsWith('galama-unit-'));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  return root;
}
async function fixture(t, options = {}) {
  const dir = await workspace(t, () => app.close());
  const app = new Assistant({ dir, luna: {}, ...options });

  return { dir, app, db: app.db, space: app.db.pref('current') };
}
const answer = reply => ({ reply, steps: [], remember: [], intentOnly: false });
const work = (root, space = 'project') => ({ kind: 'assignment', space, payload: { root } });
const turn = { kind: 'turn' };
async function settle(app) {
  for (let n = 0; n < 40; n++) {
    if (!app.pending.size && !app.inflight.size) return;
    await Promise.all(app.pending);
  }
  assert.fail('Background work did not settle');
}

test('the chat lane remains free for one turn, at most three background jobs, FIFO among eligible jobs', () => {
  const a = work('D:\\Book'),
    b = work('D:\\Other'),
    c = work('E:\\Other'),
    d = work('D:\\Archive');
  assert.deepEqual(admit([a, b, c, d, turn, turn], [], false), [a, b, c, turn]);
  assert.deepEqual(admit([c, turn, d], [a, b], false), [c, turn]);
  assert.deepEqual(admit([a, b, turn, turn], [], true), [turn]);
  assert.deepEqual(admit([a, b, turn], [turn], true), []);
});
test('case aliases and nested roots serialize, siblings and independent scratch spaces stay independent', () => {
  const root = work('D:\\Work\\Book');
  assert.ok(sameProject(root, work('d:/work/BOOK/', 'other')));
  assert.ok(sameProject(root, work('D:\\Work\\Book\\source', 'other')));
  assert.ok(sameProject(root, work('d:\\work', 'other')));
  assert.ok(!sameProject(root, work('d:\\work\\Book2')));
  assert.ok(!sameProject(root, work('e:\\work\\Book')));
  assert.ok(!sameProject(work(null, 'A'), work(null, 'B')));
  assert.ok(sameProject(work(null, 'A'), work(null, 'A')));
  const sub = work('D:\\Work\\Book\\文档'),
    sibling = work('d:\\work\\Book2');
  assert.deepEqual(admit([root, sub, sibling], [], false), [root, sibling]);
});
test('live scheduler reserves a cancelled worker until cleanup while another project and chat make progress', async t => {
  const started = [],
    signals = [],
    pending = [];
  const worker = {
    run(job, signal) {
      started.push(job.title);
      signals.push(signal);
      return new Promise((resolve, reject) => pending.push(() => reject(new Error('finished fixture'))));
    },
  };
  const { app, db, space } = await fixture(t, { worker, luna: { plan: async () => answer('聊天可用') } });
  const b = db.space('B');
  db.run("UPDATE spaces SET root='D:/work/book' WHERE id=?", space);
  db.run("UPDATE spaces SET root='E:/work/book' WHERE id=?", b);
  for (const [name, id] of [
    ['one', space],
    ['two', space],
    ['other', b],
  ])
    db.create(id, 'assignment', name, 'queued', { root: db.thread(id).root });
  const chat = await app.act({ action: 'send', goal: '你好' });
  await advance();
  assert.deepEqual(started, ['one', 'other']);
  assert.equal(db.job(chat).state, 'done');
  const first = db.jobs("title='one'")[0];
  await app.act({ action: 'stop', id: first.id, rev: first.rev });
  assert.ok(signals[0].aborted);
  assert.deepEqual(started, ['one', 'other']);
  pending[0]();
  await advance();
  assert.deepEqual(started, ['one', 'other', 'two']);
  pending[1]();
  pending[2]();
  await settle(app);
  assert.equal(db.job(first.id).state, 'stopped');
});
test('restart marks running work interrupted once, does not re-open an app, and retries require fresh approval', async t => {
  const dir = await workspace(t, () => app.close());
  let db = new Store(dir);
  const space = db.pref('current');
  const before = db.create(space, 'launch', '打开浏览器', 'running', {
    app: 'browser',
    needsApproval: true,
    approved: true,
  });
  db.close();
  db = new Store(dir);
  assert.equal(db.job(before.id).state, 'interrupted');
  db.close();
  let launches = 0;
  const app = new Assistant({
    dir,
    luna: {},
    device: {
      async launch() {
        launches++;
        return { verified: true, body: 'ok' };
      },
    },
  });

  const interrupted = app.db.job(before.id);
  assert.equal(interrupted.rev, before.rev + 1);
  await app.act({ action: 'retry', id: before.id, rev: interrupted.rev });
  await settle(app);
  const retry = app.db.jobs("state='waiting'")[0];
  assert.ok(retry && !retry.payload.approved);
  assert.equal(launches, 0);
  const approve = { action: 'approve', id: retry.id, rev: retry.rev };
  await app.act(approve);
  await settle(app);
  await assert.rejects(app.act(approve), /已有变化/);
  assert.equal(launches, 1);
});
test('missed reminders deliver just once across reopening and unread status is scoped to the conversation', async t => {
  const dir = await workspace(t, () => app.close());
  let now = new Date(2026, 10, 20, 14).getTime();
  const open = () => new Assistant({ dir, luna: {}, now: () => now });
  let app = open();
  const id = app.db.pref('current'),
    other = app.db.space('其他');
  const j = app.db.create(id, 'reminder', '复盘', 'scheduled', { at: now + 10000, repeat: 'once' });
  await app.close();
  now += 3600000;
  app = open();
  await follow(app);
  await follow(app);
  assert.equal(app.db.job(j.id).state, 'done');
  assert.equal(app.snapshot(id, 90, true).unread, 1);
  await app.close();
  app = open();
  await follow(app);
  assert.equal(app.snapshot(id).messages.filter(m => m.extra.alarm).length, 1);
  app.db.markRead(other);
  assert.equal(app.db.inbox().length, 1);
  app.db.markRead(id);
  assert.equal(app.db.inbox().length, 0);
});
test('a confirmed action binds to an exact job revision and cannot cancel a changed reminder', async t => {
  const { app, db, space } = await fixture(t);
  const reminder = db.create(space, 'reminder', '回访', 'scheduled', {
    at: Date.now() + 600000,
    repeat: 'once',
  });
  const old = db.create(space, 'manage', '取消回访', 'waiting', {
    action: 'stop',
    ref: reminder.id,
    refRev: reminder.rev,
  });
  db.change(reminder, 'paused', '已暂停');
  await app.act({ action: 'approve', id: old.id, rev: old.rev });
  assert.equal(db.job(reminder.id).state, 'paused');
  assert.equal(db.job(old.id).state, 'stopped');
});
test('no unquoted or forbidden memories, no old summary or late recall after forgetting', async t => {
  const pending = Promise.withResolvers();
  const { app, db, space } = await fixture(t, { luna: { plan: () => pending.promise } });
  const source = db.say(space, 'user', '以后叫我小桥');
  assert.equal(
    db.remember(space, source, [{ fact: '猜测', scope: 'personal', quote: '从未说过' }], db.pref('epoch')),
    0,
  );
  assert.equal(
    db.remember(space, source, [{ fact: '小桥', scope: 'personal', quote: '叫我小桥' }], db.pref('epoch')),
    1,
  );
  const other = db.space('other');
  assert.equal(db.memories(other).length, 1);
  const late = await app.act({ action: 'send', goal: '我叫什么名字？' });
  await advance();
  db.updateMemory(db.memories(space)[0].id);
  pending.resolve(answer('小桥'));
  await settle(app);
  assert.equal(db.job(late).state, 'failed');
  assert.doesNotMatch(JSON.stringify(db.context(space, 9999)), /小桥/);
  assert.equal(db.memories(other).length, 0);
  assert.throws(() => db.memorize(space, '验证码为测试内容'), /记忆/);
});
test('explicitly cited file excludes newer content, verifies bytes and rejects cross-conversation citations', async t => {
  const seen = [];
  const { app, db, space, dir } = await fixture(t, {
    luna: {
      plan: async c => {
        seen.push(c);
        return answer('ok');
      },
    },
  });
  const job = db.create(space, 'document', '书目', 'done', {});
  const ids = [],
    docs = [];
  for (const content of ['松林', '月亮']) {
    const f = await materialize(dir, { title: '书目', format: 'note', content });
    ids.push(db.file(job, f.title, f.path, f.size, f.digest, f.meta));
    docs.push(f);
    db.say(space, 'user', content);
  }
  const ref = { job: job.id, file: ids[0] };
  await app.act({ action: 'send', goal: '引用的是哪份？', reference: ref });
  await settle(app);
  assert.equal(seen[0].replyTo.files[0].text, '松林');
  assert.doesNotMatch(JSON.stringify(seen[0]), /月亮/);
  await assert.rejects(
    app.act({ action: 'send', space: db.space('else'), goal: '查看', reference: ref }),
    /不能在这里引用/,
  );
  await writeFile(docs[0].path, 'changed');
  const stale = await app.act({ action: 'send', goal: '重读', reference: ref });
  await settle(app);
  assert.equal(db.job(stale).state, 'failed');
  assert.equal(seen.length, 1);
});
test('project replacement stops old watches and prevents accidental reuse of their context', async t => {
  const { app, db, space } = await fixture(t);
  app.setProject(db.thread(space), 'D:/Old');
  const watch = db.create(space, 'watch', '观察', 'scheduled', { root: 'D:/Old' });
  db.say(space, 'user', '旧项目资料');
  app.setProject(db.thread(space), 'D:/New');
  assert.equal(db.job(watch.id).state, 'stopped');
  assert.doesNotMatch(JSON.stringify(db.context(space, 9999)), /旧项目资料/);
});
test('apply requires a matching base, preserves backups, and later local edits block a continued revision', async t => {
  const dir = await workspace(t),
    project = join(dir, 'project'),
    root = join(dir, 'results');
  await mkdir(project);
  await mkdir(root);
  const relative = '正文.md',
    file = join(project, relative),
    path = join(root, relative);
  const meta = { project, root, relative, changed: true, base: digest('first') };
  const row = { id: 'delivered', path, digest: digest('new'), meta: JSON.stringify(meta) };
  await writeFile(path, 'new');
  await writeFile(file, 'manual edit');
  await assert.rejects(applyFile(dir, row, project), /变化/);
  assert.equal(await readFile(file, 'utf8'), 'manual edit');
  await writeFile(file, 'first');
  const applied = await applyFile(dir, row, project);
  assert.equal(await readFile(applied.backup, 'utf8'), 'first');
  assert.equal(await readFile(file, 'utf8'), 'new');
  row.meta = JSON.stringify(applied);
  checkRevision(row, digest('new'));
  assert.throws(() => checkRevision(row, digest('manual edit')), /原项目已变化/);
  assert.throws(() => checkRevision(row, null), /原项目已变化/);
});
test('Bunny review sizing covers all small and standard files and limits only large samples', () => {
  const files = (count, size) => Array.from({ length: count }, (_, i) => [String(i), { size }]);
  assert.equal(evidenceBudget(files(2, 700)).tier, 'light');
  assert.equal(evidenceBudget(files(9, 4300)).limit, Infinity);
  assert.equal(evidenceBudget(files(20, 5000)).tier, 'heavy');
  assert.equal(evidenceBudget(files(1, 200000)).limit, 64000);
});

test('v1 imported-only history is kept privately in an archive, without another import on reopening', async t => {
  const dir = await workspace(t);
  let db = new Store(dir);
  const id = db.pref('current');
  db.pref('migrated', true);
  db.say(id, 'assistant', 'old report', null, { private: true, imported: true });
  db.file({ space: id, id: null }, 'before.txt', 'before.txt', 0, '', { imported: true });
  db.db.exec('PRAGMA user_version=1');
  db.close();
  db = new Store(dir);
  assert.equal(db.thread(id).title, '旧版记录');
  assert.notEqual(db.pref('current'), id);
  assert.equal(db.last(db.pref('current')), 0);
  assert.equal(db.history(id).length, 1);
  assert.equal(db.get('SELECT count(*) n FROM files WHERE space=?', id).n, 1);
  assert.equal(db.context(id, 999).recent.length, 0);
  const current = db.pref('current');
  db.close();
  db = new Store(dir);
  assert.equal(db.pref('current'), current);
  assert.equal(db.get('SELECT count(*) n FROM spaces').n, 2);
  db.close();
});
test('v1 existing chats with new content are left untouched during upgrade', async t => {
  const dir = await workspace(t);
  let db = new Store(dir);
  const id = db.pref('current');
  db.pref('migrated', true);
  db.say(id, 'user', 'more work');
  db.db.exec('PRAGMA user_version=1');
  db.close();
  db = new Store(dir);
  assert.equal(db.pref('current'), id);
  assert.equal(db.history(id)[0].body, 'more work');
  db.close();
});
