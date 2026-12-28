import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, mkdir } from 'node:fs/promises';
import { join } from 'node:path';
import { fixture } from './fixture.js';
import { Manager } from '../plugins/galama/lib/manager.js';
import { activate, deactivate } from '../plugins/galama/extension.js';

const spec = { title: '调整文档', prompt: '写一份中文的快速入门',
  checks: [{ kind: 'heading', file: 'README.md', all: ['安装'] }] };
const delivery = { summary: '说明已补全', complete: true, files: ['README.md'] };
const ref = job => ({ id: job.id, version: job.version });

test('a revision can require literal text on the same file without weakening earlier checks', async t => {
  const { draft, dispatch, action, m, calls, dataPath, finish } = await fixture(t);
  const path = join(dataPath, 'p0', 'README.md');
  await writeFile(path, '## 安装\n');
  const job = await draft({ ...spec, checks: [...spec.checks,
    { kind: 'not_contains', file: 'README.md', any: ['TODO'] }] });
  await dispatch([job]);
  await m.tick();
  finish(0, delivery);
  await m.tick();
  assert.equal(job.status, 'passed');
  const original = JSON.stringify(job);
  const update = (file, all) => action('revise', { ...ref(job), feedback: '保留已有内容，加上核对签名',
    requireText: { file, all } });
  for (const [file, all] of [['other.md', ['签名']], ['README.md', []],
    ['README.md', ['TODO: 签名']], ['README.md', ['一\n二']], ['README.md', Array(9).fill('签名')]]) {
    await assert.rejects(update(file, all));
    assert.equal(JSON.stringify(job), original);
  }
  await update('README.md', ['核对签名']);
  await m.tick();
  assert.equal(calls[1].sessionId, calls[0].operation.sessionId);
  assert.match(calls[1].prompt, /"all":\["核对签名"\]/u);
  await writeFile(path, '## 安装\n核对发布签名');
  finish(1, delivery);
  await m.tick();
  assert.equal(job.status, 'changes');
  assert.deepEqual(job.results.map(r => r.passed), [true, true, false]);
  await writeFile(path, '## 安装\n核对签名');
  await action('recheck', ref(job));
  assert.equal(job.status, 'passed');
  assert.equal(calls.length, 2);
});

test('one persistent Jarvis-style planner, human-reviewed drafts, topic-aware digest', async t => {
  const { action, m, dataPath, calls, finish, topic, dispatch } = await fixture(t);
  await mkdir(join(dataPath, 'workspace'));
  await writeFile(join(dataPath, 'workspace', 'AGENTS.md'), 'user rules');
  await action('topic', { id: topic, title: '文档', memory: '只用简体中文' });
  await action('plan', { goal: '完成入门' });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].mode, 'build');
  assert.equal(calls[0].project, undefined);
  assert.match(calls[0].prompt, /只用简体中文/);
  assert.equal(await readFile(join(dataPath, 'workspace', 'AGENTS.md'), 'utf8'), 'user rules');
  await assert.rejects(action('plan', { goal: '重复' }));
  finish(0, { reply: '分成两项', tasks: [{ ...spec, id: 'brain', projectKey: 'spoof', autoRepair: true }, spec] },
    { tools: 154, later: 'wrong answer' });
  await m.tick();
  assert.equal(m.state.brain.status, 'idle');
  assert.equal(calls.length, 1);
  assert.equal(m.state.tasks.length, 2);
  const job = m.state.tasks[0];
  assert.equal(job.status, 'draft');
  assert.notEqual(job.id, 'brain');
  assert.equal(job.projectKey, undefined);
  assert.equal(job.autoRepair, undefined);
  await action('digest');
  assert.equal(calls[1].create, false);
  assert.equal(calls[0].operation.sessionId, calls[1].sessionId);
  finish(1, { reply: '仍待派发', tasks: [spec] });
  await m.tick();
  assert.equal(m.state.tasks.length, 2);
  assert.equal(m.state.topics[0].messages.at(-1).body, '仍待派发');
  await dispatch([job]);
  await m.tick();
  assert.equal(calls[2].project.projectId, 'p0');
});

test('a stored 0.1.0 draft with repeated existence rules blocks dispatch until corrected', async t => {
  const { m, draft, dispatch, action, calls } = await fixture(t);
  const first = await draft();
  const legacy = await draft();
  legacy.checks = Array(3).fill({ kind: 'file_exists', file: 'README.md' });
  await assert.rejects(dispatch([first, legacy]), /重复/);
  await m.tick();
  assert.equal(first.status, 'draft');
  assert.equal(calls.length, 0);
  await action('draft', { ...spec, ...ref(legacy) });
  await dispatch([first, legacy]);
  await m.tick();
  assert.equal(calls.length, 1);
});

test('distinct projects overlap, the same project serializes and pause survives restart', async t => {
  const { m, ctx, draft, dispatch, calls, finish, action } = await fixture(t);
  const a = await draft(), b = await draft(), c = await draft(), d = await draft();
  await dispatch([a, b, c, d], [0, 0, 1, 2]);
  await m.tick();
  assert.deepEqual(calls.map(item => item.project.projectId), ['p0', 'p1']);
  await action('pause', { paused: true });
  finish(0, delivery);
  const restarted = new Manager(ctx);
  await restarted.init();
  await restarted.refresh();
  await restarted.tick();
  assert.equal(restarted.job(a.id).status, 'review');
  assert.equal(calls.length, 2);
  await restarted.change({ action: 'pause', paused: false });
  await restarted.tick();
  assert.equal(calls.length, 3);
  assert.equal(calls[2].project.projectId, 'p0');
  assert.equal(restarted.job(d.id).status, 'queued');
  await restarted.change({ action: 'stop', ...ref(d) });
  assert.equal(restarted.job(d.id).status, 'stopped');
});

test('real MiniMax checks trigger only one opted-in repair, then manual verification', async t => {
  const { draft, dispatch, m, calls, finish, dataPath, action } = await fixture(t);
  const file = join(dataPath, 'p0', 'README.md');
  await writeFile(file, '# 开始');
  const job = await draft({ ...spec, autoRepair: true });
  await dispatch([job]);
  await m.tick();
  finish(0, delivery);
  await m.tick();
  assert.equal(calls.length, 2);
  assert.equal(calls[1].sessionId, calls[0].operation.sessionId);
  assert.match(calls[1].prompt, /缺少标题/);
  finish(1, delivery);
  await m.tick();
  await m.tick();
  assert.equal(calls.length, 2);
  assert.equal(job.status, 'changes');
  assert.equal(job.results[0].passed, false);
  await writeFile(file, '## 安装步骤\n');
  await action('recheck', ref(job));
  assert.equal(job.status, 'passed');
  assert.equal(job.files[0].verified, true);
  await action('accept', ref(job));
  assert.equal(job.status, 'accepted');
  await action('revise', { ...ref(job), feedback: '再补充卸载' });
  await m.tick();
  assert.equal(calls.length, 3);
  assert.match(calls[2].prompt, /再补充卸载/);
});

test('no automatic repair by default and no silent pass on missing evidence', async t => {
  const { draft, dispatch, m, calls, finish, dataPath } = await fixture(t);
  await writeFile(join(dataPath, 'p0', 'README.md'), '# No heading');
  const a = await draft(spec), b = await draft({ ...spec, autoRepair: true });
  await dispatch([a, b], [0, 1]);
  await m.tick();
  finish(0, delivery);
  finish(1, delivery);
  await m.tick();
  assert.equal(calls.length, 2);
  assert.equal(a.status, 'changes');
  assert.equal(b.status, 'review');
  assert.equal(b.results[0].unchecked, true);
});

test('human interaction opens the original session, interrupt requires a matching execution', async t => {
  const { draft, dispatch, m, calls, ops, action, changes, opened, notifications } = await fixture(t);
  const job = await draft({ title: '私密项目名' });
  await dispatch([job]);
  await m.tick();
  const op = ops.get(calls[0].operation.commandId);
  op.status = 'needs_attention';
  op.attention = { kind: 'approval' };
  await m.tick();
  const v = job.version;
  await m.tick();
  assert.equal(job.version, v);
  assert.equal(job.status, 'attention');
  assert.equal(notifications.length, 1);
  assert.doesNotMatch(JSON.stringify(notifications), /私密项目名/);
  await action('open', ref(job));
  assert.equal(opened[0].sessionId, op.operation.sessionId);
  op.executionId = 'new';
  await assert.rejects(action('stop', ref(job)));
  assert.equal(changes.length, 0);
  await m.tick();
  await action('stop', ref(job));
  assert.equal(job.status, 'stopping');
  assert.equal(changes[0].expectedExecutionId, 'new');
  op.status = 'interrupted';
  await m.tick();
  assert.equal(job.status, 'stopped');
});

test('a crash with durable intent does not duplicate an ambiguous write', async t => {
  const { m, draft, dispatch, ctx, calls } = await fixture(t);
  const a = await draft(), b = await draft();
  await dispatch([a, b]);
  ctx.sessions.createSession = async input => {
    const restart = new Manager(ctx);
    await restart.init();
    assert.equal(restart.job(a.id).requestId, input.requestId);
    assert.equal(restart.job(a.id).status, 'unknown');
    throw new Error('connection interrupted');
  };
  await m.tick();
  assert.equal(a.status, 'unknown');
  const restarted = new Manager(ctx);
  delete ctx.sessions.createSession;
  await restarted.init();
  await restarted.refresh();
  await restarted.tick();
  assert.equal(restarted.job(b.id).status, 'queued');
  assert.equal(calls.length, 0);
  await assert.rejects(restarted.change({ action: 'release', ...ref(a), confirm: false }));
  await restarted.change({ action: 'release', ...ref(a), confirm: true });
  assert.equal(restarted.job(a.id).status, 'stopped');
});

test('batch validates every version and project before any job is queued', async t => {
  const { m, draft, action, dispatch, projects } = await fixture(t);
  const a = await draft(), b = await draft();
  const p = m.projects[0];
  const target = { projectKey: p.key, projectTitle: p.title };
  await assert.rejects(action('dispatch', { items: [{ ...ref(a), ...target }, { ...ref(b), ...target, version: 'old' }] }));
  assert.equal(a.status, 'draft');
  await dispatch([a]);
  await assert.rejects(dispatch([a]));
  projects[0].title = '另一个项目';
  await m.tick();
  assert.equal(a.status, 'failed');
  assert.equal(b.status, 'draft');
});

test('only a user action requests the grant, denied users can keep local drafts', async t => {
  const { ctx, m, action, draft } = await fixture(t);
  const stale = m.projects[0];
  let grants = 0;
  ctx.sessions.listProjects = async () => { throw Object.assign(new Error(), { code: 'not-granted' }); };
  ctx.grants.request = async () => { grants++; return { granted: [] }; };
  await m.refresh();
  await m.tick();
  assert.equal(grants, 0);
  assert.equal(m.access, 'denied');
  await action('grant');
  assert.equal(grants, 1);
  await assert.rejects(action('plan', { goal: 'new goal' }));
  const job = await draft();
  await assert.rejects(action('dispatch', { items: [{ ...ref(job), projectKey: stale.key, projectTitle: stale.title }] }), /授权/);
  assert.equal(job.status, 'draft');
});

test('monitor is opt-in, contains only numeric status and is removed when disabled', async t => {
  const { action, m, draft } = await fixture(t);
  await draft();
  await assert.rejects(readFile(m.ledger.monitor), { code: 'ENOENT' });
  await action('settings', { ...m.state.settings, monitor: true });
    assert.match(await readFile(m.ledger.monitor, 'utf8'), /^GALAMA2\|\d+(\|\d+){7}\|0\|0\|0\|\d{10}\n$/);
  await action('nextPortrait');
  assert.equal(m.snapshot().portrait, 'study');
    assert.match(await readFile(m.ledger.monitor, 'utf8'), /\|1\|0\|0\|\d{10}\n$/);
  await action('settings', { ...m.state.settings, monitor: false });
  await assert.rejects(readFile(m.ledger.monitor), { code: 'ENOENT' });
});

test('bad data is preserved and the plugin fails closed', async t => {
  const { ctx, m, calls } = await fixture(t);
  await writeFile(m.ledger.file, '{invalid');
  await activate(ctx);
  t.after(deactivate);
  const read = await ctx.view.tools.snapshot.run({});
  assert.match(read.error, /停止派发/);
  assert.equal(await readFile(m.ledger.file, 'utf8'), '{invalid');
  assert.equal(calls.length, 0);
});
