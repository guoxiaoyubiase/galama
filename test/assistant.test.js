import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, appendFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { setImmediate as advance } from 'node:timers/promises';
import { timing, firstOccurrence, nextOccurrence, periodText } from '../desktop/host/schedule.mjs';
import { trackActivity } from '../desktop/host/activity.mjs';
import { Assistant } from '../desktop/host/assistant.mjs';
import { digest } from '../desktop/shared/content.mjs';
import { Store } from '../desktop/host/store.mjs';
import { admit, sameProject } from '../desktop/host/queue.mjs';
import { checkRevision, evidenceBudget } from '../desktop/host/zcode.mjs';
import { materialize } from '../desktop/host/actions.mjs';
import { inbound, privateReplies, deliveryStatus } from '../desktop/host/remote.mjs';
import { ownerMessage, returnSummaries } from '../desktop/window/direct.mjs';
import { follow } from '../desktop/host/follow.mjs';
import { applyFile } from '../desktop/host/files.mjs';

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

test('a proposed action from a recalled quote never runs on the authority of history', async t => {
  let launches = 0;
  const luna = {
    ready: true,
    async plan(_context, _goal, _signal, _now, history) {
      const page = await history.call('conversation_search', { query: '打开计算器' });
      assert.equal(page.total, 1);
      return { ...answer('需要你先确认。'), steps: [{ kind: 'launch', app: 'calculator' }] };
    },
  };
  const { app, db, space } = await fixture(t, {
    luna,
    device: {
      launch() {
        launches++;
      },
    },
  });
  db.say(space, 'user', '我只是在举例，打开计算器。');
  await app.act({ action: 'send', goal: '我上次的例子是什么？' });
  await settle(app);
  assert.equal(launches, 0);
  const [proposal] = db.jobs("kind='launch'");
  assert.equal(proposal.state, 'waiting');
  assert.match(proposal.note, /历史对话/);
});
test('the chat lane remains free for one turn, at most three background jobs, FIFO among eligible jobs', async () => {
  const a = work('D:\\Book'),
    b = work('D:\\Other'),
    c = work('E:\\Other'),
    d = work('D:\\Archive');
  assert.deepEqual(await admit([a, b, c, d, turn, turn], [], false), [a, b, c, turn]);
  assert.deepEqual(await admit([c, turn, d], [a, b], false), [c, turn]);
  assert.deepEqual(await admit([a, b, turn, turn], [], true), [turn]);
  assert.deepEqual(await admit([a, b, turn], [turn], true), []);
});
test('case aliases and nested roots serialize, siblings and independent scratch spaces stay independent', async () => {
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
  assert.deepEqual(await admit([root, sub, sibling], [], false), [root, sibling]);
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
test('read receipts require a foreground chat, correct space and exact displayed job revision', async t => {
  const dir = await workspace(t, () => app.close());
  const app = new Assistant({ dir, luna: {}, now: () => 10000 });
  const { db } = app;
  const space = db.pref('current');
  const last = db.say(space, 'assistant', '别的结果');
  const id = db.create(space, 'assignment', '核对', 'waiting', {}).id;
  const n = db.say(space, 'assistant', '待批准', id);
  const view = () =>
    app
      .snapshot(space)
      .messages.filter(m => m.unreadRev != null)
      .map(m => [m.n, m.ts, m.unreadRev]);
  const [second, first] = view();
  const ack = (...seen) => app.act({ action: 'seen', space, seen });
  assert.equal(first[0], n);
  assert.equal(second[0], last);
  assert.equal(await ack(first), false);
  app.runtime.visibility(true, space);
  assert.equal(await ack(second), true);
  assert.equal(app.snapshot().spaces.find(s => s.id === space).firstUnread, n);
  assert.equal(await ack(second), false);
  const running = db.change(db.job(id), 'running', '执行中');
  db.finish(running, 'done', '已交付');
  assert.equal(view()[0][0], n);
  assert.equal(view()[0][1], first[1]);
  assert.notEqual(view()[0][2], first[2]);
  assert.equal(await ack(first), false);
  assert.equal(app.snapshot().unread, 1);
  assert.equal(await ack(...view()), true);
  assert.equal(app.snapshot().unread, 0);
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
  const seen = app
    .snapshot(id)
    .messages.filter(m => m.unreadRev != null)
    .map(m => [m.n, m.ts, m.unreadRev]);
  app.db.markRead(other, seen);
  assert.equal(app.db.inbox().length, 1);
  app.db.markRead(id, seen);
  assert.equal(app.db.inbox().length, 0);
});
test('a slow file poll does not hold the chat lane, delay reminders or read a cancelled watch', async t => {
  let now = Date.now();
  const gate = Promise.withResolvers();
  const reads = [];
  const root = 'zcode-remote://test';
  const { app, db, space } = await fixture(t, {
    now: () => now,
    luna: { plan: async () => answer('正常回复') },
    device: {
      async remoteSnapshot(_root, signal, file) {
        reads.push({ signal, file });
        await gate.promise;
        return { files: [[file, '新的内容']] };
      },
    },
  });
  app.setProject(db.thread(space), root);
  const watch = file =>
    db.create(space, 'watch', file, 'scheduled', { root, file, stamp: { signature: '-' } });
  const first = watch('one.txt'),
    second = watch('two.txt');
  const alarm = at => db.create(space, 'reminder', '提醒', 'scheduled', { at, repeat: 'once' });
  const due = alarm(now),
    later = alarm(now + 10000);
  try {
    app.kick();
    await advance();
    assert.equal(db.job(due.id).state, 'done');
    assert.equal(db.job(later.id).state, 'scheduled');
    assert.equal(reads.length, 1);
    now += 20000;
    const id = await app.act({ action: 'send', goal: '你好' });
    await advance();
    assert.equal(db.job(id).state, 'done');
    assert.equal(db.job(later.id).state, 'done');
    assert.equal(db.history(space).filter(m => m.extra.alarm).length, 2);
    for (const j of [second, first]) await app.act({ action: 'stop', id: j.id, rev: j.rev });
    assert.ok(reads[0].signal.aborted);
  } finally {
    gate.resolve();
  }
  await settle(app);
  assert.deepEqual(
    reads.map(r => r.file),
    ['one.txt'],
  );
  assert.equal(db.job(first.id).state, 'stopped');
  assert.equal(db.job(second.id).state, 'stopped');
  assert.equal(db.jobs("kind='digest'").length, 0);
  assert.equal(app.warning, undefined);
});

test('a failed poll leaves the next approved watch free to produce exactly one digest', async t => {
  const root = 'zcode-remote://test';
  const { app, db, space } = await fixture(t, {
    device: {
      async remoteSnapshot(_root, signal, file) {
        if (file === 'first.txt') throw Error('unavailable');
        return { files: [[file, '新计划']] };
      },
    },
    luna: { explainChange: async () => ({ answer: '已经更新', quote: '新计划' }) },
  });
  app.setProject(db.thread(space), root);
  for (const file of ['first.txt', 'second.txt'])
    db.create(space, 'watch', file, 'scheduled', {
      root,
      file,
      stamp: { signature: '-' },
      approved: true,
      explain: true,
    });
  app.kick();
  await settle(app);
  const [first, second] = db.jobs("kind='watch'");
  assert.equal(first.state, 'attention');
  assert.equal(second.state, 'done');
  const digests = db.jobs("kind='digest'");
  assert.equal(digests.length, 1);
  assert.equal(digests[0].payload.origin, second.id);
  assert.equal(digests[0].state, 'done');
  assert.equal(app.warning, undefined);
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
test('reset and memory edits in another conversation preserve a pending reply and citation', async t => {
  const gate = Promise.withResolvers();
  const { app, db, space } = await fixture(t, { luna: { plan: () => gate.promise } });
  const other = db.space('另一个对话');
  const message = db.say(space, 'user', '本地引用');
  const id = await app.act({ action: 'send', goal: '你好' });
  try {
    await advance();
    assert.equal(db.job(id).state, 'routing');
    await app.act({ action: 'reference', message });
    await app.act({ action: 'switch', id: other });
    await app.act({ action: 'reset' });
    db.memorize(other, '另一个对话的约定');
    db.updateMemory(db.memories(other)[0].id);
    assert.equal(app.snapshot(space).reference.message, message);
  } finally {
    gate.resolve(answer('已回复本对话'));
  }
  await settle(app);
  assert.equal(db.job(id).state, 'done');
  assert.equal(db.history(space).at(-1).body, '已回复本对话');
  assert.equal(db.pref('current'), other);
  assert.doesNotMatch(JSON.stringify(db.history(other)), /已回复本对话/);
});

test('reset invalidates late actions from the same conversation', async t => {
  const gate = Promise.withResolvers();
  const { app, db, space } = await fixture(t, { luna: { plan: () => gate.promise } });
  const id = await app.act({ action: 'send', goal: '一分钟后提醒我' });
  try {
    await advance();
    await app.act({ action: 'reset', space });
  } finally {
    gate.resolve({
      ...answer('待提醒'),
      steps: [{ kind: 'reminder', title: '休息', when: '+1', repeat: 'once' }],
    });
  }
  await settle(app);
  assert.equal(db.job(id).state, 'failed');
  assert.equal(db.jobs("kind='reminder'").length, 0);
});

test('no unquoted or forbidden memories, no old summary or late recall after forgetting', async t => {
  const pending = Promise.withResolvers();
  const { app, db, space } = await fixture(t, { luna: { plan: () => pending.promise } });
  const source = db.say(space, 'user', '以后叫我小桥');
  assert.equal(
    db.remember(space, source, [{ fact: '猜测', scope: 'personal', quote: '从未说过' }], db.epoch(space)),
    0,
  );
  assert.equal(
    db.remember(space, source, [{ fact: '小桥', scope: 'personal', quote: '叫我小桥' }], db.epoch(space)),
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
test('answering after restart transfers the original text attachment only to the confirmed successor', async t => {
  let app;
  const dir = await workspace(t, () => app.close());
  const input = { name: 'sales.txt', content: '2026 年销量 23 件' };
  const seen = [];
  const open = () =>
    new Assistant({
      dir,
      device: { take: () => ({ ...input }) },
      luna: {
        plan: async () => ({
          ...answer('分析销量'),
          steps: [{ kind: 'assignment', title: '销量', mode: 'inspect', prompt: '分析附件', checks: [] }],
        }),
        judge: async () => ({ pass: true, note: '核对一致' }),
      },
      worker: {
        async run({ payload }) {
          seen.push(payload.inputAttachment);
          const eligible = !!payload.predecessor;
          return {
            eligible,
            summary: eligible ? '23 件' : '需要补充时间范围',
            question: eligible ? undefined : '只算今年吗？',
            files: [],
            sources: [{ file: '附件-sales.txt', source: input.content }],
            evidenceFiles: [],
            results: [],
            delta: {},
          };
        },
      },
    });
  app = open();
  await app.act({ action: 'send', goal: '分析附件销量', attachment: 'selected' });
  await settle(app);
  const [job] = app.db.jobs("kind='assignment'");
  assert.equal(job.state, 'attention');
  assert.equal(job.payload.question, '只算今年吗？');
  await app.close();
  app = open();
  const next = await app.act({ action: 'handoff', id: job.id, rev: job.rev, answer: '仅统计今年' });
  await settle(app);
  assert.deepEqual(seen, [input]);
  assert.equal(app.db.job(job.id).payload.inputAttachment, undefined);
  const successor = app.db.job(next);
  assert.equal(successor.state, 'waiting');
  assert.doesNotMatch(JSON.stringify(app.snapshot()), /2026 年销量/);
  await app.act({ action: 'approve', id: next, rev: successor.rev });
  await settle(app);
  assert.deepEqual(seen, [input, input]);
  assert.equal(app.db.job(next).state, 'done');
  assert.equal(app.db.job(next).payload.inputAttachment, undefined);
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

const providerMsg = (text, id = 'sample') => ({
  actor: {
    chatType: 'private',
    provider: 'weixin',
    providerMessageId: id,
    botId: 'bot',
    providerUserId: 'owner',
  },
  botId: 'bot',
  senderType: 'user',
  text,
});
const dm = (goal, id) => ownerMessage(providerMsg('小狐娘 ' + goal, id), 'owner', false);
test('only prefixed direct text from the verified owner can cross a private grant', () => {
  const request = providerMsg('小狐娘 配对');
  assert.equal(ownerMessage(request, 'another', false), undefined);
  assert.equal(ownerMessage(request, 'owner', true), undefined);
  for (const edit of [
    { text: '看看小狐娘' },
    { text: '小狐娘今天' },
    { senderType: 'app' },
    { actor: { ...request.actor, chatType: 'group' } },
    { botId: 'another' },
  ])
    assert.equal(ownerMessage({ ...request, ...edit }, 'owner', false), undefined);
  assert.ok(ownerMessage({ ...request, attachments: [{}] }, 'owner', false).error);
  assert.ok(dm('密码=1234').error);
  for (const provider of ['weixin', 'feishu', 'lark', 'telegram']) {
    const p = ownerMessage(
      {
        ...request,
        actor: {
          ...request.actor,
          provider,
          providerContextToken: 'sensitive-marker',
          displayName: 'person',
        },
      },
      'owner',
    );
    assert.equal(p.goal, '配对');
    assert.doesNotMatch(JSON.stringify(p), /person|sensitive-marker|owner|sample/);
  }
});
test('an expiring private grant cannot authorize actions, change conversations or submit twice across restarts', async t => {
  let now = Date.now(),
    attempts = 0,
    calls = 0,
    app;
  const dir = await workspace(t, () => app.close());
  const options = {
    dir,
    now: () => now,
    luna: {
      ready: true,
      async plan() {
        calls++;
        return { ...answer('准备就绪'), steps: [{ kind: 'launch', app: 'browser', title: '打开浏览器' }] };
      },
    },
    device: {
      launch() {
        attempts++;
      },
    },
  };
  app = new Assistant(options);
  const { db } = app,
    space = db.pref('current');
  const pair = (mode, id, confirm = false) => app.act({ action: 'pairing', mode, id, confirm, space });
  assert.equal(app.snapshot().remote.phase, 'off');
  assert.match(await inbound(app, dm('配对')), /未配对/);
  await pair('open');
  now += 11 * 60000;
  assert.match(await inbound(app, dm('配对')), /未配对/);
  await pair('open');
  const stale = app.snapshot().remote.id;
  assert.match(await inbound(app, dm('配对')), /电脑确认/);
  const { id } = app.snapshot().remote;
  assert.notEqual(id, stale);
  await assert.rejects(() => pair('grant', stale, true));
  await assert.rejects(() => pair('grant', id));
  await pair('grant', id, true);
  await app.act({ action: 'create', title: '其他对话' });
  const request = dm('帮我打开浏览器', 'second');
  assert.match(await inbound(app, { ...request, peer: digest('other') }), /未配对/);
  const [first, dupe] = await Promise.all([inbound(app, request), inbound(app, request)]);
  assert.match(first, /电脑上确认/);
  assert.equal(dupe, '');
  assert.equal(attempts, 0);
  assert.equal(db.pref('current') === space, false);
  assert.equal(db.jobs("kind='launch'")[0].space, space);
  assert.equal(db.jobs("kind='launch'")[0].state, 'waiting');
  assert.match(await inbound(app, dm('确认', 'third')), /无法授权/);
  assert.equal(app.snapshot().remote.current, false);
  await app.close();
  app = new Assistant(options);
  assert.equal(await inbound(app, request), '');
  assert.match(await inbound(app, dm('进度', 'fourth')), /等你确认/);
  assert.equal(attempts, 0);
  assert.equal(calls, 1);
  await pair('close', id);
  assert.equal(app.db.jobs("kind='launch'")[0].state, 'stopped');
  assert.match(await inbound(app, dm('进度', 'fifth')), /未配对/);
});

test('a long thread pages in both directions, scopes search, archived files and quote targets to its conversation', async t => {
  const { app, db, space } = await fixture(t);
  const other = db.space('另外的项目');
  const ids = [],
    files = [];
  db.tx(() => {
    for (let i = 0; i < 1100; i++) {
      const job = i % 4 === 0 ? db.create(space, 'document', '笔记' + i, 'done', {}) : null;
      ids.push(
        db.say(space, 'assistant', '归档资料 ' + i + (i === 96 ? ' 冬青签收单' : ''), job?.id, {
          folded: i === 96,
        }),
      );
      if (job) files.push(db.file(job, '笔记' + i + '.txt', 'note' + i, 0, digest('')));
      db.say(other, 'user', '不可混在一起' + i);
    }
  });
  const latest = app.snapshot(space);
  assert.deepEqual(
    latest.messages.map(m => m.n),
    ids.slice(-90),
  );
  assert.equal(latest.paging.older, true);
  assert.equal(latest.paging.newer, false);
  assert.ok(!latest.files.find(f => f.id === files[24]));
  const [hit] = await app.act({ action: 'find', query: '冬青签收单' });
  assert.equal(hit.n, ids[96]);
  const page = (n, where) => app.snapshot(space, 90, false, { space, n, where });
  const found = page(hit.n, 'match');
  assert.equal(found.paging.match, ids[96]);
  assert.ok(found.messages.find(m => m.n === hit.n)?.extra.folded);
  assert.ok(found.files.find(f => f.id === files[24]));
  assert.ok(found.messages.every(m => m.space === space));
  assert.equal(found.paging.newer, true);
  assert.equal(found.paging.older, true);
  const before = page(found.messages[0].n, 'older');
  assert.equal(before.paging.older, false);
  assert.equal(before.messages[0].n, ids[0]);
  assert.equal(before.messages.at(-1).n, found.messages[0].n);
  const after = page(found.messages.at(-1).n, 'later');
  assert.equal(after.messages[0].n, found.messages.at(-1).n);
  assert.equal(after.messages.length, 90);
  assert.deepEqual(page(db.last(other), 'match').messages, latest.messages);
  assert.equal(app.snapshot(space, 90, false, undefined, 300).files.length, files.length);
  db.pref('pin:' + space, 'a-previous-line');
  await app.act({ action: 'reset', space });
  assert.equal(app.snapshot().pinned, '');
  assert.equal(db.thread(space).since, ids.at(-1));
  assert.equal(db.thread(other).since, 0);
});

test('a single contextual nudge prioritizes a real question and survives restart without model calls', async t => {
  let now = Date.now(),
    app;
  const notices = [];
  const dir = await workspace(t, () => app.close());
  const options = { dir, now: () => now, luna: {}, notify: (_space, id) => notices.push(id) };
  app = new Assistant(options);
  const { db } = app,
    space = db.pref('current');
  const first = db.create(space, 'assignment', '报告', 'waiting', { needsApproval: true });
  const issue = db.create(space, 'assignment', '交付', 'attention', { question: '报告要发往哪个地区？' });
  const current = db.create(space, 'assignment', '已结束', 'done', {});
  now += 31 * 60000;
  app.settings({ pause: true });
  await follow(app);
  assert.equal(db.history(space).length, 0);
  app.settings({ pause: false });
  await follow(app);
  await follow(app);
  const history = db.history(space);
  assert.deepEqual(notices, [issue.id]);
  assert.equal(history.length, 1);
  assert.ok(history[0].extra.nudge && history[0].extra.private);
  assert.match(history[0].body, /哪个地区/);
  assert.match(history[0].body, /还有 1 项/);
  assert.equal(history[0].extra.related, issue.id);
  assert.equal(db.job(current.id).payload.nudged, undefined);
  assert.equal(db.job(first.id).rev, first.rev);
  await app.close();
  now += 24 * 3600000;
  app = new Assistant(options);
  await follow(app);
  assert.deepEqual(notices, [issue.id]);
  assert.equal(app.db.history(space).length, 1);
});
test('revoking a paired chat cancels its uncommitted model turn without dropping local approvals', async t => {
  let answerStarted, release;
  const called = new Promise(r => (answerStarted = r));
  const gate = new Promise(r => (release = r));
  const { app, db, space } = await fixture(t, {
    luna: {
      ready: true,
      async plan() {
        answerStarted();
        await gate;
        return { ...answer('将要执行'), steps: [{ kind: 'launch', app: 'browser', title: '开网页' }] };
      },
    },
  });
  await app.act({ action: 'pairing', mode: 'open', space });
  await inbound(app, dm('配对', 'pending-pair'));
  const { id } = app.snapshot().remote;
  await app.act({ action: 'pairing', mode: 'grant', id, confirm: true, space });
  const local = db.create(space, 'launch', '本机的工作', 'waiting', { needsApproval: true });
  const remote = inbound(app, dm('帮我打开浏览器', 'pending-task'));
  try {
    await called;
    await app.act({ action: 'pairing', mode: 'close', id, space });
  } finally {
    release();
  }
  assert.match(await remote, /已断开/);
  await settle(app);
  assert.equal(db.jobs("kind='launch'").length, 1);
  assert.equal(db.job(local.id).state, 'waiting');
  assert.equal(db.jobs("kind='turn'")[0].state, 'stopped');
});

test('activity history is ordered and paged per state, independent of open approvals, alerts and older links', async t => {
  const { app, db, space } = await fixture(t);
  const other = db.space('后台');
  const pending = db.create(other, 'assignment', '等确认', 'waiting');
  const target = db.create(space, 'document', '之前的交付', 'done', { line: 'one' });
  db.tx(() => {
    for (const state of ['done', 'archived', 'stopped', 'failed']) {
      for (let i = 0; i < 165; i++)
        db.create(space, 'document', '任务' + i, state, { line: i < 24 ? 'one' : 'two' });
    }
  });
  db.say(space, 'system', '回到交付', null, { related: target.id });
  const first = app.snapshot(space);
  for (const state of ['archived', 'failed', 'stopped'])
    assert.equal(first.jobs.filter(j => j.state === state).length, 13);
  assert.ok(first.jobs.some(j => j.id === target.id));
  assert.ok(first.jobs.some(j => j.id === pending.id));
  const expanded = await app.act({ action: 'snapshot', space, pastCount: 151 });
  assert.equal(expanded.jobs.filter(j => j.state === 'failed').length, 152);
  db.pref('pin:' + space, 'one');
  const scoped = app.snapshot(space);
  assert.ok(scoped.jobs.filter(j => j.state === 'done').every(j => j.line === 'one'));
  assert.equal(scoped.jobs.filter(j => j.state === 'failed').length, 13);
  assert.ok(scoped.jobs.some(j => j.id === pending.id));
  db.say(space, 'assistant', '已完成', target.id);
  const mini = app.snapshot(space, 90, true);
  assert.deepEqual(new Set(mini.jobs.map(j => j.id)), new Set([pending.id, target.id]));
});

test('owner summaries require a new opt-in, the same event and active route, and a fresh check before callback', async t => {
  let now = Date.now();
  const { app, db, space } = await fixture(t, {
    now: () => now,
    luna: {
      ready: true,
      plan: async () => ({
        ...answer('计划好了'),
        steps: [{ kind: 'document', format: 'note', title: '反馈记录', content: '春季盘点' }],
      }),
    },
  });
  const api = privateReplies(() => app);
  const pair = (mode, id, enabled, confirm = true) =>
    app.act({ action: 'pairing', space, mode, id, confirm, enabled });
  await pair('open');
  await api.direct(dm('配对', 'link'));
  const { id } = app.snapshot().remote;
  await pair('grant', id);
  const before = await api.direct(dm('整理春季盘点', 'before'));
  assert.match(before.text, /电脑上确认/);
  assert.equal(before.ticket, undefined);
  await assert.rejects(() => pair('returns', id, true, false));
  await pair('returns', id, true);
  const event = dm('帮我整理盘点', 'enabled');
  const { ticket } = await api.direct(event);
  assert.ok(ticket && api.canReply(ticket));
  assert.equal(api.canReply({ ...ticket, until: ticket.until + 1 }), false);
  assert.equal(api.canReply({ ...ticket, peer: digest('other') }), false);
  assert.equal(api.canReply({ ...ticket, event: dm('整理春季盘点', 'before').event }), false);
  assert.equal((await api.direct(event)).ticket, undefined);
  const job = db.jobs("kind='document'").at(-1);
  assert.equal(job.state, 'waiting');
  assert.equal(deliveryStatus(app, ticket), undefined);
  const running = db.change(job, 'running', '正在整理');
  now += 179999;
  assert.equal(deliveryStatus(app, ticket), undefined);
  now++;
  const nudge = deliveryStatus(app, ticket);
  assert.match(nudge.text, /处理中/);
  assert.equal(deliveryStatus(app, nudge.ticket), undefined);
  db.finish(running, 'done', '整理了春季盘点，合计三份。');
  const sent = [];
  const host = { call: (name, input) => api[name](input) };
  await returnSummaries(host, nudge.ticket, async (text, allowed) => {
    assert.ok(await allowed());
    sent.push(text);
    return true;
  });
  assert.equal(sent.length, 1);
  assert.match(sent[0], /合计三份/);
  await returnSummaries(host, nudge.ticket, async (_text, allowed) => {
    await pair('returns', id, false);
    assert.equal(await allowed(), false);
    return false;
  });
  await pair('returns', id, true);
  assert.equal(api.canReply(ticket), false);
  const result = await api.direct(dm('下一轮盘点', 'again'));
  now += 120 * 60000;
  assert.equal(api.canReply(result.ticket), false);
  assert.equal(await api.nextReply(result.ticket), null);
  await pair('close', id);
});

test('Bunny progress observes live rollout requests and split UTF-8 once, without showing tool bodies', async t => {
  const root = await workspace(t);
  const logs = join(root, '.zcode', 'cli', 'rollout');
  await mkdir(logs, { recursive: true });
  const path = join(logs, 'session.jsonl'),
    scratch = join(root, 'work'),
    seen = [];
  const encode = (name, file_path, modelId = 'test') =>
    JSON.stringify({
      type: 'model_io',
      response: {
        modelId,
        usage: { totalTokens: 21 },
        toolCalls: [{ name, input: { file_path, content: 'private file body' } }],
      },
    });
  const edit = Buffer.from(encode('MultiEdit', '交付.md'));
  const offset = edit.indexOf(Buffer.from('交')) + 1;
  await writeFile(
    path,
    Buffer.concat([
      Buffer.from([encode('Read', '其他.txt', 'another'), encode('Read', '资料/说明.md'), ''].join('\n')),
      edit.subarray(0, offset),
    ]),
  );
  let notify;
  const observed = new Promise(resolve => {
    notify = resolve;
  });
  const c = new AbortController();
  const tracker = trackActivity(
    root,
    scratch,
    'test',
    text => {
      seen.push(text);
      notify();
    },
    c.signal,
  );
  let timeout;
  try {
    await Promise.race([
      observed,
      new Promise((_, reject) => {
        timeout = setTimeout(() => reject(Error('No progress')), 5000);
      }),
    ]);
    assert.deepEqual(seen, ['ZCode · 请求读取 说明.md']);
    await appendFile(path, edit.subarray(offset));
  } finally {
    clearTimeout(timeout);
    await tracker.stop();
  }
  const result = await tracker.finish();
  assert.deepEqual(seen, ['ZCode · 请求读取 说明.md', 'ZCode · 请求编辑 交付.md']);
  assert.equal(result.calls, 2);
  assert.equal(result.tokens, 42);
  assert.deepEqual(result.reads, [join(scratch, '资料', '说明.md')]);
  assert.doesNotMatch(JSON.stringify(result), /private file body|其他.txt/);
});

test('calendar validates dates, zones and expressions, preserves local clock changes and skips missed runs', () => {
  const rule = timing({ repeat: 'cron', timezone: 'America/New_York', expression: '30 9 * * 1,4' });
  const at = firstOccurrence(rule, Date.parse('2026-03-05T12:00:00Z'));
  assert.equal(new Date(at).toISOString(), '2026-03-05T14:30:00.000Z');
  assert.equal(new Date(nextOccurrence({ ...rule, at }, at)).toISOString(), '2026-03-09T13:30:00.000Z');
  assert.match(periodText(rule), /每周一、四 09:30/);
  assert.throws(() => timing({ ...rule, timezone: 'Planet/Hoth' }));
  assert.throws(() => timing({ ...rule, expression: '* * * * * *' }));
  assert.throws(() => firstOccurrence({ ...rule, expression: '0 0 31 2 *' }, at));
  assert.equal(nextOccurrence({ ...rule, at, maxRuns: 3, runCount: 2 }, at), 0);
  assert.equal(
    new Date(nextOccurrence({ ...rule, at }, Date.parse('2026-04-05T00:00:00Z'))).toISOString(),
    '2026-04-06T13:30:00.000Z',
  );
});
test('moving only the next weekly reminder consumes one slot, then restores the original regular time', async t => {
  let now = new Date(2026, 7, 3, 7).getTime();
  const { app, db, space } = await fixture(t, {
    now: () => now,
    luna: {
      ready: true,
      plan: async () => ({
        ...answer('只改本次'),
        steps: [{ kind: 'manage', action: 'reschedule', item: 1, when: '+90' }],
      }),
    },
  });
  const at = new Date(2026, 7, 5, 9).getTime();
  const original = db.create(space, 'reminder', '周报', 'scheduled', {
    at,
    repeat: 'weekly',
    maxRuns: 4,
    runCount: 1,
  });
  await app.act({ action: 'send', goal: '把这一次的周报提前到90分钟后。', reference: { job: original.id } });
  await settle(app);
  const [change] = db.jobs("kind='manage'");
  assert.equal(change.state, 'waiting');
  assert.match(change.payload.content, /仅调整下一次/);
  assert.equal(db.job(original.id).payload.at, at);
  await app.act({ action: 'approve', id: change.id, rev: change.rev });
  now += 91 * 60000;
  await follow(app);
  const moved = db.job(original.id);
  assert.equal(moved.payload.at, new Date(2026, 7, 12, 9).getTime());
  assert.equal(moved.payload.regularAt, undefined);
  assert.equal(moved.payload.runCount, 2);
});

test('a confirmed recurrence revision never unpauses a job or silently clears its budget', async t => {
  const now = Date.parse('2026-04-14T15:00:00Z');
  const { app, db, space } = await fixture(t, {
    now: () => now,
    luna: {
      ready: true,
      plan: async () => ({
        ...answer('调整时间'),
        steps: [
          {
            kind: 'manage',
            action: 'reschedule',
            item: 1,
            expression: '30 10 * * 5',
            timezone: '',
            remainingRuns: 3,
          },
        ],
      }),
    },
  });
  const item = db.create(space, 'schedule', '查文档', 'paused', {
    at: now + 1000,
    repeat: 'cron',
    timezone: 'Asia/Shanghai',
    expression: '0 8 * * *',
    maxRuns: 4,
    runCount: 2,
    question: '新版变动',
  });
  await app.act({ action: 'send', goal: '调整到每周五，还查三次。', reference: { job: item.id } });
  await settle(app);
  const [change] = db.jobs("kind='manage'");
  assert.match(change.payload.content, /剩余 3 次/);
  assert.match(change.payload.content, /模型额度/);
  await app.act({ action: 'approve', id: change.id, rev: change.rev });
  const actual = db.job(item.id);
  assert.equal(actual.state, 'paused');
  assert.equal(actual.payload.timezone, 'Asia/Shanghai');
  assert.equal(actual.payload.question, '新版变动');
  assert.equal(actual.payload.maxRuns, 5);
  assert.equal(actual.payload.runCount, 2);
  assert.equal(new Date(actual.payload.at).toISOString(), '2026-04-17T02:30:00.000Z');
});

test('built-in selection is local to a conversation, sticky across turns and never an approval', async t => {
  const contexts = [];
  const url = 'https://docs.python.org/3/';
  const { app, db, space } = await fixture(t, {
    luna: {
      ready: true,
      async plan(context, goal) {
        contexts.push([context.skill?.name, context.preferredTool]);
        return {
          ...answer('可以'),
          steps: goal.includes(url) ? [{ kind: 'browse', url, question: '介绍用途' }] : [],
        };
      },
    },
  });
  const send = async (goal, windowId = 1) => {
    await app.act({ action: 'send', goal, windowId });
    await settle(app);
  };
  await send('@browser-use ' + url + ' 介绍用途');
  assert.equal(app.snapshot().tools.active, 'browser-use');
  await send('接下来呢');
  await send('来自后台', null);
  assert.deepEqual(contexts, [
    ['browser-use', undefined],
    [undefined, 'browser-use'],
    [undefined, undefined],
  ]);
  const other = await app.act({ action: 'create', title: '其他对话' });
  assert.equal(app.snapshot().tools.active, undefined);
  await app.act({ action: 'tools', mode: 'inherit', mobile: true, byDefault: true });
  assert.equal(app.snapshot().tools.active, 'computer-use');
  await send('请读 ' + url + ' 介绍用途');
  const visits = db.jobs("kind='browse'");
  assert.equal(visits.length, 2);
  assert.equal(visits.find(j => j.space === other).payload.mobile, true);
  assert.ok(!visits.find(j => j.space === space).payload.mobile);
  assert.ok(visits.every(j => j.state === 'waiting' && !j.payload.approved));
  await app.act({ action: 'switch', id: space });
  assert.equal(app.snapshot().tools.active, 'browser-use');
  assert.equal(app.snapshot().tools.mobile, false);
  await assert.rejects(app.act({ action: 'tools', mode: 'not-a-tool', mobile: true, byDefault: false }));
  await app.act({ action: 'tools', mode: 'none', mobile: false, byDefault: true });
  assert.equal(app.snapshot().tools.active, undefined);
  await app.act({ action: 'reset' });
  assert.equal(app.snapshot().tools.active, 'computer-use');
});

test('PET refresh omits personal context, can clear the shared quote and cancel only the current in-flight reply', async t => {
  const { app, db, space } = await fixture(t);
  db.pref('settings', { ...db.settings(), instructions: '个人偏好不传到迷你界面' });
  const other = db.space('其他');
  db.pref('current', space);
  const n = db.say(space, 'assistant', '可以引用');
  await app.act({ action: 'reference', space, message: n });
  const compact = () => app.snapshot(space, 90, true);
  assert.equal(compact().reference.message, n);
  await app.act({ action: 'reference', space });
  assert.equal(compact().reference, undefined);
  const reply = db.create(space, 'turn', '新消息', 'routing', { n });
  const job = db.create(space, 'computer', '窗口', 'running', {
    approved: true,
    goal: '任务原文',
    approval: '审批参数',
  });
  const external = db.create(other, 'turn', '新消息', 'routing', { n });
  const current = compact();
  assert.doesNotMatch(JSON.stringify(current), /个人偏好不传到迷你界面|任务原文|审批参数/);
  for (const field of ['projects', 'home', 'memories', 'messages', 'spaces', 'lines', 'files'])
    assert.ok(!(field in current));
  for (const value of [external, job, { ...reply, rev: reply.rev + 1 }]) {
    await assert.rejects(app.act({ action: 'stopReply', id: value.id, rev: value.rev }), /回复已结束或切换/);
  }
  await app.act({ action: 'stopReply', id: reply.id, rev: reply.rev });
  assert.equal(db.job(reply.id).state, 'stopped');
  assert.equal(db.job(job.id).state, 'running');
  assert.equal(db.job(external.id).state, 'routing');
});
