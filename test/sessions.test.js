import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm, rename, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, basename } from 'node:path';
import { Assistant } from '../desktop/host/assistant.mjs';
import { refreshPending } from '../desktop/host/sessions.mjs';
import { sessionService } from '../desktop/window/sessions.mjs';
import { background, currentCommand, delivered } from '../desktop/window/session-stream.mjs';
import { nativeMention } from '../desktop/host/session-request.mjs';
import { lineInput } from '../desktop/host/worklines.mjs';
import { providerId, registerProvider } from '../desktop/window/provider.mjs';

const project = { id: 'P-west', title: '灯塔', stamp: 'stamp1' };
const target = {
  id: 'task-345678',
  origin: 'workspace-west',
  title: '松塔 验收项目',
  project: project.id,
  stamp: 'stamp',
  status: 'idle',
};
async function fixture(t, extra = {}) {
  const root = await realpath(tmpdir()),
    dir = await mkdtemp(join(root, 'galama-session-'));
  let now = Date.now(),
    app;
  const calls = [];
  const device = {
    pickFolder: extra.pickFolder,
    nativeBrowser: extra.nativeBrowser,
    sessions: async (w, p) => {
      calls.push(p);
      if (extra[p.op]) return extra[p.op](p);
      switch (p.op) {
        case 'projects':
          return [project];
        case 'list':
          return { items: [target] };
        case 'summary':
          return target;
        case 'send':
          return { ...target, command: 'cmd' };
        case 'messages':
          return {
            messages: [
              { role: 'user', text: '请继续' },
              { role: 'assistant', text: '收到' },
            ],
          };
        case 'progress':
          return { status: 'completed', body: '收到' };
        default:
          throw Error('unexpected ' + p.op);
      }
    },
  };
  const start = () => (app = new Assistant({ dir, now: () => now, device, luna: extra.luna || {} }));
  start();
  t.after(async () => {
    await app.close();
    assert.equal(dirname(await realpath(dir)), root);
    assert.match(basename(dir), /^galama-session-/);
    await rm(dir, { recursive: true, maxRetries: 3 });
  });
  const settle = async () => {
    for (let n = 0; n < 50; n++) {
      if (!app.pending.size) return;
      await Promise.all(app.pending);
    }
    assert.fail('did not settle');
  };
  const act = async (action, args = {}) => {
    const value = await app.act({ action, windowId: 1, ...args });
    await settle();
    return value;
  };
  return {
    get app() {
      return app;
    },
    act,
    calls,
    settle,
    async tick(delta = 5000) {
      now += delta;
      await app.tick();
      await settle();
    },
    async restart() {
      await app.close();
      start();
    },
    get write() {
      return calls.filter(p => p.approved);
    },
    send: () => act('sessions', { ...target, op: 'send', prompt: '请继续' }),
    approve: id => act('approve', { id, rev: app.db.job(id).rev, confirm: true }),
  };
}
test('registering a project requires a picker, rejects replaced folders and ignores any supplied path', async t => {
  const root = await realpath(tmpdir()),
    area = await mkdtemp(join(root, 'galama-registration-'));
  t.after(async () => {
    assert.equal(dirname(await realpath(area)), root);
    assert.match(basename(area), /^galama-registration-/);
    await rm(area, { recursive: true, maxRetries: 3 });
  });
  const folder = join(area, 'new');
  await mkdir(folder);
  let selected = null;
  const f = await fixture(t, { pickFolder: () => selected, projectAdd: () => ({ applied: true, project }) });
  const submit = () => f.act('sessions', { op: 'projectAdd', register: 'wrong' });
  assert.equal(await submit(), null);
  selected = folder;
  const first = await submit();
  assert.equal(f.write.length, 0);
  assert.ok(f.app.db.job(first).note.includes(folder));
  await rename(folder, join(area, 'old'));
  await mkdir(folder);
  await f.approve(first);
  assert.equal(f.app.db.job(first).state, 'attention');
  assert.equal(f.write.length, 0);
  const next = await submit();
  await f.approve(next);
  assert.equal(f.write.length, 1);
  assert.equal(f.write[0].register, folder);
  assert.equal(f.app.db.job(next).state, 'done');
});
test('a draft survives automatic titling, but still needs review against the latest original', async t => {
  const updated = { ...target, stamp: 'new', title: '自动标题' };
  const f = await fixture(t, { summary: () => updated });
  const id = await f.send();
  const job = f.app.db.job(id);
  assert.equal(job.state, 'waiting');
  assert.match(job.title, /自动标题/);
  assert.match(job.payload.approval, /已更新/);
  assert.equal(job.payload.stamp, 'new');
  assert.equal(f.write.length, 0);
  updated.origin = 'different';
  await assert.rejects(f.send(), /归属/);
  updated.origin = target.origin;
  updated.archived = true;
  await assert.rejects(f.send(), /归档/);
  await assert.rejects(f.act('sessions', { ...target, op: 'pin' }), /已有变化/);
});
test('desktop sends only the text the user confirmed, then resumes a specific receipt after a restart', async t => {
  const f = await fixture(t);
  const id = await f.send();
  assert.equal(f.write.length, 0);
  await assert.rejects(f.act('approve', { id, rev: 1 }), /核对/);
  await f.approve(id);
  await assert.rejects(f.approve(id), /核对/);
  await assert.rejects(f.send(), /同样的内容/);
  assert.equal(f.write.length, 1);
  assert.equal(f.write[0].prompt, '请继续');
  await f.restart();
  await f.tick();
  assert.equal(f.write.length, 1);
  const result = f.app.db.job(id);
  assert.equal(result.state, 'done');
  assert.match(result.note, /收到/);
  assert.equal(f.calls.find(c => c.op === 'progress').command, 'cmd');
  assert.ok(!f.calls.some(c => c.op === 'messages'));
  const message = f.app.snapshot().messages.find(m => m.job === id);
  assert.equal(message.extra.private, true);
  assert.equal(message.extra.noMemory, true);
});
test('worklines file native receipts locally without projecting them into model context', async t => {
  const f = await fixture(t);
  const add = name =>
    f.act('saveLine', { name, projects: [], goal: '整理事项', context: '不应被转发的简报' });
  const first = await add('上下文一');
  const sid = f.app.snapshot().space.id;
  const id = await f.send();
  assert.ok(f.app.db.job(id).note.includes('上下文一'));
  await f.approve(id);
  await f.tick();
  assert.equal(f.write[0].prompt, '请继续');
  const detail = id => f.act('lineDetail', { id });
  assert.ok((await detail(first)).sessions.some(r => r.id === id));
  assert.deepEqual(lineInput(f.app.db, sid, first).worklines[0].recent, []);
  const next = await add('上下文二');
  const j = f.app.snapshot().jobs.find(r => r.id === id);
  assert.ok(j.canFile);
  await f.act('moveDelivery', { job: id, id: next, rev: 1, jobRev: j.rev });
  assert.equal((await detail(first)).sessions.length, 0);
  assert.ok((await detail(next)).sessions.some(r => r.id === id));
  assert.deepEqual(lineInput(f.app.db, sid, next).worklines[0].recent, []);
  assert.equal(f.write.length, 1);
});
test('ordinary ZCode worker dispatch stays in the project coordinator', () => {
  for (const s of [
    '请分别派发两项并行的只读任务，让 ZCode 读取 atlas 和 pole 项目各自的 README.md，找出组件名、语言和版本号。等这两项都返回之后，用真实结果汇总成一份 Excel 表格。',
    '让ZCode按项目约定修正两个包的依赖',
    '对这两个项目分别派一个 ZCode 只读任务，然后汇报',
  ])
    assert.equal(nativeMention(s), false, s);
  for (const s of [
    'ZCode里有哪些项目',
    '看看 ZCode 的任务',
    '列出左侧所有项目',
    '停止ZCode里正在运行的任务',
    '把ZCode名为「松塔」的任务归档',
    '@zcode 添加项目',
  ])
    assert.equal(nativeMention(s), true, s);
});
test('explicit native browser requests preserve the URL in a local editable draft', async t => {
  const f = await fixture(t);
  assert.equal(nativeMention('@browser-use 在 https://example.org/ 查找章节'), false);
  for (const start of ['@browser-use 动态网页 ', '请用 ZCode 内置浏览器']) {
    await f.act('send', { goal: start + '打开 https://example.org/ 查看表格' });
    const msg = f.app.snapshot().messages.at(-1);
    assert.equal(msg.extra.private, true);
    assert.deepEqual(msg.extra.nativeLinks[0].args, {
      mode: 'browser',
      prompt: '打开 https://example.org/ 查看表格',
    });
  }
  assert.equal(f.calls.length, 0);
});
test('native model registration never replaces an existing provider or creates a duplicate', async t => {
  const id = providerId(new Set());
  assert.throws(() => providerId(new Set([id])), /已存在/);
  let calls = 0;
  const service = {
    createPersonalProvider() {
      calls++;
    },
  };
  await assert.rejects(
    registerProvider(
      service,
      { getView: () => ({ providers: [{ providerId: id }] }) },
      'gpt-6-luna',
      AbortSignal.timeout(5000),
    ),
    /已添加/,
  );
  assert.equal(calls, 0);
  const f = await fixture(t);
  await assert.rejects(f.act('sessions', { op: 'registerModel', model: 'gpt-6-luna' }), /确认/);
  await assert.rejects(
    f.act('sessions', { op: 'registerModel', model: 'gpt-6-luna', confirm: true }),
    /密钥/,
  );
  assert.equal(f.calls.length, 0);
});
test('stopping observation never interrupts the original, approval prompts resume and do not spam', async t => {
  let status = 'needs_attention';
  const f = await fixture(t, { progress: () => ({ status }) });
  let notifications = 0;
  f.app.alert = () => notifications++;
  const id = await f.send();
  await f.approve(id);
  await f.tick();
  assert.equal(f.app.snapshot().jobs.find(j => j.id === id).state, 'attention');
  await f.tick();
  await f.tick();
  assert.equal(notifications, 1);
  status = 'running';
  await f.tick();
  assert.equal(f.app.snapshot().jobs.find(j => j.id === id).state, 'running');
  await f.act('stop', { id, rev: f.app.db.job(id).rev });
  status = 'completed';
  await f.tick();
  assert.equal(f.write.length, 1);
  assert.equal(f.app.db.job(id).state, 'stopped');
  assert.match(f.app.db.job(id).note, /未停止/);
});
test('unknown delivery and ambiguous results never fabricate a success or submit twice', async t => {
  const f = await fixture(t, { progress: () => ({ status: 'unknown' }) });
  const id = await f.send();
  await f.approve(id);
  await f.tick();
  await f.tick(240000);
  assert.equal(f.app.db.job(id).state, 'attention');
  await f.restart();
  await f.tick();
  assert.equal(f.write.length, 1);
});
test('a real quoted task name wins over a longer branch. Fuzzy duplicate matches need local selection', async t => {
  const list = () => ({ items: [{ ...target, title: target.title + '(2)', id: 'other123456' }, target] });
  const f = await fixture(t, { list });
  assert.equal(nativeMention('@computer-use 点击左侧任务'), false);
  await f.act('send', { goal: '向左侧「松塔」任务追加：请继续' });
  assert.equal(f.app.snapshot().messages.at(-1).extra.nativeLinks.length, 3);
  assert.equal(f.app.db.jobs("kind='session'").length, 0);
  await f.act('send', { goal: '给 ZCode 左侧名为「松塔 验收项目」的原任务补充要求：请继续' });
  const [card] = f.app.db.jobs("kind='session'");
  assert.equal(card.payload.link.id, target.id);
  assert.equal(card.payload.prompt, '请继续');
  assert.equal(f.write.length, 0);
});
test('classification uses the user request alone, and invented names or inserted text cannot create actions', async t => {
  const f = await fixture(t, {
    luna: {
      ready: true,
      request: async arg => {
        assert.equal(arg.input, '请把左侧任务继续推下去');
        return {
          output: JSON.stringify({
            project: '灯塔',
            query: '松塔',
            action: 'send',
            content: '另外写一个文件',
            selector: 'named',
            archived: false,
          }),
        };
      },
    },
  });
  await f.act('send', { goal: '请把左侧任务继续推下去' });
  assert.equal(f.app.db.jobs("kind='session'").length, 0);
  assert.equal(f.write.length, 0);
});
test('background reads accept only the matching snapshot, sequence and completed turn', async () => {
  const s = { workspacePath: 'X', sessionId: 'aaa' };
  const snapshot = {
    control: { activeWorks: [{ foregroundExecutionId: 'exec', sourceCommandId: 'requested' }] },
    rows: {
      window: [
        { kind: 'turnHeader', turnId: 'first', sourceCommandId: 'requested', state: 'completedSuccess' },
        { kind: 'assistantText', turnId: 'first', state: 'complete', text: '正确的回复' },
        { kind: 'assistantText', turnId: 'other', state: 'complete', text: '别的回复' },
      ],
    },
  };
  snapshot.sessionId = s.sessionId;
  snapshot.seq = 24;
  const observer = async (ref, fn) => {
    assert.equal(ref.sessionId, 'aaa');
    const envelope = { topic: 'conversation/aaa', payload: { kind: 'snapshot', snapshot }, toSeq: 24 };
    assert.equal(fn({ ...envelope, topic: 'conversation/other' }), undefined);
    assert.equal(fn({ ...envelope, toSeq: 5 }), undefined);
    return fn(envelope);
  };
  await background(observer, s, new AbortController().signal, got => {
    assert.equal(currentCommand(got, 'exec'), 'requested');
    assert.equal(currentCommand(got, 'stale'), undefined);
    assert.equal(delivered(got, 'requested'), '正确的回复');
    assert.equal(delivered(got, 'unknown'), undefined);
  });
});
test('ZCode must still own a local session, stamp and intended execution at approval', async () => {
  let executionId = 'one',
    touched = 0;
  const app = {
    sourceServerId: 'local',
    service: {
      bindClient: async () => true,
      control: {
        readSession: async () => ({
          summary: {
            session: {
              kind: 'app',
              sessionId: target.id,
              workspacePath: 'D:/example',
              sourceServerId: 'local',
            },
            availableActions: ['readSession', 'interruptSession'],
            status: 'running',
            executionId,
          },
        }),
        interruptSession: async () => {
          touched++;
          return { status: 'applied' };
        },
      },
    },
  };
  const run = p => sessionService(app)({ id: target.id, ...p }, new AbortController().signal);
  const orig = await run({ op: 'summary' });
  const input = { ...orig, requestId: 'request', op: 'interrupt' };
  await assert.rejects(run(input), /先在小狐娘/);
  await assert.rejects(run({ ...input, approved: true, executionId: 'other' }), /执行已变化/);
  executionId = 'two';
  await assert.rejects(run({ ...input, approved: true }), /任务已变化/);
  assert.equal(touched, 0);
});

test('questions survive a restart, are bound to the selected job and cannot be answered twice', async t => {
  let stamp = 'alpha';
  const f = await fixture(t, {
    progress: () => ({
      status: 'needs_attention',
      attention: 'question',
      promptKind: 'question',
      promptStamp: stamp,
    }),
    prompt: p => ({ stamp: p.promptStamp, kind: 'question' }),
    answer: () => ({ accepted: true }),
  });
  const id = await f.send();
  await f.approve(id);
  await f.tick();
  const view = () => f.app.snapshot().jobs.find(j => j.id === id);
  assert.equal(view().nativePrompt, 'question');
  const initial = { job: id, rev: view().rev };
  const requestId = f.app.db.job(id).payload.answerRequest;
  await f.restart();
  await f.tick();
  const request = more =>
    f.act('sessions', { ...initial, op: 'answer', confirm: true, stamp: 'alpha', answers: [[1]], ...more });
  await assert.rejects(request({ stamp: 'wrong' }));
  await assert.rejects(request({ confirm: false }));
  await assert.rejects(request({ rev: initial.rev + 2 }));
  await request({});
  const entry = f.calls.find(c => c.op === 'answer');
  assert.equal(entry.requestId, requestId);
  assert.equal(entry.command, 'cmd');
  assert.equal(entry.id, target.id);
  await assert.rejects(request({}));
  await f.tick();
  assert.equal(view().state, 'running');
  stamp = 'beta';
  await f.tick();
  assert.equal(view().nativePrompt, 'question');
  await assert.rejects(request({}));
  assert.equal(f.calls.filter(c => c.op === 'answer').length, 1);
  assert.notEqual(f.app.db.job(id).payload.answerRequest, requestId);
  await request({ rev: view().rev, stamp });
  await f.tick(120000);
  assert.equal(view().tracking, false);
  assert.match(view().note, /没有重复提交/);
});

test('tracking a queued request never grants an interrupt on the one ahead of it', async t => {
  let current = 'other',
    activeExecution;
  const f = await fixture(t, {
    observe: () => ({ command: current }),
    progress: () => ({ status: 'running', activeExecution }),
    summary: () => ({ ...target, status: 'running', executionId: 'running-now' }),
    interrupt: p => ({ applied: p.executionId === 'running-now' }),
  });
  const id = await f.send();
  await f.approve(id);
  await f.tick();
  const view = () => f.app.snapshot().jobs.find(j => j.id === id);
  const stop = () => f.act('sessions', { job: id, rev: view().rev, op: 'stopTracked' });
  assert.equal(view().canInterrupt, false);
  await assert.rejects(stop());
  activeExecution = 'running-now';
  await f.tick();
  assert.ok(view().canInterrupt);
  await assert.rejects(stop(), /不一致/);
  current = 'cmd';
  const proposed = await stop();
  assert.equal(f.write.length, 1);
  assert.equal(f.app.db.job(proposed).state, 'waiting');
  await assert.rejects(stop(), /等待处理/);
  await f.approve(proposed);
  assert.equal(f.write.at(-1).executionId, 'running-now');
  assert.equal(f.write.at(-1).op, 'interrupt');
  assert.equal(f.app.db.job(proposed).state, 'done');
});
test('a named move matches across the source list and binds both project and session in one review', async t => {
  const to = { id: 'to-project', title: '山茶', stamp: 'dest-version' };
  const f = await fixture(t, {
    projects: () => [project, to],
    move: p => ({ applied: true, id: p.id, origin: 'moved-origin' }),
  });
  await f.act('send', { goal: '@zcode 把左侧任务「松塔 验收项目」移到项目「山茶」' });
  const [pending] = f.app.db.jobs("kind='session'");
  assert.equal(f.calls.find(x => x.op === 'list').project, undefined);
  assert.equal(pending.payload.link.id, target.id);
  assert.equal(pending.payload.op, 'move');
  assert.equal(pending.payload.projectStamp, to.stamp);
  assert.match(pending.note, /灯塔[\s\S]*山茶/);
  assert.equal(f.write.length, 0);
  await f.approve(pending.id);
  assert.equal(f.write.at(-1).project, to.id);
  assert.equal(f.app.db.job(pending.id).payload.link.origin, 'moved-origin');
});

test('returning from a native approval refreshes immediately, deduplicates and leaves a stale click in the chat', async t => {
  let current = { status: 'needs_attention', attention: 'approval' };
  const f = await fixture(t, { progress: () => current, open: () => true });
  const id = await f.send();
  await f.approve(id);
  await f.tick();
  const rev = f.app.db.job(id).rev;
  const open = () => f.act('sessions', { op: 'openPending', job: id, rev, id: 'untrusted', origin: 'wrong' });
  assert.equal(await open(), true);
  assert.deepEqual(
    f.calls.filter(a => a.op === 'open'),
    [{ op: 'open', id: target.id, origin: target.origin }],
  );
  const before = f.calls.length;
  const response = Promise.withResolvers();
  current = response.promise;
  refreshPending(f.app);
  refreshPending(f.app);
  const stale = open();
  assert.equal(f.calls.length - before, 1);
  response.resolve({ status: 'completed', body: '已处理' });
  assert.equal(await stale, false);
  assert.equal(f.app.db.job(id).state, 'done');
  assert.equal(await open(), false);
  assert.equal(f.calls.filter(a => a.op === 'open').length, 1);
});
test('clicking a resolved native prompt just reads its current turn, without opening an unrelated task', async t => {
  let status = 'needs_attention';
  const f = await fixture(t, { progress: () => ({ status, attention: 'approval' }) });
  const id = await f.send();
  await f.approve(id);
  await f.tick();
  const rev = f.app.db.job(id).rev;
  status = 'running';
  assert.equal(await f.act('sessions', { op: 'openPending', job: id, rev }), false);
  assert.equal(
    f.calls.some(a => a.op === 'open'),
    false,
  );
  assert.equal(f.app.snapshot().jobs.find(j => j.id === id).state, 'running');
});

test('a page visit and a successful browser tool are not receipts for missing or repeated clicks', async t => {
  let count = 0;
  const f = await fixture(t, {
    extensions: () => ({ browser: 'native' }),
    create: () => ({ ...target, command: 'cmd' }),
    nativeBrowser: async op => (op === 'status' ? { matched: 1, requested: 1, clicks: count } : undefined),
    progress: () => ({ status: 'completed', tool: 'mcp__node_repl__js', body: '声称全部处理了' }),
  });
  const run = async (goal, n) => {
    count = n;
    const id = await f.act('sessions', {
      op: 'create',
      browser: 'native',
      project: project.id,
      projectStamp: project.stamp,
      prompt: '打开 http://127.0.0.1:8021/ ，' + goal,
    });
    await f.approve(id);
    await f.tick();
    return f.app.db.job(id);
  };
  const missed = await run('点击「查看页码」', 0);
  assert.equal(missed.state, 'attention');
  assert.match(missed.note, /记录到 0 次点击/);
  assert.equal((await run('依次点击「目录」和「详情」', 1)).state, 'attention');
  assert.equal((await run('最多点击一次', 2)).state, 'attention');
  assert.equal((await run('不要点击「查看页码」', 0)).state, 'done');
  const ok = await run('点击「查看页码」', 1);
  assert.equal(ok.state, 'done');
  assert.match(ok.note, /记录 1 次点击/);
  assert.doesNotMatch(ok.note, /mcp__node_repl/);
});

test('native approvals remain scoped to one job revision across restarts and never forward a raw option', async t => {
  let promptStamp = 'a',
    promptKind = 'permission',
    release;
  const f = await fixture(t, {
    progress: () => ({ status: 'needs_attention', attention: 'approval', promptStamp, promptKind }),
    prompt: () => ({
      kind: promptKind,
      stamp: promptStamp,
      tool: 'Export',
      detail: { path: 'local-note.md' },
    }),
    nativeReview: p => ({ command: p.command, id: 'token-a', sessionId: p.id }),
    answer: () =>
      new Promise(resolve => {
        release = () => resolve({ accepted: true });
      }),
  });
  const id = await f.send();
  await f.approve(id);
  await f.tick();
  const view = () => f.app.snapshot().jobs.find(j => j.id === id);
  const rev = view().rev;
  assert.equal(view().nativePrompt, 'permission');
  assert.doesNotMatch(JSON.stringify(f.app.snapshot()), /local-note/);
  const fire = args => f.act('sessions', { job: id, rev, ...args });
  const decision = args => fire({ op: 'answer', decision: 'allowOnce', stamp: 'a', confirm: true, ...args });
  await f.restart();
  await f.tick();
  assert.equal((await fire({ op: 'prompt' })).detail.path, 'local-note.md');
  assert.equal((await fire({ op: 'nativeReview', command: 'trick' })).command, 'cmd');
  for (const more of [
    { rev: rev - 1 },
    { decision: 'allowAlways' },
    { decision: 'fullAccess' },
    { answers: [[1]] },
    { confirm: false },
    { stamp: 'wrong' },
  ])
    await assert.rejects(decision(more));
  assert.ok(!f.calls.some(c => c.op === 'answer'));
  const first = decision({
    decision: 'deny',
    optionId: 'fullAccess',
    workspacePath: 'other',
    requestId: 'fake',
  });
  await assert.rejects(decision({}));
  release();
  await first;
  const answer = f.calls.find(c => c.op === 'answer');
  assert.equal(answer.decision, 'deny');
  assert.equal(answer.command, 'cmd');
  assert.ok(!answer.optionId && !answer.workspacePath && answer.requestId !== 'fake');
  assert.equal(view().nativePrompt, undefined);
  assert.match(view().note, /已拒绝/);
  await assert.rejects(decision({}));
  await f.tick();
  assert.equal(view().state, 'running');
  promptStamp = 'b';
  promptKind = 'native';
  await f.tick();
  assert.equal(view().nativePrompt, 'native');
  await assert.rejects(decision({ rev: view().rev, stamp: 'b' }));
  await assert.rejects(fire({ op: 'nativeReview' }));
  assert.equal(f.calls.filter(c => c.op === 'answer').length, 1);
});

test('an approval found through ZCode tasks reuses the active chat card without resending or authorizing', async t => {
  const f = await fixture(t, {
    summary: () => ({ ...target, status: 'needs_attention' }),
    observe: a => {
      assert.equal(a.waiting, true);
      return { command: 'cmd' };
    },
    progress: () => ({
      status: 'needs_attention',
      attention: 'approval',
      promptKind: 'permission',
      promptStamp: 'exact',
    }),
  });
  const id = await f.send();
  await f.approve(id);
  await f.tick();
  const before = f.calls.length;
  const same = await f.act('sessions', { ...target, op: 'watch', pending: true });
  assert.equal(same, id);
  assert.equal(f.app.snapshot().jobs.find(j => j.id === id).nativePrompt, 'permission');
  assert.equal(f.app.snapshot().jobs.filter(j => j.tracking).length, 1);
  assert.ok(
    f.calls.slice(before).every(a => !a.approved && !['answer', 'open', 'send', 'create'].includes(a.op)),
  );
});
test('following a pending task begun elsewhere reads its question at once and rejects another turn', async t => {
  let command = 'original';
  const f = await fixture(t, {
    summary: () => ({ ...target, status: 'needs_attention' }),
    observe: () => ({ command }),
    progress: () => ({
      status: 'needs_attention',
      attention: 'question',
      promptKind: 'question',
      promptStamp: 'exact',
    }),
  });
  const start = () => f.act('sessions', { ...target, op: 'watch', pending: true });
  const id = await start();
  assert.equal(f.app.snapshot().jobs.find(j => j.id === id).nativePrompt, 'question');
  assert.equal(await start(), id);
  command = 'other';
  await assert.rejects(start(), /核对当前回合/);
  assert.equal(f.app.snapshot().jobs.filter(j => j.tracking).length, 1);
  assert.equal(f.write.length, 0);
});

test('dispatch shows the original goal separately and sends the same tool instructions exactly once', async t => {
  for (const browser of [true, false]) {
    const f = await fixture(t, {
      extensions: () => ({ browser: 'native', servers: [{ name: 'lab', ready: true, stamp: 'm1' }] }),
      create: () => ({ ...target, command: 'new' }),
    });
    const prompt = '查看 http://127.0.0.1:8021/ 的条目';
    const id = await f.act('sessions', {
      op: 'create',
      project: project.id,
      projectStamp: project.stamp,
      prompt,
      ...(browser ? { browser: 'native' } : { mcp: { name: 'lab', stamp: 'm1' } }),
    });
    const preview = f.app.detail(id);
    assert.equal(preview.target, prompt);
    assert.equal(preview.goal, prompt);
    assert.match(preview.instructions, browser ? /control-browser/ : /MCP 服务「lab」/);
    assert.equal(f.write.length, 0);
    await f.approve(id);
    assert.equal(f.write.length, 1);
    assert.equal(f.write[0].prompt, preview.instructions + '\n' + prompt);
    assert.equal(f.app.detail(id).goal, prompt);
    assert.equal(f.app.detail(id).instructions, undefined);
  }
});

test('a late window service at startup gets a full reconnect interval and keeps the same receipt', async t => {
  let available = false;
  const f = await fixture(t, {
    progress: p => {
      assert.equal(p.command, 'cmd');
      if (!available) throw Error('window not yet attached');
      return { status: 'completed', body: '延迟接回的答案' };
    },
  });
  const id = await f.send();
  await f.approve(id);
  await f.restart();
  await f.tick(86400000);
  assert.equal(f.app.db.job(id).state, 'scheduled');
  assert.equal(f.app.db.job(id).payload.blocked, false);
  assert.match(f.app.db.job(id).note, /重连/);
  await f.tick(90000);
  assert.equal(f.app.db.job(id).state, 'scheduled');
  available = true;
  await f.tick();
  assert.equal(f.app.db.job(id).state, 'done');
  assert.match(f.app.db.job(id).note, /延迟接回/);
  assert.equal(f.write.length, 1);
  assert.equal(f.app.snapshot().messages.filter(m => m.job === id).length, 1);
});
test('after an offline timeout or ending observation, rejoin by command without dispatch or broad history', async t => {
  let status = 'unknown';
  const f = await fixture(t, {
    progress: p => {
      assert.equal(p.command, 'cmd');
      assert.ok(!p.approved && !p.prompt);
      return { status, body: '在原回合完成' };
    },
  });
  const id = await f.send();
  await f.approve(id);
  await f.tick();
  await f.tick(210000);
  assert.equal(f.app.db.job(id).state, 'attention');
  assert.equal(f.app.detail(id).canReconnect, true);
  await f.restart();
  status = 'running';
  const retry = { id, rev: f.app.db.job(id).rev };
  await f.act('retry', retry);
  await assert.rejects(f.act('retry', retry), /变化/);
  assert.equal(f.app.db.job(id).state, 'scheduled');
  await f.act('stop', { id, rev: f.app.db.job(id).rev });
  assert.equal(f.app.detail(id).canReconnect, true);
  status = 'completed';
  await f.act('retry', { id, rev: f.app.db.job(id).rev });
  assert.equal(f.app.db.job(id).state, 'done');
  assert.equal(f.app.detail(id).canReconnect, false);
  assert.equal(f.write.length, 1);
  assert.equal(f.app.db.jobs("kind='session'").length, 1);
  assert.ok(!f.calls.some(c => c.op === 'messages'));
});
