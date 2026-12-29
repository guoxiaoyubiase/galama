import test from 'node:test';
import { backup } from 'node:sqlite';
import { scan, verifiedFile } from '../desktop/host/files.mjs';
import { stageDraft } from '../desktop/host/zcode.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, rm, realpath, mkdir, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { digest } from '../desktop/shared/content.mjs';
import { execute } from '../desktop/host/execute.mjs';
import { evidence, sourcePlan } from '../desktop/host/evidence.mjs';
import { instruction } from '../desktop/host/zcode.mjs';
import { serviceSkills, listSkills, skillName } from '../desktop/shared/skills.mjs';
import { Assistant } from '../desktop/host/assistant.mjs';
import { admit } from '../desktop/host/queue.mjs';
import { changesSinceReply } from '../desktop/host/state.mjs';
import { wakeReady, repeatAssignment, contextualJob, dependencyLinks } from '../desktop/host/coordinator.mjs';
import { lineInput, bindLine } from '../desktop/host/worklines.mjs';
import { validatePlan } from '../desktop/host/luna.mjs';
import { dueTime } from '../desktop/host/actions.mjs';

test('local recurring times roll once across weekends and years, invalid dates and past one-offs never run', () => {
  const now = new Date(2026, 11, 31, 12).getTime();
  const next = new Date(2027, 0, 1, 8).getTime();
  for (const text of ['08:00', '2026-12-31T08:00', '2026-12-31 08:00:00', '2027-01-01T08:00'])
    assert.equal(dueTime(text, now, 'daily'), next);
  assert.equal(dueTime('2027-01-02T08:00', now, 'weekdays'), new Date(2027, 0, 4, 8).getTime());
  assert.equal(dueTime('2026-12-31T08:00', now, 'weekly'), new Date(2027, 0, 7, 8).getTime());
  for (const invalid of ['2026-12-31T08:00', '2027-02-30T10:00', '08:00', '+0', '2026-12-31T15:00Z'])
    assert.throws(() => dueTime(invalid, now));
  assert.throws(() => dueTime('2026-01-01T08:00', now, 'daily'));
  assert.equal(dueTime('+5', now), now + 300000);
});

async function open(t) {
  const parent = await realpath(tmpdir());
  const dir = await mkdtemp(join(parent, 'galama-chain-'));
  const roots = [join(dir, 'one'), join(dir, 'two')];
  for (const folder of roots) await mkdir(folder);
  const settings = { dir: join(dir, 'db'), luna: {}, device: { pickFolder: async () => roots.shift() } };
  const app = new Assistant(settings);
  const db = app.db,
    space = db.pref('current');
  app.kick = () => {};
  t.after(async () => {
    if (!app.closed) await app.close();
    assert.ok(dirname(await realpath(dir)) === parent && basename(dir).startsWith('galama-chain-'));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  return { app, db, space, settings };
}
const native = (id, project) => ({
  kind: 'assignment',
  id,
  space: 'local',
  ts: id,
  payload: { root: project },
});
test('upstream cap of 20, lower configured caps and a single desktop slot never limit a conversation turn', async () => {
  const work = Array.from({ length: 23 }, (_, i) => native(i, 'D:/work/' + i));
  const a = { kind: 'computer', payload: {}, id: 24 },
    b = { ...a, id: 25 },
    turn = { kind: 'turn' };
  assert.deepEqual(await admit([...work, turn], [], false, 20), [...work.slice(0, 20), turn]);
  assert.deepEqual(await admit([a, b, ...work], [], false, 4), [a, ...work.slice(0, 3)]);
  assert.deepEqual(await admit([a, b, turn], [work[0]], true, 20), [turn]);
});
test('worklines remain bound across restart, never fall through to another root on disconnect or stale save', async t => {
  const { app, db, space, settings } = await open(t);
  await app.act({ action: 'connect' });
  await app.act({ action: 'connect', additional: true });
  const id = await app.act({
    action: 'saveLine',
    name: '教育',
    goal: '整理教材',
    context: '简报',
    projects: [1],
  });
  const saved = app.snapshot().lines[0];
  const root = app.db.thread(space).root;
  const p = { pin: id, n: db.say(space, 'user', '继续检查') };
  const step = { kind: 'assignment', title: '整理' };
  assert.equal(bindLine(db, space, p, step, lineInput(db, space, id)).root, root);
  const old = lineInput(db, space, id);
  await app.act({ action: 'disconnect', index: 1 });
  assert.equal(app.snapshot().lines[0].missing, 1);
  await assert.rejects(() => app.act({ action: 'saveLine', ...saved, id, projects: [1] }), /变化/);
  assert.throws(() => bindLine(db, space, p, step, old), /变化/);
  await app.close();
  const again = new Assistant(settings);
  try {
    assert.equal(again.snapshot().pinned, id);
    assert.throws(() => bindLine(again.db, space, p, step, lineInput(again.db, space, id)), /断开/);
    const latest = again.snapshot().lines[0];
    await again.act({
      action: 'saveLine',
      id,
      rev: latest.rev,
      name: latest.name,
      goal: latest.objective,
      context: '已重新选择',
      projects: [1],
    });
    assert.equal(basename(bindLine(again.db, space, p, step, lineInput(again.db, space, id)).root), 'two');
  } finally {
    await again.close();
  }
});
test('dependency failure is held once, an approved successor resumes the chain with the right evidence', async t => {
  const { app, db, space } = await open(t);
  const bad = db.create(
    space,
    'assignment',
    '错误结果',
    'attention',
    { prompt: '仅检查', mode: 'inspect' },
    '审核失败，不可靠的草稿',
  );
  const next = db.create(space, 'assignment', '下一项', 'blocked', {
    depends: [bad.id],
    following: bad.id,
    needsApproval: true,
    approval: '确认下一步',
  });
  const last = db.create(space, 'compose', '最后汇总', 'blocked', { depends: [next.id] });
  wakeReady(app);
  const hold = db.job(next.id);
  assert.equal(hold.state, 'blocked');
  assert.equal(hold.payload.obstacle, bad.id);
  wakeReady(app);
  assert.equal(db.job(next.id).rev, hold.rev);
  await assert.rejects(() => contextualJob(db, hold), /尚未交付/);
  const second = repeatAssignment(app, bad);
  assert.equal(second.state, 'waiting');
  assert.deepEqual(db.job(next.id).payload.depends, [second.id]);
  assert.equal(db.job(next.id).payload.following, second.id);
  await app.act({ action: 'approve', id: second.id, rev: second.rev });
  db.finish(db.job(second.id), 'done', '已核对数值 348');
  wakeReady(app);
  const ready = db.job(next.id);
  assert.equal(ready.state, 'waiting');
  assert.equal(ready.note, '确认下一步');
  const userData = (await contextualJob(db, ready)).payload.context;
  assert.match(userData, /348/);
  assert.doesNotMatch(userData, /不可靠/);
  assert.equal(db.job(last.id).state, 'blocked');
  db.finish(ready, 'done', '已完成');
  wakeReady(app);
  assert.equal(db.job(last.id).state, 'queued');
});
test('interrupted and paused continuations preserve a precise previous-file reference and never run without confirmation', async t => {
  const { app, db, space } = await open(t);
  const draft = db.create(space, 'assignment', '修订版本', 'running', {
    previous: 'earlier',
    previousFile: 'specific',
    approved: true,
  });
  await app.act({ action: 'pause', id: draft.id, rev: draft.rev });
  const old = db.job(draft.id);
  app.inflight.set(draft.id, new AbortController());
  await assert.rejects(app.act({ action: 'continue', id: old.id, rev: old.rev }), /正在保存/);
  app.inflight.delete(draft.id);
  const id = await app.act({ action: 'continue', id: old.id, rev: old.rev });
  assert.equal(db.job(id).state, 'waiting');
  assert.equal(db.job(id).payload.previousFile, 'specific');
  assert.equal(db.job(id).payload.freshSession, false);
  assert.equal(db.job(old.id).state, 'stopped');
  assert.equal(db.job(id).payload.approved, undefined);
  await assert.rejects(() => app.act({ action: 'approve', id, rev: 0 }), /变化/);
});
test('after can only consume already declared deliverables and different conversations cannot exchange work', async t => {
  const { db, space } = await open(t);
  const one = { kind: 'document', title: '摘要', format: 'note', content: '正文' };
  const two = { kind: 'compose', title: '报表', goal: '转成表', format: 'sheet', after: [1, 1] };
  const plan = steps =>
    validatePlan(JSON.stringify({ reply: '处理', intentOnly: true, remember: [], steps }), '转换');
  assert.deepEqual(plan([one, two]).steps[1].after, [1]);
  for (const steps of [
    [two, one],
    [one, { ...two, after: [2] }],
    [{ kind: 'launch', app: 'browser' }, two],
  ])
    assert.throws(() => plan(steps), /依赖/);
  const previous = db.create(db.space('其他对话'), 'assignment', '不要读取', 'done', {}, '不可读取');
  const task = db.create(space, 'assignment', '本对话', 'blocked', { depends: [previous.id] });
  await assert.rejects(() => contextualJob(db, task), /工作范围/);
  assert.equal(dependencyLinks([previous, task], { id: 'turn' }), undefined);
  const parallel = db.create(space, 'assignment', '独立', 'done');
  assert.deepEqual(dependencyLinks([parallel, task], { id: 'turn' }).depends, [parallel.id, task.id]);
});
test('Bunny delivers changed tasks once, keeps overflow for the next turn, notices changed goals and summaries', async t => {
  const { app, db, space } = await open(t);
  const id = await app.act({
    action: 'saveLine',
    name: '发布',
    goal: '核对',
    context: '## 约定\n内部试用',
    projects: [],
  });
  const jobs = Array.from({ length: 12 }, (_, i) =>
    db.create(space, 'assignment', '工作' + i, 'waiting', { line: id }, '选择项目'),
  );
  const read = () => changesSinceReply(db, space, db.activities(space, id), lineInput(db, space, id));
  const first = read();
  assert.equal(first.lines.length, 11);
  assert.match(first.lines.at(-1), /另有 2/);
  assert.deepEqual(read().lines, first.lines);
  first.commit();
  const rest = read();
  assert.equal(rest.lines.length, 2);
  rest.commit();
  assert.deepEqual(read().lines, []);
  db.change(jobs[0], 'running', '已读取');
  await app.act({
    action: 'saveLine',
    id,
    rev: 1,
    name: '发布',
    goal: '升级',
    context: '## 约定\n对外发布',
    projects: [],
  });
  const next = read().lines.join('\n');
  assert.match(next, /恢复进行中/);
  assert.match(next, /约定/);
  assert.match(next, /升级/);
  db.boundary(space);
  assert.equal(db.pref('changes:' + space), null);
});
test('one reaction per assistant reply, revocation and no reaction in model context', async t => {
  const { app, db, space } = await open(t);
  const user = db.say(space, 'user', '好'),
    n = db.say(space, 'assistant', '整理好了');
  const set = (emoji, id = n, chat = space) => app.act({ action: 'react', space: chat, n: id, emoji });
  await set('👍');
  await set('👩‍💻');
  assert.equal(app.snapshot().messages.at(-1).emoji, '👩‍💻');
  assert.doesNotMatch(JSON.stringify(db.context(space)), /👩|👍/);
  await assert.rejects(() => set('文字'), /表情/);
  await assert.rejects(() => set('👍👍'), /表情/);
  await assert.rejects(() => set('🎉', user), /不可回应/);
  await assert.rejects(() => set('👍', n, db.space('别处')), /不可回应/);
  await set('');
  assert.equal(app.snapshot().messages.at(-1).emoji, null);
});

test('serialized Bunny entry, permission and model state survive restart without attaching a ZCode task', async t => {
  const { app, db, space, settings } = await open(t);
  const results = await Promise.all([app.runtime.open(), app.runtime.open()]);
  assert.equal(results.filter(r => r.created).length, 1);
  assert.deepEqual(
    results.map(r => r.bunny.mainSessionId),
    [space, space],
  );
  assert.equal(results[0].bunny.agentName, 'galama');
  await app.act({ action: 'create', title: '工作台' });
  assert.notEqual(db.pref('current'), space);
  await app.act({ action: 'home' });
  assert.equal(db.pref('current'), space);
  await app.act({ action: 'permission', mode: 'default' });
  await assert.rejects(() => app.act({ action: 'permission', mode: 'unrecognized' }), /未知/);
  assert.equal((await app.runtime.policy()).review, true);
  app.runtime.visibility(true, space);
  assert.ok(app.runtime.reading());
  db.usage('assistant', { model: 'gpt-6-luna', tokens: 20 });
  db.usage('assistant', { model: 'gpt-6-luna', tokens: 30 });
  db.usage('worker', { model: 'gpt-6-luna', tokens: 70, calls: 2 });
  await app.close();
  const next = new Assistant(settings);
  try {
    assert.equal((await next.runtime.open()).created, false);
    assert.equal(next.snapshot().permission, 'default');
    const usage = await next.act({ action: 'usage' });
    assert.deepEqual(
      usage.map(r => [r.role, r.calls, r.tokens]),
      [
        ['assistant', 2, 50],
        ['worker', 2, 70],
      ],
    );
    assert.equal((await next.runtime.policy()).workerModel, 'gpt-6-luna');
    assert.equal(next.snapshot().jobs.length, 0);
  } finally {
    await next.close();
  }
});
test('parallel worklines on separate local snapshots, same workline or original tests remain exclusive', async () => {
  const a = native(1, 'D:/Code'),
    b = native(2, 'D:/Code');
  a.payload.line = 'analysis';
  b.payload.line = 'docs';
  assert.deepEqual(await admit([a, b], [], false, 2), [a, b]);
  a.payload.verify = 'node-test';
  assert.deepEqual(await admit([a, b], [], false, 2), [a]);
  delete a.payload.verify;
  b.payload.line = a.payload.line;
  assert.deepEqual(await admit([a, b], [], false, 2), [a]);
});
test('the Window Host returns only metadata before activation and keeps project, plugin and user skill boundaries', async () => {
  const item = {
    name: 'check-words',
    scope: 'workspace',
    body: 'Answer with two words.',
    enabled: true,
    id: 'w',
  };
  const hidden = [
    { ...item, name: 'other', enabled: false },
    { ...item, name: 'details', body: 'token: example' },
    { ...item, name: 'large', body: 'long'.repeat(11000) },
  ];
  const service = serviceSkills(() => ({ list: async () => ({ skills: [item, ...hidden] }) }), 'global');
  const device = { skills: async (_, input) => service(input) };
  assert.equal(skillName('$check-words 任务'), 'check-words');
  assert.equal(skillName('不使用 @check-words'), undefined);
  const found = await listSkills(device, 4, ['C:/demo']);
  assert.equal(found.length, 3);
  assert.equal(found[2].body, undefined);
  assert.equal((await listSkills(device, 4, ['C:/demo'], 'check-words')).body, item.body);
  await assert.rejects(() => listSkills(device, 4, [], 'check-words'), /没有/);
  assert.equal((await listSkills(device, 4, [], 'computer-use')).scope, '内置');
});
test('final review receives actual checked originals, can correct one draft, and blocks changed inputs', async t => {
  const { app, db, space } = await open(t);
  await app.act({ action: 'connect' });
  const root = db.thread(space).root,
    body = '编号 378',
    file = 'README.md';
  const path = join(root, file);
  await writeFile(path, body);
  const n = db.say(space, 'user', '给我一份编号笔记');
  const before = db.create(
    space,
    'assignment',
    '读编号',
    'done',
    { root, n, reads: [{ file, hash: digest(body) }] },
    '已读',
  );
  const start = () =>
    db.create(space, 'compose', '编号', 'running', {
      n,
      depends: [before.id],
      title: '编号',
      format: 'note',
      goal: '编号',
      repairLimit: 1,
      approved: true,
    });
  const first = start();
  const signal = new AbortController().signal;
  let requests = 0;
  app.luna.request = async ({ input }) => {
    const { items, revision } = JSON.parse(input);
    assert.equal(items[0].referenceDocuments[0].source, body);
    requests++;
    return { output: revision ? '378' : '783' };
  };
  app.luna.reviewComposition = async ({ content }) => ({ pass: content === '378', note: '按原文核对' });
  await execute(app, first, signal);
  assert.equal(db.job(first.id).state, 'done');
  assert.deepEqual(
    db.job(first.id).payload.attempts.map(r => r.passed),
    [false, true],
  );
  assert.equal(db.all('SELECT id FROM files WHERE job=?', first.id).length, 1);
  await writeFile(path, '编号 777');
  await assert.rejects(() => execute(app, start(), signal), /前序资料已改变/);
  assert.equal(requests, 2);
});

test('a long handoff keeps all contributors through Windows quoting, and detects edits before acceptance', async t => {
  const { db, space, settings } = await open(t);
  const tasks = [];
  for (let i = 0; i < 5; i++) {
    const task = db.create(
      space,
      'document',
      '工作 ' + i,
      'done',
      {},
      '确认来源 ' + i + '。' + '"'.repeat(4000),
    );
    for (let j = 0; j < 2; j++) {
      const path = join(settings.dir, 'record-' + i + '-' + j + '.txt');
      const content = '来源文字 ' + i + '-' + j + ' ' + '海'.repeat(i || j ? 8000 : 15);
      await writeFile(path, content);
      db.file(task, basename(path), path, Buffer.byteLength(content), digest(content));
    }
    tasks.push(task);
  }
  const sink = db.create(space, 'assignment', '生成交付', 'running', {
    mode: 'produce',
    checks: [],
    prompt: '写一份说明',
    depends: tasks.map(t => t.id),
  });
  const data = await evidence(db, sink);
  for (const [i, item] of data.items.entries()) {
    assert.equal(item.files.length, 2);
    for (const [j, file] of item.files.entries()) assert.ok(file.text.startsWith('来源文字 ' + i + '-' + j));
  }
  const context = await contextualJob(db, sink);
  const prompt = instruction({ ...context.payload, title: sink.title }, null, context.resize);
  for (let i = 0; i < 5; i++) {
    assert.ok(prompt.includes('确认来源 ' + i));
    assert.ok(prompt.includes('来源文字 ' + i + '-1'));
  }
  await context.verifyInputs();
  await writeFile(join(settings.dir, 'record-4-1.txt'), '变更后的版本');
  await assert.rejects(() => context.verifyInputs(), /改变/);
});

test('report evidence uses the actual worker receipt and strips parent directories and unverified drafts', async t => {
  const { app, db, space } = await open(t);
  await app.act({ action: 'connect' });
  const root = db.thread(space).root;
  const workerReceipt = {
    executor: 'ZCode CLI',
    model: 'gpt-6-luna',
    mode: 'inspect',
    modelCalls: 2,
    exitCode: 0,
  };
  const child = db.create(space, 'assignment', '核对 A', 'done', { root, workerReceipt }, '已核对');
  const lost = db.create(space, 'assignment', '核对 B', 'attention', { root, workerReceipt }, '未交付');
  const doc = db.create(space, 'document', '其他', 'done', { workerReceipt }, 'ZCode CLI 已运行');
  const report = db.create(space, 'report', '汇总', 'running', { depends: [child.id, lost.id, doc.id] });
  const { items } = await evidence(db, report);
  assert.equal(items[0].project, basename(root));
  assert.deepEqual(items[0].workerReceipt, workerReceipt);
  assert.equal(items[1].workerReceipt, undefined);
  assert.equal(items[2].workerReceipt, undefined);
  assert.ok(!JSON.stringify(items).includes(JSON.stringify(root)));
});

test('a changed project during synthesis cannot publish a stale document, nor spend a retry', async t => {
  const { app, db, space } = await open(t);
  await app.act({ action: 'connect' });
  const root = db.thread(space).root,
    file = 'README.md',
    path = join(root, file);
  await writeFile(path, '版本 01');
  const n = db.say(space, 'user', '提取版本');
  const part = db.create(
    space,
    'assignment',
    '核对版本',
    'done',
    { root, n, reads: [{ file, hash: digest('版本 01') }] },
    '已核对 01',
  );
  const job = db.create(space, 'compose', '简报', 'running', {
    title: '简报',
    n,
    depends: [part.id],
    goal: '版本',
    format: 'note',
    repairLimit: 2,
  });
  let calls = 0;
  app.luna.request = async () => {
    calls++;
    return { output: '01' };
  };
  app.luna.reviewComposition = async () => {
    await writeFile(path, '版本 02');
    return { pass: true, note: '01 已核对' };
  };
  await assert.rejects(() => execute(app, job, new AbortController().signal), /前序资料已改变/);
  assert.equal(db.get('SELECT count(*) AS n FROM files WHERE job=?', job.id).n, 0);
  assert.equal(calls, 1);
});

test('unverified statements in a parallel summary are withheld and failed drafts are not evidence', async t => {
  const { app, db, space } = await open(t);
  const n = db.say(space, 'user', '合并汇报');
  const ok = db.create(space, 'document', '第一项', 'done', {}, '版本 05');
  const failed = db.create(space, 'assignment', '第二项', 'attention', {}, '未通过核对');
  db.file(failed, '未通过.txt', 'missing.txt', 10, '');
  const job = db.create(space, 'report', '总览', 'running', {
    n,
    depends: [ok.id, failed.id],
    noMemory: true,
  });
  app.luna.request = async () => ({ output: '错误结论，版本 23 已经发布' });
  app.luna.reviewComposition = async ({ format, items }) => {
    assert.equal(format, 'report');
    assert.deepEqual(items[1].files, []);
    return { pass: false, note: '版本号没有依据' };
  };
  await execute(app, job, new AbortController().signal);
  const out = db.job(job.id);
  assert.equal(out.state, 'attention');
  assert.match(out.note, /没有依据/);
  assert.doesNotMatch(out.note, /错误结论|23/);
  const { extra } = db.get('SELECT extra FROM messages WHERE job=?', job.id);
  assert.ok(JSON.parse(extra).noMemory);
});

test('the first draft and the final artifact have separate criteria and never drop a required final file', () => {
  const steps = [
    {
      kind: 'assignment',
      title: '编译模块',
      request: '生成标签',
      mode: 'produce',
      verify: 'node-test',
      checks: [
        { test: 'exists', file: 'label.js', terms: [], phase: 'initial' },
        { test: 'contains', file: 'label.js', terms: ['初稿'], phase: 'initial' },
        { test: 'contains', file: 'label.js', terms: ['最终'] },
      ],
    },
  ];
  const plan = () =>
    validatePlan(JSON.stringify({ reply: '处理', remember: [], steps }), '生成标签').steps[0];
  const { checks, initialChecks } = plan();
  assert.deepEqual(checks, [
    { kind: 'file_exists', file: 'label.js' },
    { kind: 'contains', file: 'label.js', all: ['最终'] },
  ]);
  assert.deepEqual(initialChecks, [{ kind: 'contains', file: 'label.js', all: ['初稿'] }]);
  steps[0].verify = '';
  assert.equal(plan().checks.length, 3);
  steps[0].checks[1].phase = 'skip';
  assert.throws(plan, /检查阶段/);
});

test('project instructions are explicitly requested, only local, version-bound and never automatically imported', async t => {
  const { app, db, space } = await open(t);
  await app.act({ action: 'connect' });
  const root = db.thread(space).root;
  const file = join(root, 'AGENTS.md');
  const revision = app.snapshot().projectRevision;
  const request = () => app.act({ action: 'projectRules', index: 1, projectRevision: revision });
  await assert.rejects(request, /没有/);
  await writeFile(file, '发布时保留组件编号。');
  assert.equal(await request(), '发布时保留组件编号。');
  assert.doesNotMatch(JSON.stringify(app.snapshot()), /组件编号/);
  await writeFile(file, 'token: example');
  await assert.rejects(request, /敏感/);
  await app.act({ action: 'connect', additional: true });
  await assert.rejects(request, /重新选择/);
  await assert.rejects(() => app.act({ action: 'disconnect', index: 1, projectRevision: revision }), /变化/);
  assert.equal(app.snapshot().projects.length, 2);
});

test('the upstream session link moves a finished delivery and its message without changing the source task scope', async t => {
  const { app, db, space } = await open(t);
  for (let n = 0; n < 2; n++) await app.act({ action: 'connect', additional: true });
  const root = db.thread(space).root;
  const line = (name, projects) => app.act({ action: 'saveLine', name, projects, goal: '', context: '' });
  const a = await line('原分类', [1]),
    b = await line('新分类', []),
    c = await line('其他项目', [2]);
  const job = db.create(space, 'assignment', '检查', 'done', { line: a, root });
  const n = db.say(space, 'assistant', '结果', job.id);
  db.run('INSERT INTO line_messages VALUES(?,?)', n, a);
  const id = db.file(job, '已交付.txt', 'item.txt', 0, digest(''));
  const move = (target, rev = job.rev) =>
    app.act({ action: 'moveDelivery', id: target, rev: 1, job: job.id, jobRev: rev });
  await assert.rejects(() => move(c), /关联的项目/);
  await move(b);
  assert.equal(db.job(job.id).payload.root, root);
  assert.equal(db.job(job.id).payload.line, b);
  assert.equal(db.get('SELECT line FROM line_messages WHERE n=?', n).line, b);
  const detail = id => app.act({ action: 'lineDetail', space, id });
  assert.equal((await detail(a)).files.length, 0);
  assert.equal((await detail(b)).files[0].id, id);
  await assert.rejects(() => move(a), /已更新/);
  const started = db.change(db.job(job.id), 'running', '尚未完成');
  await assert.rejects(() => move(a, started.rev), /已完成/);
});

test('a referenced answer offers exactly one reviewable handoff; stale offers cannot act on a newer revision', async t => {
  const { app, db, space } = await open(t);
  app.luna.ready = true;
  app.luna.plan = async ctx => {
    assert.equal(ctx.replyTo.awaitingAnswer, true);
    return {
      reply: '收到',
      steps: [{ kind: 'manage', item: 1, action: 'handoff' }],
      remember: [],
      intentOnly: true,
    };
  };
  const { route } = await import('../desktop/host/turns.mjs');
  const old = db.create(
    space,
    'assignment',
    '发布',
    'attention',
    { mode: 'inspect', prompt: '核对说明', question: '哪个地区？', checks: [], root: null },
    '哪个地区？',
  );
  db.say(space, 'assistant', '哪个地区？', old.id);
  const proposal = async goal => {
    const id = await app.act({ action: 'send', space, goal, reference: { job: old.id } });
    await route(app, db.job(id), new AbortController().signal);
    const offer = db.jobs("kind='manage'").at(-1);
    assert.equal(offer.title, '交接「发布」');
    assert.equal(offer.state, 'waiting');
    assert.ok(offer.payload.content.includes(goal));
    assert.equal(db.job(old.id).state, 'attention');
    return () => app.act({ action: 'approve', id: offer.id, rev: offer.rev });
  };
  const stale = await proposal('华南地区');
  db.change(old, 'attention', '新的地区待确认');
  await stale();
  assert.equal(db.jobs("kind='assignment'").length, 1);
  const approve = await proposal('改为华北');
  await approve();
  const next = db.job(db.job(old.id).payload.successor);
  assert.equal(next.state, 'queued');
  assert.equal(next.payload.approved, true);
  assert.match(next.payload.prompt, /改为华北/);
  assert.equal(db.all("SELECT 1 FROM messages WHERE body='改为华北' AND role='user'").length, 1);
  await assert.rejects(approve, /变化/);
});

test('a changed manual brief applies at launch and narrowing a workline revokes access without disconnecting the room', async t => {
  const { app, db, space } = await open(t);
  await app.act({ action: 'connect' });
  await app.act({ action: 'connect', additional: true });
  const line = await app.act({
    action: 'saveLine',
    name: '文稿',
    goal: '审阅',
    context: '按姓名排序',
    projects: [1, 2],
  });
  const root = db.thread(space).root,
    other = db.pref('additional:' + space)[0];
  const queued = db.create(space, 'assignment', '读第一个文档', 'queued', {
    line,
    root,
    usePreferences: true,
  });
  const schedule = db.create(space, 'routine', '定期检查', 'scheduled', {
    line,
    root: other,
    at: Date.now() + 6000,
    repeat: 'daily',
    approved: true,
  });
  const waiting = db.create(space, 'assignment', '第二个文档', 'waiting', {
    line,
    root: other,
    mode: 'inspect',
  });
  const old = db.create(space, 'assignment', '已中断', 'interrupted', { line, root: other, mode: 'inspect' });
  const done = db.create(space, 'assignment', '已交付', 'done', { line, root: other });
  assert.match((await contextualJob(db, queued)).payload.context, /按姓名/);
  await app.act({
    action: 'saveLine',
    id: line,
    rev: app.snapshot().lines[0].rev,
    name: '文稿',
    goal: '审阅',
    context: '改为按日期排序',
    projects: [1],
  });
  const next = await contextualJob(db, db.job(queued.id));
  assert.match(next.payload.context, /按日期/);
  assert.doesNotMatch(next.payload.context, /按姓名/);
  assert.equal(app.snapshot().projects.length, 2);
  assert.equal(db.job(queued.id).state, 'queued');
  assert.equal(db.job(done.id).state, 'done');
  assert.equal(db.job(schedule.id).state, 'stopped');
  assert.equal(db.job(waiting.id).state, 'stopped');
  await assert.rejects(() => app.act({ action: 'approve', id: waiting.id, rev: waiting.rev }), /变化/);
  await assert.rejects(() => app.act({ action: 'retry', id: old.id, rev: old.rev }), /断开/);
});

test('Bunny model preset selection updates persisted scopes, custom selections are validated independently', async t => {
  const { app, db } = await open(t);
  await app.act({ action: 'modelPreset', id: 'balanced' });
  const policy = await app.runtime.policy();
  assert.equal(policy.assistantEffort, 'auto');
  assert.equal(policy.workerEffort, 'medium');
  assert.equal((await app.runtime.open()).bunny.modelPresetId, 'balanced');
  assert.equal(app.snapshot().modelPresetId, 'balanced');
  await app.act({ action: 'settings', values: { workerEffort: 'low', assistantEffort: 'high' } });
  assert.equal(app.snapshot().modelPresetId, undefined);
  assert.equal(app.luna.effort, 'high');
  await assert.rejects(app.act({ action: 'settings', values: { assistantEffort: 'loud' } }));
  await assert.rejects(app.act({ action: 'modelPreset', id: 'other' }));
  assert.equal(db.settings().workerEffort, 'low');
  await app.act({ action: 'modelPreset', id: 'fast' });
  assert.equal((await app.runtime.policy()).workerEffort, 'low');
  assert.equal(db.settings().assistantEffort, 'low');
});

test('the host only budgets report rereads when the original card requires an explicit decision', async t => {
  const { app, db, space } = await open(t);
  await app.act({ action: 'connect' });
  app.luna.ready = true;
  const { route } = await import('../desktop/host/turns.mjs');
  async function inspect(mode, verify = '') {
    await app.runtime.setMode(mode);
    const goal = '只读核对版本' + mode + verify;
    app.luna.plan = async () => ({
      reply: '准备核对',
      steps: [
        {
          kind: 'assignment',
          mode: 'inspect',
          title: goal,
          prompt: '读取 README.md，核对名称。',
          checks: [],
          verify,
        },
      ],
      remember: [],
      intentOnly: true,
    });
    const turn = await app.act({ action: 'send', space, goal });
    await route(app, db.job(turn), new AbortController().signal);
    return db.jobs("kind='assignment'").find(j => j.title === goal);
  }
  const quiet = await inspect('follow');
  assert.equal(quiet.state, 'queued');
  assert.equal(quiet.payload.repairLimit, 0);
  const approved = await inspect('default');
  assert.equal(approved.state, 'waiting');
  assert.equal(approved.payload.repairLimit, 1);
  assert.equal(approved.payload.needsApproval, true);
  assert.match(approved.payload.approval, /只读报告.*重新读取.*1 次/);
  assert.ok(!approved.payload.approved);
  const testPlan = await inspect('default', 'node-test');
  assert.equal(testPlan.state, 'waiting');
  assert.equal(testPlan.payload.repairLimit, 0);
  assert.doesNotMatch(testPlan.payload.approval, /重新读取/);
});

test('review keeps late reads and never accepts a file mentioned only by the worker', () => {
  const files = new Map(Array.from({ length: 20 }, (_, i) => ['docs/' + i + '.md', { source: '内容' + i }]));
  for (let i = 0; i < 6; i++) files.get('docs/' + i + '.md').source = 'a'.repeat(18000);
  files.set('unread.md', { source: 'not opened' });
  const reads = [...files.keys()].slice(0, -1);
  const changed = new Set(['docs/18.md']);
  const plan = sourcePlan(
    [...reads, 'docs/19.md', 'outside.md'],
    files,
    changed,
    new Set(['docs/5.md']),
    '答案在 docs/19.md，请看 docs/18.md、unread.md、outside.md。',
  );
  assert.equal(plan.length, 12);
  assert.equal(plan[0].file, 'docs/5.md');
  assert.deepEqual(plan[1], { file: 'docs/19.md', source: '内容19', truncated: false });
  assert.equal(plan.filter(s => s.file === 'docs/19.md').length, 1);
  assert.ok(plan.every(s => reads.includes(s.file) && !changed.has(s.file)));
  assert.equal(plan.reduce((sum, s) => sum + s.source.length, 0) <= 45000, true);
  assert.ok(plan.find(s => s.file === 'docs/1.md').truncated);
});

test('the running database alone recovers a validated draft, without exit handlers, across a worker fault', async t => {
  const { app, db, space, settings } = await open(t);
  const dir = join(settings.dir, 'interrupted');
  await mkdir(dir);
  const scratch = join(settings.dir, 'detached');
  await mkdir(scratch);
  const before = await scan(scratch);
  const job = db.create(space, 'assignment', '未验证的草稿', 'running', {
    kind: 'assignment',
    mode: 'produce',
    prompt: '编辑说明',
    approved: true,
    needsApproval: true,
    checks: [],
  });
  let written = false;
  app.worker = {
    async run(_job, _signal, _progress, _prior, _repair, state, drafts) {
      assert.ok(state.permitted());
      await writeFile(join(scratch, 'notes.md'), '阶段一结果');
      await stageDraft({ scratch, before, baselines: new Map() }, join(settings.dir, 'draft'), files =>
        drafts.save(files, true),
      );
      // Take a consistent image of the live WAL while the job is still
      // running. No graceful close, failure hook, model or exit scan can
      // contribute files to this image.
      assert.equal(db.job(job.id).state, 'running');
      await backup(db.db, join(dir, 'galama.db'));
      written = true;
      throw Error('worker failed after a write');
    },
  };
  app.launch(job);
  await app.inflight.get(job.id).settled;
  assert.ok(written);
  assert.equal(db.job(job.id).state, 'failed');
  assert.match(db.job(job.id).note, /保留 1 份/);
  assert.equal(db.activities(space).find(j => j.id === job.id).draftCount, 1);
  const recovered = new Assistant({ ...settings, dir });
  recovered.kick = () => {};
  try {
    await recovered.tick();
    const row = recovered.db.job(job.id);
    assert.equal(row.state, 'interrupted');
    assert.equal(recovered.inflight.size, 0);
    assert.equal(recovered.detail(row.id).files.length, 0);
    assert.equal(recovered.detail(row.id).draftCount, 1);
    assert.equal((await verifiedFile(row.payload.checkpoint.files[0])).toString(), '阶段一结果');
    const next = await recovered.act({ action: 'retry', id: row.id, rev: row.rev });
    assert.equal(recovered.db.job(next).payload.previous, job.id);
    assert.equal(recovered.db.job(next).state, 'waiting');
    assert.ok(!recovered.db.job(next).payload.approved);
  } finally {
    await recovered.close();
  }
});
test('simultaneous takeovers cannot consume a half-written draft or fork the dependency chain', async t => {
  const { app, db, space } = await open(t);
  const job = db.create(space, 'assignment', '在途', 'running', {
    kind: 'assignment',
    mode: 'produce',
    prompt: '编辑说明',
    approved: true,
  });
  const chain = db.create(space, 'compose', '汇总', 'blocked', { depends: [job.id] });
  const worker = new AbortController();
  const released = Promise.withResolvers();
  worker.settled = released.promise.then(() => {
    const paused = db.job(job.id);
    assert.equal(paused.state, 'paused');
    db.change(paused, 'paused', '已暂存', {
      ...paused.payload,
      checkpoint: { files: [{ title: 'notes.md' }] },
    });
    app.inflight.delete(job.id);
  });
  app.inflight.set(job.id, worker);
  const request = { action: 'handoff', id: job.id, rev: job.rev, answer: '增加摘要' };
  const first = app.act(request);
  assert.equal(worker.signal.aborted, true);
  await assert.rejects(app.act(request), /变化/);
  await assert.rejects(app.act({ ...request, rev: db.job(job.id).rev }), /正在保存/);
  assert.equal(db.jobs("kind='assignment'").length, 1);
  released.resolve();
  const next = await first;
  assert.equal(db.job(next).payload.previous, job.id);
  assert.ok(!db.job(next).payload.approved);
  assert.equal(db.job(job.id).payload.successor, next);
  assert.deepEqual(db.job(chain.id).payload.depends, [next]);
  const stopped = db.job(job.id);
  await assert.rejects(app.act({ action: 'retry', id: stopped.id, rev: stopped.rev }), /接续任务/);
  assert.equal(db.jobs("kind='assignment'").length, 2);
});
test('a stopped assignment also keeps exactly one successor', async t => {
  const { app, db, space } = await open(t);
  const j = db.create(space, 'assignment', '已停止', 'stopped', {
    kind: 'assignment',
    mode: 'produce',
    prompt: '补说明',
  });
  const next = await app.act({ action: 'retry', id: j.id, rev: j.rev });
  assert.equal(db.job(j.id).payload.successor, next);
  await assert.rejects(app.act({ action: 'retry', id: j.id, rev: j.rev }));
  assert.equal(db.jobs("kind='assignment'").length, 2);
});
test('a legacy interrupted action without a journal cannot become a replayable task', async t => {
  const { app, db, space, settings } = await open(t);
  const old = db.create(space, 'computer', '原窗口', 'running', {
    kind: 'computer',
    target: 'window',
    approved: true,
  });
  await app.close();
  const next = new Assistant(settings);
  try {
    const j = next.db.job(old.id);
    assert.equal(j.state, 'interrupted');
    assert.equal(next.detail(j.id).operation, 'uncertain');
    await assert.rejects(next.act({ action: 'retry', id: j.id, rev: j.rev }), /先核对/);
    assert.equal(next.inflight.size, 0);
  } finally {
    await next.close();
  }
});

test('the worker cannot keep drafts from private turns, or retain new changes after a memory reset', async t => {
  const { app, db, space } = await open(t);
  const worker = [];
  app.worker = {
    async run(_job, _signal, _progress, _prior, _repair, state, drafts) {
      worker.push(drafts);
      if (state) {
        db.boundary(space);
        assert.equal(drafts.allowed(), false);
        assert.equal(drafts.save([{ relative: 'note.md' }], true), false);
      }
      throw Error('controlled stop');
    },
  };
  const id = db.say(space, 'user', '请勿记忆', null, { noMemory: true });
  for (const n of [id, undefined]) {
    const job = db.create(space, 'assignment', '临时工作', 'running', {
      kind: 'assignment',
      n,
      mode: 'produce',
      prompt: '修改说明',
      approved: true,
    });
    app.launch(job);
    await app.inflight.get(job.id).settled;
    assert.equal(db.job(job.id).payload.checkpoint, undefined);
  }
  assert.equal(worker.length, 2);
  assert.equal(worker[0], undefined);
  assert.ok(worker[1]);
});

test('an active handoff tolerates progress only, checks scope again and keeps the original approval single-use', async t => {
  const { app, db, space } = await open(t);
  const { route } = await import('../desktop/host/turns.mjs');
  app.luna.ready = true;
  const launch = () => {
    const row = db.create(space, 'assignment', '当前工作', 'running', {
      kind: 'assignment',
      prompt: '修订记录',
      mode: 'produce',
      approved: true,
      needsApproval: true,
      workerModel: 'original',
      checks: [],
    });
    db.say(space, 'assistant', '进行中', row.id);
    return row;
  };
  const job = launch();
  app.luna.plan = async ctx => {
    assert.ok(!JSON.stringify(ctx).includes('handoffScope'));
    db.change(job, 'running', 'ZCode 正在读说明');
    return {
      reply: '收到',
      steps: [{ kind: 'manage', item: 1, action: 'handoff' }],
      remember: [],
      intentOnly: true,
    };
  };
  const id = await app.act({
    action: 'send',
    space,
    goal: '请换新任务接手，附上日期',
    reference: { job: job.id },
  });
  await route(app, db.job(id), new AbortController().signal);
  const offer = db.jobs("kind='manage'").at(-1);
  assert.equal(offer.state, 'waiting');
  const running = db.job(job.id);
  db.change(running, 'running', '保存临时草稿', {
    ...running.payload,
    checkpoint: { files: [{ title: 'notes.md' }] },
  });
  const approve = () => app.act({ action: 'approve', id: offer.id, rev: offer.rev });
  await approve();
  const next = db.job(db.job(job.id).payload.successor);
  assert.equal(next.payload.previous, job.id);
  assert.equal(next.payload.approved, true);
  assert.equal(next.state, 'queued');
  await assert.rejects(approve, /变化/);
  for (const change of [
    { workerModel: 'another' },
    { root: 'different' },
    { approved: false },
    { prompt: '变更' },
    { depends: ['else'] },
  ]) {
    const active = launch();
    const scope = app.detail(active.id).handoffScope;
    db.change(active, 'running', '范围已变更', { ...active.payload, ...change });
    await assert.rejects(
      app.act({ action: 'handoff', id: active.id, rev: active.rev, scope, answer: '交接' }),
      /变化/,
    );
    assert.ok(!db.job(active.id).payload.successor);
  }
  const active = launch();
  const scope = app.detail(active.id).handoffScope;
  db.change(active, 'running', '新的纯进度');
  const card = await app.act({ action: 'handoff', id: active.id, rev: active.rev, scope, answer: '交接' });
  assert.equal(db.job(card).state, 'waiting');
});
