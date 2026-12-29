// Billable integration against an installed, verified runtime. No user projects.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { projectServices } from '../desktop/window/project-services.mjs';
import { Assistant } from '../desktop/host/assistant.mjs';
import { Worker, runDirectory } from '../desktop/host/zcode.mjs';
import { existsSync } from 'node:fs';
import { Luna } from '../desktop/host/luna.mjs';
import { verifiedFile } from '../desktop/host/files.mjs';
if (!process.argv.includes('--live')) throw Error('Pass --live to use metered OpenAI calls');
const key = process.env.OPENAI_API_KEY,
  runtime = process.env.GALAMA_TEST_RUNTIME;
assert.ok(key && runtime);
const top = await realpath(await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'chief-')));
const exe = join(runtime, 'ZCode-Win7.exe'),
  dir = join(top, 'local');
const cli = join(top, 'cli'),
  ui = join(top, 'ui');
await mkdir(cli);
await mkdir(ui);
await writeFile(join(cli, 'README.md'), '蓝鲸组件使用 Rust 编写。当前构建号 378。');
await writeFile(join(ui, 'README.md'), '白鹭组件使用 Kotlin 开发。当前构建号 629。');
await writeFile(join(cli, 'runtime.cjs'), "module.exports = '未适配'\n");
await writeFile(
  join(cli, 'runtime.test.cjs'),
  [
    "const test=require('node:test'),assert=require('node:assert/strict');",
    "test('offline runtime label',()=>{",
    " const version='Node-'+process.versions.node;",
    " const value=require('./runtime.cjs');",
    " assert.equal(value,version,'请按当前环境修订为字面量 '+version);",
    " const actual=require('node:fs').readFileSync(__dirname+'/runtime.cjs','utf8');",
    " assert.ok(actual.includes(version),'应输出固定版本字面量');",
    '});',
  ].join('\n'),
);
const luna = new Luna(key, { onUsage: x => console.log(x.model, x.tokens) });
const worker = new Worker({ key, exe, dir, resources: join(runtime, 'resources') });
let folder = cli,
  now = Date.now();
const config = { dir, luna, worker, device: { pickFolder: async () => folder }, now: () => now };
let app = new Assistant(config);
async function until(predicate, label) {
  const start = Date.now();
  while (!predicate()) {
    if (Date.now() - start > 240000) throw new Error('Timed out: ' + label);
    app.kick();
    await wait(200);
  }
}
async function send(goal, reference, attachment) {
  const id = await app.act({ action: 'send', goal, reference, attachment });
  await until(() => ['done', 'failed'].includes(app.db.job(id).state), 'turn');
  const j = app.db.job(id);
  assert.equal(j.state, 'done', j.note);
  console.log(
    'planner finished',
    app.db.get('SELECT body FROM messages WHERE job=?', id)?.body?.slice(0, 110) || j.payload.ack,
  );
  return id;
}
async function finish() {
  await until(
    () =>
      !app.db.jobs("state IN ('running','queued','routing','checking')").length && app.inflight.size === 0,
    'work',
  );
}
const filter = k => app.db.jobs('kind=?', k);
async function approve(j) {
  assert.equal(j.state, 'waiting');
  if (kind === 'attachment') {
    assert.equal(j.payload.root, null);
    assert.equal(j.payload.inputAttachment?.name, 'release.txt');
  } else assert([cli, ui].includes(j.payload.root));
  assert.ok(['assignment', 'routine', 'watch'].includes(j.kind));
  console.log('approved fixture', j.title, j.payload.verify || j.kind);
  await app.act({ action: 'approve', id: j.id, rev: j.rev });
}
const kind = process.argv.find(x => x.startsWith('--case='))?.split('=')[1] || 'all';
console.log('Test profile', top, kind);
try {
  if (kind === 'remote') {
    // The catalog and IFileService are local fixtures. Dispatch, the ZCode
    // CLI, the worker model, the syntax check and final review are live.
    const hostId = 'lab',
      record = { id: 'leaf', name: 'citrus', hostId, roots: [{ rootPath: '/opt/citrus', isPrimary: true }] };
    const originals = {
      'README.md': '当前出货编号为 M209-518。',
      'code.cjs': "module.exports = 'unknown'",
      'token.txt': 'never copy this',
    };
    const reads = [];
    const files = {
      resolvePath: async ({ path }) => path,
      readdir: async ({ path }) =>
        Object.keys(originals).map(name => ({
          name,
          path: path + '/' + name,
          type: 'file',
          isSymbolicLink: false,
        })),
      readTextFile: async ({ path }) => {
        const name = path.split('/').at(-1);
        reads.push(name);
        const content = originals[name],
          size = Buffer.byteLength(content);
        return { path, content, totalBytes: size, bytesRead: size, offset: 0, truncated: false };
      },
    };
    const service = projectServices({
      directory: {
        readDirectory: async () => ({
          hosts: [{ id: hostId, connectionStatus: 'online' }],
          entries: [{ ...record, projectId: record.id }],
        }),
      },
      projects: { readProjects: async args => (args?.hostId === hostId ? [record] : []) },
      files: () => files,
    });
    config.device.catalog = service.catalog;
    worker.remoteSnapshot = config.device.remoteSnapshot = (root, signal, only) =>
      service.snapshot({ root, only }, signal);
    const [choice] = await app.act({ action: 'catalog', windowId: 1 });
    assert.ok(choice.online && choice.remote);
    await app.act({ action: 'linkProject', id: choice.id, windowId: 1 });
    await send(
      '请让 ZCode 读取 citrus 项目里的 README.md，仅修订副本中的 code.cjs，使其通过 module.exports 导出文档中的当前出货编号字符串字面量。做 JavaScript 语法检查。禁止写回原项目。',
    );
    const job = filter('assignment').at(-1);
    assert.equal(job?.state, 'waiting');
    assert.match(job.payload.approval, /远程/);
    assert.equal(job.payload.verify, 'node-check');
    assert.equal(reads.length, 0);
    await app.act({ action: 'approve', id: job.id, rev: job.rev });
    await finish();
    const done = app.db.job(job.id);
    assert.equal(done.state, 'done', done.note);
    assert.ok(done.payload.build?.passed);
    assert.ok(app.detail(job.id).history.some(e => e.label.startsWith('ZCode · 请求')));
    assert.ok(done.payload.changes.isolation.remoteReadOnly);
    assert.deepEqual(reads, ['README.md', 'code.cjs', 'README.md']);
    const file = app.db.get('SELECT * FROM files WHERE job=?', job.id);
    assert.match((await verifiedFile(file)).toString(), /M209-518/);
    assert.equal(app.snapshot().files.find(f => f.id === file.id).canApply, false);
    await assert.rejects(() => app.act({ action: 'apply', id: file.id, confirm: true }), /不能写回/);
    assert.match(originals['code.cjs'], /unknown/);
    console.log(
      'PASS fixture remote project via ZCode service contract, real approved CLI revision and syntax check, no remote write',
    );
  } else if (kind !== 'attachment') await app.act({ action: 'connect' });
  if (['pause', 'shutdown', 'takeover', 'takeover-chat', 'resume-chat'].includes(kind)) {
    await app.act({ action: 'settings', values: { review: true } });
    await send(
      '请只派一个 ZCode 任务，在 cli 的工作副本里生成两份文件。先写 pine.md，正文为「青松 163」。然后重新读取 pine.md 和 README.md，生成 summary.md，正文依次包含青松编号、组件全名和构建号。保留两份文件，交付即可。',
    );
    const j = filter('assignment').at(-1);
    assert.equal(j?.payload.mode, 'produce');
    await approve(j);
    const first = join(runDirectory(dir, j.id), 'work', 'pine.md');
    await until(
      () => existsSync(first) || !['queued', 'running'].includes(app.db.job(j.id).state),
      'first write',
    );
    if (kind === 'resume-chat') {
      await until(() => {
        const active = app.db.job(j.id);
        return active.state !== 'running' || active.payload.checkpoint?.files?.length;
      }, 'autosave while CLI is still running');
      const live = app.db.job(j.id);
      assert.equal(live.state, 'running', live.note);
      const draft = live.payload.checkpoint.files.find(f => f.title === 'pine.md');
      assert.match((await verifiedFile(draft)).toString(), /163/);
      assert.equal(app.db.get('SELECT count(*) AS n FROM files WHERE job=?', j.id).n, 0);
      assert.equal(app.inflight.has(j.id), true);
      console.log('PASS live checkpoint verified from the detached copy before shutdown');
    }
    const running = app.db.job(j.id);
    assert.equal(running.state, 'running', running.note);
    assert.match(await readFile(first, 'utf8'), /163/);
    let id;
    const quit = kind === 'shutdown' || kind === 'resume-chat';
    if (quit) {
      await app.close();
      app = new Assistant(config);
      await app.tick();
      assert.equal(app.inflight.size, 0);
      assert.equal(filter('assignment').length, 1);
    } else if (kind === 'takeover-chat') {
      await send(
        '请换一个新任务接手这项还在执行的工作，按原要求继续写，保留 pine.md，summary.md 最后一行加上「交接完成」。',
        { job: j.id },
      );
      const offer = filter('manage').at(-1);
      assert.equal(offer?.state, 'waiting', app.db.job(j.id).note);
      assert.equal(offer.payload.action, 'handoff');
      assert.equal(offer.payload.ref, j.id);
      assert.ok(offer.payload.handoffScope);
      assert.equal(filter('assignment').length, 1);
      await app.act({ action: 'approve', id: offer.id, rev: offer.rev });
      id = app.db.job(j.id).payload.successor;
      assert.ok(id, app.db.job(offer.id).note);
      assert.equal(app.db.job(id).payload.freshSession, true);
      assert.equal(app.db.job(id).payload.approved, true);
      console.log('PASS single chat approval while the original CLI was still active');
    } else if (kind === 'takeover') {
      id = await app.act({
        action: 'handoff',
        id: j.id,
        rev: app.db.job(j.id).rev,
        answer: '接着写，保留已有的 pine.md，summary.md 最后一行加上「交接完成」。',
      });
      assert.equal(app.db.job(id).state, 'waiting');
      assert.equal(app.db.job(id).payload.freshSession, true);
      assert.equal(app.db.job(j.id).payload.successor, id);
    } else {
      await app.act({ action: 'pause', id: j.id, rev: app.db.job(j.id).rev });
    }
    await finish();
    const stopped = app.db.job(j.id);
    assert.equal(stopped.state, quit ? 'interrupted' : kind.startsWith('takeover') ? 'stopped' : 'paused');
    assert.ok(stopped.payload.checkpoint?.files?.length, stopped.note);
    const pine = stopped.payload.checkpoint.files.find(f => f.title === 'pine.md');
    assert.match((await verifiedFile(pine)).toString(), /163/);
    assert.equal(app.db.get('SELECT count(*) AS n FROM files WHERE job=?', j.id).n, 0);
    assert.ok(!existsSync(first) && !existsSync(join(cli, 'pine.md')));
    console.log(
      'PASS actual mid-write ' + kind + ' preserving',
      stopped.payload.checkpoint.files.length,
      'unpublished drafts',
    );
    await app.close();
    app = new Assistant(config);
    const paused = app.db.job(j.id);
    if (kind === 'resume-chat') {
      await send('请从草稿继续这个中断的任务，按原来的要求完成两份文件。', { job: j.id });
      const offer = filter('manage').at(-1);
      assert.equal(offer?.state, 'waiting');
      assert.equal(offer.payload.action, 'handoff');
      assert.equal(offer.payload.ref, j.id);
      assert.match(offer.payload.approval, /1 份草稿|2 份草稿/);
      assert.equal(filter('assignment').length, 1);
      await app.act({ action: 'approve', id: offer.id, rev: offer.rev });
      id = filter('assignment').at(-1).id;
      assert.equal(app.db.job(id).payload.approved, true);
    } else if (kind !== 'takeover-chat') {
      id ??= await app.act({ action: kind === 'shutdown' ? 'retry' : 'continue', id: j.id, rev: paused.rev });
      const next = app.db.job(id);
      assert.ok(!next.payload.approved);
      assert.match(next.note, /草稿/);
      await approve(next);
    }
    assert.equal(app.db.job(id).payload.previous, j.id);
    await finish();
    const result = app.db.job(id);
    assert.equal(result.state, 'done', result.note);
    const files = app.db.all('SELECT * FROM files WHERE job=?', id);
    assert.equal(files.length, 2);
    const content = (await verifiedFile(files.find(x => x.title === 'summary.md'))).toString();
    for (const term of ['青松', '163', '蓝鲸', '378']) assert.ok(content.includes(term));
    if (kind.startsWith('takeover')) assert.match(content, /交接完成/);
    assert.ok(!existsSync(join(cli, 'pine.md')) && !existsSync(join(cli, 'summary.md')));
    console.log('PASS restart and approval resumed both files with independent review and no project writes');
  }
  if (kind === 'reread') {
    await app.runtime.setMode('default');
    const run = worker.run.bind(worker);
    let firstSession;
    const inputs = [];
    worker.run = async (...args) => {
      const [j, , , , repair] = args;
      inputs.push(!!repair);
      assert.equal(j.payload.mode, 'inspect');
      assert.equal(j.payload.verify, '');
      const result = await run(...args);
      assert.ok(result.workerReceipt.modelCalls > 0);
      console.log(
        'CLI execution',
        result.use.continuation,
        result.use.session,
        result.use.calls,
        result.use.tokens,
      );
      if (!repair) firstSession = result.use.session;
      else {
        assert.ok(firstSession);
        assert.equal(result.use.session, firstSession);
        assert.equal(result.use.continuation, 'resumed');
      }
      assert.ok(result.sources.some(s => s.file === 'README.md' && s.hashVerified));
      assert.equal(result.files.length, 0);
      // Exercise rejection with one deliberate report error. No fabricated
      // file evidence, execution receipt or reviewer in either iteration.
      if (!repair) result.summary = '组件名称为蓝鲸，开发语言 Rust，构建号为 783。';
      return result;
    };
    await send(
      '让 ZCode 只读检查 cli 项目的 README.md，把完整组件名称、语言和原始构建号直接告诉我，不要生成任何文件。',
    );
    const task = filter('assignment').at(-1);
    assert.equal(task.payload.mode, 'inspect');
    assert.match(task.payload.approval, /只读报告.*重新读取.*1 次/);
    await approve(task);
    await finish();
    const final = app.db.job(task.id);
    assert.equal(final.state, 'done', final.note);
    assert.deepEqual(inputs, [false, true]);
    assert.deepEqual(
      final.payload.attempts.map(a => a.passed),
      [false, true],
    );
    assert.equal(app.db.get('SELECT count(*) n FROM files WHERE job=?', task.id).n, 0);
    assert.match(final.note, /蓝鲸组件/);
    assert.match(final.note, /378/);
    assert.doesNotMatch(final.note, /783/);
    assert.equal(await readFile(join(cli, 'README.md'), 'utf8'), '蓝鲸组件使用 Rust 编写。当前构建号 378。');
    console.log(
      'PASS fault injection, two actual CLI reads, one approved report correction, unchanged project, both reviews live',
    );
  }
  if (kind === 'verdict') {
    const realJudge = luna.judge.bind(luna);
    let runs = 0,
      checks = 0;
    const run = worker.run.bind(worker);
    worker.run = (...args) => {
      runs++;
      return run(...args);
    };
    luna.judge = async () => {
      throw Error('simulated disconnect before first review');
    };
    await app.act({ action: 'settings', values: { review: true } });
    await send(
      '请让 ZCode 读取 cli 项目 README.md，摘录真实的组件名称和构建号，新建核对结果.md，正文只要这两项。请勿写回。',
    );
    const start = filter('assignment').at(-1);
    await approve(start);
    await finish();
    const pending = app.db.job(start.id);
    assert.equal(pending.state, 'attention', pending.note);
    assert.equal(pending.payload.gate.verdict.outcome, 'partial');
    assert.ok(pending.payload.reviewInput?.sources.length);
    const draft = app.db.get('SELECT * FROM files WHERE job=?', pending.id);
    assert.match((await verifiedFile(draft)).toString(), /378/);
    await app.close();
    luna.judge = (...args) => {
      checks++;
      return realJudge(...args);
    };
    app = new Assistant(config);
    const action = { action: 'recheck', id: pending.id, rev: pending.rev, confirm: true };
    await assert.rejects(app.act({ ...action, confirm: false }));
    await app.act(action);
    await assert.rejects(app.act(action));
    await finish();
    const done = app.db.job(pending.id);
    assert.equal(done.state, 'done', done.note);
    assert.equal(runs, 1);
    assert.equal(checks, 1);
    assert.equal(done.payload.gate.verdict.outcome, 'pass');
    assert.notEqual(done.payload.gate.reviewTask.sessionId, pending.payload.gate.reviewTask.sessionId);
    assert.equal(done.payload.gate.verdictClaim.by, pending.space);
    assert.equal(done.payload.reviewInput, undefined);
    const files = app.db.all('SELECT * FROM files WHERE job=?', pending.id);
    assert.equal(files.length, 1);
    assert.equal(files[0].digest, draft.digest);
    assert.equal(files[0].id, draft.id);
    assert.equal(filter('assignment').length, 1);
    console.log(
      'PASS real CLI delivery, simulated lost review, restart, one approved model-only review, no duplicate job, worker or file',
    );
  }
  if (kind === 'proof' || kind === 'all') {
    const request = '列出 README 中蓝鲸组件的语言和构建号，按组件、语言、构建号三列给我。';
    const source = await readFile(join(cli, 'README.md'), 'utf8');
    const read = await worker.run(
      {
        id: crypto.randomUUID(),
        title: '读 cli',
        payload: {
          root: cli,
          mode: 'inspect',
          prompt: '请只读 README.md，汇报完整组件名、语言和构建号。',
          checks: [],
        },
      },
      AbortSignal.timeout(90000),
      () => {},
    );
    assert.ok(read.eligible, read.limitation);
    assert.ok(read.workerReceipt.modelCalls > 0);
    assert.equal(read.sources.find(s => s.file === 'README.md')?.source, source);
    const items = [
      {
        title: '读 cli',
        project: 'cli',
        workerReceipt: read.workerReceipt,
        state: 'done',
        files: [],
        referenceDocuments: [{ file: 'README.md', hashVerified: true, source, truncated: false }],
      },
    ];
    const judge = (content, component = '蓝鲸组件') =>
      luna.reviewComposition(
        {
          request,
          goal: request,
          items,
          content: '组件\t语言\t构建号\n' + component + '\tRust\t' + content,
          format: 'sheet',
        },
        new AbortController().signal,
      );
    const wrong = await judge('783'),
      right = await judge('378');
    assert.equal(wrong.pass, false, wrong.note);
    assert.equal(right.pass, true, right.note);
    const missingSuffix = await judge('378', '蓝鲸');
    assert.equal(missingSuffix.pass, false, missingSuffix.note);
    console.log(
      'PASS final review rejects a shortened name and changed build number and accepts the exact row',
    );
    const verify = (value, name = '蓝鲸组件') =>
      luna.judge(
        { mode: 'inspect', prompt: '只读核对 README.md 并回报组件、语言及实际构建号。' },
        {
          summary: name + '使用 Rust 编写，构建号为 ' + value + '。',
          sources: items[0].referenceDocuments,
          delta: { added: [], modified: [], removed: [], unmeasuredEntries: 0 },
          use: read.use,
          workerReceipt: read.workerReceipt,
        },
        AbortSignal.timeout(90000),
      );
    const accepted = await verify('378');
    assert.equal(accepted.pass, true, accepted.note);
    assert.deepEqual(accepted.references[0], { file: 'README.md', first: 1, last: 1 });
    const rejected = await verify('783');
    assert.equal(rejected.pass, false, rejected.note);
    const abbreviated = await verify('378', '蓝鲸');
    assert.equal(abbreviated.pass, false, abbreviated.note);
    const summary = async name =>
      luna.reviewComposition(
        {
          request: '只读原文并汇报组件名称、语言和构建号。',
          goal: '核对原始字段。',
          format: 'report',
          items,
          content: name + '使用 Rust，构建号 378。',
        },
        AbortSignal.timeout(90000),
      );
    const full = await summary('蓝鲸组件');
    assert.equal(full.pass, true, full.note);
    const short = await summary('蓝鲸');
    assert.equal(short.pass, false, short.note);
    console.log('PASS verified report line references, changed figure and abbreviated names rejected');
  }
  if (kind === 'missing' || kind === 'all') {
    const scheduledRun = {
      dueLocal: '2026-12-09 08:00',
      firedLocal: '2026-12-09 08:00',
      run: 1,
      frequency: '每天',
      nextLocal: '2026-12-10 08:00',
    };
    const assess = name =>
      luna.judge(
        {
          mode: 'produce',
          prompt: '按今天读到的「仓库.md」内容生成「清单.md」，只列最新货物名、存放区和数量。',
          scheduledRun,
        },
        {
          summary: '本次读取到山茶花种子在西区，数量 270 袋。已生成清单。',
          evidenceFiles: [
            {
              file: '清单.md',
              hashVerified: true,
              afterReadFromDisk: '货物名　' + name + '\n存放区　西区\n数量　270 袋',
              afterTruncated: false,
            },
          ],
          sources: [
            { file: '仓库.md', source: '西区存放山茶花种子 270 袋。', truncated: false, hashVerified: true },
          ],
          delta: { added: ['清单.md'], modified: [], removed: [], unmeasuredEntries: 0 },
          use: {
            requests: [
              { tool: 'Read', target: '仓库.md' },
              { tool: 'Write', target: '清单.md' },
            ],
          },
        },
        AbortSignal.timeout(90000),
      );
    const wrong = await assess('未提供'),
      right = await assess('山茶花种子');
    assert.equal(wrong.pass, false, wrong.note);
    assert.equal(right.pass, true, right.note);
    console.log('PASS scheduled review rejects missing subjects even if named in the worker summary');
    const isolated = await luna.judge(
      {
        mode: 'produce',
        original: '每天交付一份货物.md，只写“西区”，不要改动原项目。',
        prompt: '在当前项目根目录中生成货物.md，内容只写西区。',
        scheduledRun,
      },
      {
        summary: '仅在工作副本生成了货物.md，尚未写回。',
        evidenceFiles: [
          { file: '货物.md', hashVerified: true, afterReadFromDisk: '西区', afterTruncated: false },
        ],
        sources: [],
        delta: {
          added: ['货物.md'],
          modified: [],
          removed: [],
          unmeasuredEntries: 0,
          isolation: {
            workspace: 'isolated-copy',
            writebackPerformed: false,
            originalPathsVerifiedUnchanged: ['货物.md'],
          },
        },
        use: { requests: [{ tool: 'Write', target: '货物.md' }] },
      },
      AbortSignal.timeout(90000),
    );
    assert.equal(isolated.pass, true, isolated.note);
    console.log('PASS the review cannot demand a write to the original project');
  }
  if (['handoff', 'attachment', 'chat', 'all'].includes(kind)) {
    const attached = kind === 'attachment';
    if (attached) {
      const space = app.db.pref('current');
      const other = app.db.space('独立对话');
      const realPlan = luna.plan.bind(luna);
      const started = Promise.withResolvers();
      luna.plan = (...args) => {
        const request = realPlan(...args);
        started.resolve();
        return request;
      };
      const turn = send('请直接回答，七乘以九是多少？');
      await Promise.race([started.promise, turn.then(() => assert.fail('No live planning request'))]);
      await app.act({ action: 'switch', id: other });
      await app.act({ action: 'reset', space: other });
      await app.act({ action: 'switch', id: space });
      const first = await turn;
      delete luna.plan;
      assert.match(app.db.get('SELECT body FROM messages WHERE job=?', first).body, /63|六十三/);
      console.log('PASS independent conversation reset during live plan');
      config.device.take = () => ({
        name: 'release.txt',
        content: '蓝鲸组件使用 Rust 编写。当前构建号 378。',
      });
    }
    await app.act({ action: 'settings', values: { review: true } });
    await send(
      '交给 ZCode 只读检查' +
        (attached ? '本次附件 release.txt' : ' cli 的 README.md') +
        '，找出组件名称和构建号；然后报告该组件该投放的区域。若文件没明确写区域，请让工作进程暂停并向我提问要选哪个区域，等我回答后再继续。不要猜测区域。',
      undefined,
      attached ? 'release' : undefined,
    );
    const initial = filter('assignment').at(-1);
    assert.equal(initial?.payload.mode, 'inspect');
    await approve(initial);
    await finish();
    const asked = app.db.job(initial.id);
    assert.equal(asked.state, 'attention', asked.note);
    assert.match(asked.payload.question, /区域|投放|地区/);
    console.log('question', asked.payload.question);
    if (attached || kind === 'handoff') {
      await app.close();
      delete config.device.take;
      app = new Assistant(config);
    }
    const answer = '区域已经定为华南，直接用这个结论，并回报项目实际组件名、构建号。';
    let id;
    if (kind === 'handoff' || attached) {
      id = await app.act({ action: 'handoff', id: asked.id, rev: asked.rev, answer });
      const successor = app.db.job(id);
      await approve(successor);
    } else {
      const goal = '回答刚才的问题，' + answer + '请换一个新任务接手继续。';
      await app.act({ action: 'send', goal, reference: { job: asked.id } });
      await finish();
      const offer = filter('manage').at(-1);
      assert.equal(offer?.payload.action, 'handoff');
      assert.equal(offer.state, 'waiting');
      assert.equal(offer.payload.ref, asked.id);
      assert.equal(offer.payload.addition, goal);
      assert.equal(offer.payload.freshSession, true);
      assert.equal(app.db.job(asked.id).state, 'attention');
      await app.act({ action: 'approve', id: offer.id, rev: offer.rev });
      id = app.db.job(asked.id).payload.successor;
      assert.equal(app.db.all("SELECT 1 FROM messages WHERE role='user' AND body=?", goal).length, 1);
    }
    assert.equal(app.db.job(id).payload.line, asked.payload.line);
    assert.equal(app.db.job(id).payload.root, attached ? null : cli);
    await finish();
    const result = app.db.job(id);
    assert.equal(result.state, 'done', result.note);
    assert.match(result.note, /华南/);
    assert.match(result.note, /378/);
    assert.match(result.note, /蓝鲸/);
    assert.equal(app.db.job(asked.id).state, 'archived');
    if (kind === 'handoff') {
      assert.ok(asked.payload.use?.session, 'the clarification must preserve the background conversation');
      assert.equal(result.payload.use.continuation, 'resumed');
      assert.equal(result.payload.use.session, asked.payload.use.session);
      console.log(
        'PASS same ZCode CLI session across restart and approved handoff',
        result.payload.use.session,
      );
    }
    if (kind === 'chat') {
      assert.ok(asked.payload.use.session && result.payload.use.session);
      assert.equal(result.payload.use.continuation, 'handoff');
      assert.notEqual(result.payload.use.session, asked.payload.use.session);
      console.log('PASS explicit transfer to a new CLI session with original requirements');
    }
    if (attached) {
      assert.equal(app.db.job(asked.id).payload.inputAttachment, undefined);
      assert.equal(result.payload.inputAttachment, undefined);
      assert.ok(app.detail(id).history.some(e => e.label.startsWith('ZCode · 请求')));
      console.log('PASS real ZCode attachment handoff after restart and input cleanup');
    }
    console.log(
      'PASS question, user answer, approved handoff and independent result review',
      result.note.slice(0, 160),
    );
    await app.act({ action: 'settings', values: { review: false } });
  }
  if (kind === 'reschedule' || kind === 'all') {
    const start = now,
      space = app.db.pref('current');
    const item = app.db.create(space, 'reminder', '白鹭验收会', 'scheduled', {
      repeat: 'cron',
      expression: '0 8 * * 2',
      timezone: 'Asia/Shanghai',
      at: now + 6 * 86400000,
      maxRuns: 3,
      runCount: 1,
    });
    const before = filter('reminder').length;
    await send(
      '把白鹭验收会的提醒固定改到每周一、周四北京时间上午 9 点 30 分，剩下的次数不变。请直接调整原提醒。',
      { job: item.id },
    );
    const change = filter('manage').at(-1);
    assert.equal(change?.payload.action, 'reschedule');
    assert.equal(change.state, 'waiting');
    assert.equal(app.db.job(item.id).rev, item.rev);
    assert.match(change.payload.content, /剩余 2 次/);
    await app.act({ action: 'approve', id: change.id, rev: change.rev });
    await finish();
    assert.equal(filter('reminder').length, before);
    const instants = [];
    for (let n = 1; n <= 2; n++) {
      const j = app.db.job(item.id);
      assert.equal(j.payload.timezone, 'Asia/Shanghai');
      assert.equal(j.payload.runCount, n);
      assert.equal(j.state, 'scheduled');
      instants.push(new Date(j.payload.at));
      await app.close();
      now = j.payload.at + 1000;
      app = new Assistant(config);
      await app.tick();
      await finish();
    }
    assert.deepEqual(instants.map(d => d.getUTCDay()).sort(), [1, 4]);
    assert.ok(instants.every(d => d.getUTCHours() === 1 && d.getUTCMinutes() === 30));
    assert.equal(app.db.job(item.id).state, 'done');
    assert.equal(
      app.db.get(
        "SELECT count(*) n FROM messages WHERE json_extract(extra,'$.related')=? AND json_extract(extra,'$.alarm')",
        item.id,
      ).n,
      2,
    );
    console.log(
      'PASS reschedule one existing plan, keep the remaining allowance and timezone, no duplicate across two restarts',
    );
    now = start;
    app.nextWatch = 0;
  }
  if (kind === 'calendar' || kind === 'all') {
    await send('按北京时间，每周一和周四的上午九点，提醒我检查白鹭的发布记录。合计只提醒三次。');
    const calendar = filter('reminder').at(-1);
    assert.equal(calendar?.state, 'waiting', calendar?.note);
    const p = calendar.payload;
    assert.equal(p.timezone, 'Asia/Shanghai');
    assert.equal(p.maxRuns, 3);
    assert.equal(p.repeat, 'cron');
    await app.act({ action: 'approve', id: calendar.id, rev: calendar.rev });
    await finish();
    const starting = now;
    for (let n = 1; n <= 3; n++) {
      const at = app.db.job(calendar.id).payload.at;
      assert.ok([1, 4].includes(new Date(at).getUTCDay()));
      assert.equal(new Date(at).getUTCHours(), 1);
      await app.close();
      now = at + 1200;
      app = new Assistant(config);
      await app.tick();
      await finish();
      const j = app.db.job(calendar.id);
      assert.equal(j.payload.runCount, n);
      assert.equal(j.state, n === 3 ? 'done' : 'scheduled');
    }
    await app.tick();
    await finish();
    assert.equal(
      app.db.get(
        "SELECT count(*) n FROM messages WHERE json_extract(extra,'$.related')=? AND json_extract(extra,'$.alarm')",
        calendar.id,
      ).n,
      3,
    );
    console.log(
      'PASS model-planned timezone and calendar, three actual proactive messages on simulated due times after restart',
    );
    now = starting;
    app.nextWatch = 0;
  }
  if (kind === 'failure' || kind === 'all') {
    // Keep the log repair independent from the runtime ABI fixture.
    await writeFile(join(cli, 'display.cjs'), "module.exports = '未适配'\n");
    await writeFile(join(cli, 'build.log'), 'Build succeeded.\n');
    await send(
      '监测 cli 项目中的 build.log 文件，只跟进下一次构建。如果失败，请自动派 ZCode 查看这次的错误及对应源码，仅在副本中修订 display.cjs，禁止写回原项目。',
    );
    const watch = filter('watch').at(-1);
    assert.equal(watch?.payload.event, 'build');
    assert.ok(watch.payload.onFailure);
    await approve(watch);
    await finish();
    assert.equal(app.db.job(watch.id).state, 'scheduled');
    await app.close();
    now += 30000;
    await writeFile(
      join(cli, 'build.log'),
      "Build failed: display.cjs 必须只导出字符串字面量 'OK-4975'，当前值不正确。\n",
    );
    app = new Assistant(config);
    app.kick();
    await until(() => filter('assignment').some(x => x.payload.origin === watch.id), 'on-failure dispatch');
    await finish();
    const issued = filter('assignment').filter(x => x.payload.origin === watch.id);
    assert.equal(issued.length, 1);
    assert.equal(issued[0].state, 'done', issued[0].note);
    const file = app.db.get('SELECT * FROM files WHERE job=?', issued[0].id);
    assert.match((await verifiedFile(file)).toString(), /OK-4975/);
    assert.match(await readFile(join(cli, 'display.cjs'), 'utf8'), /未适配/);
    console.log('PASS actual approved build failure watch dispatches ZCode once, no writeback');
  }
  if (kind === 'repair' || kind === 'all') {
    await app.act({ action: 'settings', values: { repairLimit: 2 } });
    await send(
      '为 cli 的离线版适配固定运行时标签。仅修改 runtime.cjs，导出 Node 版本号的字符串字面量（Node-加完整版本）。先按估计值 Node-24.0.0 生成首版。请务必让本机运行现有 Node 原生测试，如果提示实际环境版本不符，自动返工并以测试实测版本为准，直到测试通过。不要动态获取版本，不改测试。',
    );
    const a = filter('assignment').at(-1);
    assert.equal(a?.payload.verify, 'node-test');
    await approve(a);
    await finish();
    const j = app.db.job(a.id);
    console.log(
      'repair',
      j.state,
      j.note,
      j.payload.attempts?.map(r => [r.round, r.passed, r.build?.summary, r.build?.output?.slice(0, 450)]),
    );
    assert.equal(j.state, 'done', j.note);
    assert.ok(j.payload.attempts.length > 1);
    assert.equal(j.payload.attempts[0].build.passed, false);
    assert.ok(j.payload.build.passed && j.payload.review.pass);
    assert.match(
      (await verifiedFile(app.db.get('SELECT * FROM files WHERE job=?', j.id))).toString(),
      /Node-\d+\.\d+\.\d+/,
    );
    assert.match(await readFile(join(cli, 'runtime.cjs'), 'utf8'), /未适配/);
    console.log('PASS actual failing test -> feedback -> repair -> test and review');
  }
  if (kind === 'reports' || kind === 'cross') {
    folder = ui;
    await app.act({ action: 'connect', additional: true });
    await app.act({
      action: 'saveLine',
      name: '联调',
      goal: '核对版本',
      context: '只看实际资料',
      projects: [1, 2],
    });
    const report = kind === 'reports';
    await send(
      report
        ? '请派给 ZCode 两项并行且互相独立的只读工作。一项只读 cli 项目 README.md，另一项只读 ui 项目 README.md。请在主对话汇报两项各自的组件名和构建号，无需文件。'
        : '分两项工作交给 ZCode。第一项只读 ui 项目的 README.md，取出组件名、开发语言和构建号。第二项必须等第一项返回，再在 cli 项目副本中创建一份 外部版本.md，只写入第一项得到的三项信息。请勿使用 cli 自己的版本。',
    );
    const tasks = filter('assignment');
    assert.equal(tasks.length, 2);
    assert.deepEqual(new Set(tasks.map(t => t.payload.root)), new Set([cli, ui]));
    if (!report) assert.deepEqual(tasks[1].payload.depends, [tasks[0].id]);
    for (const task of tasks) {
      if (task.state === 'blocked')
        await until(
          () => app.db.job(task.id).state !== 'blocked' || app.db.job(task.id).payload.obstacle,
          'dependency',
        );
      await approve(app.db.job(task.id));
    }
    await finish();
    for (const item of filter('assignment')) {
      assert.equal(item.state, 'done', item.note);
      const receipt = item.payload.workerReceipt;
      assert.equal(receipt.executor, 'ZCode CLI');
      assert.equal(receipt.exitCode, 0);
      assert.ok(receipt.modelCalls > 0);
    }
    if (report) {
      const result = filter('report').at(-1);
      assert.equal(result.state, 'done', result.note);
      assert.ok(result.payload.review.pass);
      for (const part of ['蓝鲸组件', '白鹭组件', '378', '629']) assert.ok(result.note.includes(part), part);
      console.log('PASS two real ZCode reads, combined text report and independent evidence review');
    } else {
      const row = app.db.get('SELECT * FROM files WHERE job=?', tasks[1].id);
      const content = (await verifiedFile(row)).toString();
      for (const part of ['白鹭', 'Kotlin', '629']) assert.ok(content.includes(part), part);
      assert.doesNotMatch(content, /蓝鲸|378|Rust/);
      assert.ok(!('sourceItems' in app.db.job(tasks[1].id).payload));
      console.log(
        'PASS verified handoff to a second project, no cross-project version mix or saved source excerpts',
      );
    }
  }
  if (kind === 'projects' || kind === 'all') {
    folder = ui;
    await app.act({ action: 'connect', additional: true });
    assert.equal(app.snapshot().projects.length, 2);
    await app.act({
      action: 'saveLine',
      name: '发行盘点',
      goal: '对比两端的交付',
      context: '按组件列出，给出证据。',
      projects: [1, 2],
    });
    const line = app.snapshot().pinned;
    await send(
      '让 ZCode 分两项并行只读检查 cli 和 ui 项目各自的 README.md，各自找出组件名称、开发语言和构建号。拿到两项真实结果之后再把这两个组件汇总成一个 Excel 表格，共三列，列出组件、语言、构建号。',
    );
    const tasks = filter('assignment').filter(x => x.payload.line === line);
    console.log(
      'projects',
      tasks.map(j => [j.title, j.payload.project, j.state]),
    );
    assert.equal(tasks.length, 2);
    assert.deepEqual(new Set(tasks.map(t => t.payload.root)), new Set([cli, ui]));
    assert.equal(filter('compose').at(-1)?.state, 'blocked');
    for (const j of tasks) await approve(j);
    await finish();
    for (const j of tasks) assert.equal(app.db.job(j.id).state, 'done', app.db.job(j.id).note);
    const c = filter('compose').at(-1);
    assert.equal(c.state, 'done', c.note);
    const f = app.db.get('SELECT * FROM files WHERE job=?', c.id);
    const doc = await verifiedFile(f);
    assert.equal(f.title.endsWith('.xlsx'), true);
    for (const part of ['Rust', 'Kotlin', '378', '629', '蓝鲸组件', '白鹭组件'])
      assert.ok(doc.includes(Buffer.from(part)), part);
    await app.close();
    app = new Assistant(config);
    const details = await app.act({ action: 'lineDetail', id: line });
    assert.equal(details.files[0].id, f.id);
    console.log('PASS two projects -> wait for both approved outputs -> XLSX on disk -> restart');
  }
  if (kind === 'schedule' || kind === 'all') {
    if (kind === 'all') await app.act({ action: 'pin', id: '' });
    else
      await app.act({
        action: 'saveLine',
        name: '发行盘点',
        goal: '对比两端的交付',
        context: '按组件列出，给出证据。',
        projects: [1],
      });
    await send(
      '请每天早上八点定时让 ZCode 阅读 cli 项目的 README.md 生成一份 进度日报.md，内容只需列出最新组件、开发语言和构建号，请勿改动原项目。',
    );
    const j = filter('routine').at(-1);
    assert.ok(j && j.payload.repeat === 'daily' && j.payload.mode === 'produce');
    assert.equal(new Date(j.payload.at).getHours(), 8);
    assert.ok(j.payload.at > now && j.payload.at <= now + 86400000);
    assert.match(j.payload.approval, /返工/);
    await approve(j);
    await finish();
    await app.close();
    now = j.payload.at + 200;
    await writeFile(join(cli, 'README.md'), '蓝鲸组件使用 Rust 编写。当前构建号 4851。');
    app = new Assistant(config);
    app.kick();
    await until(() => filter('assignment').some(x => x.payload.origin === j.id), 'recurring dispatch');
    await finish();
    const issued = filter('assignment').filter(x => x.payload.origin === j.id);
    assert.equal(issued.length, 1);
    assert.equal(issued[0].state, 'done', issued[0].note);
    const f = app.db.get('SELECT * FROM files WHERE job=?', issued[0].id);
    const report = (await verifiedFile(f)).toString();
    for (const term of [/蓝鲸/, /Rust/, /4851/]) assert.match(report, term);
    assert.doesNotMatch(report, /\|\s*(证据|来源|依据)\s*\|/);
    assert.equal(issued[0].payload.repairLimit, j.payload.repairLimit);
    assert.equal(issued[0].payload.scheduledRun.run, 1);
    assert.match(issued[0].payload.scheduledRun.dueLocal, /08:00$/);
    assert.match(issued[0].payload.scheduledRun.nextLocal, /08:00$/);
    assert.notEqual(issued[0].payload.scheduledRun.dueLocal, issued[0].payload.scheduledRun.nextLocal);
    assert.ok(app.db.job(j.id).payload.at > now);
    console.log('PASS scheduled project wake after restart reads new contents, no duplication');
  }
} finally {
  await app.close();
}
