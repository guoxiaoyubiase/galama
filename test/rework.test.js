import { startReview, receiveReview, takeReview, recheck } from '../desktop/host/verdict.mjs';
import { columnIssue } from '../desktop/host/documents.mjs';
import { Luna, validatePlan } from '../desktop/host/luna.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { runAssignment } from '../desktop/host/rework.mjs';
import { runBuild, runChild, testManifest } from '../desktop/host/build.mjs';
import { scan, verifiedFile } from '../desktop/host/files.mjs';
import { digest, sensitive } from '../desktop/shared/content.mjs';
import { Store } from '../desktop/host/store.mjs';
import {
  instruction,
  incompleteReason,
  originalProof,
  runDirectory,
  prepareWorkspace,
} from '../desktop/host/zcode.mjs';

test('digit-heavy task IDs do not trip the credential check on absolute CLI paths', () => {
  const id = '70128848-4075-4184-8735-41547061ad30';
  const dir = process.cwd();
  assert.ok(sensitive('/runs/' + id + '/work'));
  const base = runDirectory(dir, id);
  assert.ok(basename(base).length <= 14);
  assert.notEqual(base, runDirectory(dir, id.slice(0, -1) + '1'));
  assert.throws(() => runDirectory(dir, '../' + id.slice(3)));
  const scratch = join(base, 'work');
  const workspace = { scratch, files: new Map([['README.md', {}]]) };
  const job = { mode: 'inspect', prompt: '检查 README.md' };
  assert.equal(sensitive(instruction(job, null, null, workspace)), false);
  for (const prompt of ['口令=placeholder', '1234-5678-9012-3456']) {
    assert.ok(sensitive(instruction({ ...job, prompt }, null, null, workspace)));
  }
});

test('the selected project is the current directory; incomplete reports give a bounded, checked reason', () => {
  const prompt = instruction({
    root: join(process.cwd(), 'private-parent', 'ui'),
    mode: 'inspect',
    prompt: '查看项目 README.md',
  });
  assert.match(prompt, /"ui" 的根目录副本/);
  assert.match(prompt, /查看项目 README\.md/);
  assert.doesNotMatch(prompt, /private-parent/);
  const scratch = join(process.cwd(), 'test 中文', 'work');
  const expected = join(scratch, 'README.md').replaceAll('\\', '/');
  const launch = instruction(
    {
      root: join(process.cwd(), 'private-parent', 'ui'),
      mode: 'inspect',
      prompt: '只读查看 README.md 与未提供的 note.md，然后汇报。',
    },
    undefined,
    undefined,
    {
      scratch,
      files: new Map([
        ['README.md', {}],
        ['hidden.md', {}],
        ['../note.md', {}],
      ]),
    },
  );
  const spec = JSON.parse(launch.split('\n').at(-1));
  assert.deepEqual(spec.workspace, { directory: scratch.replaceAll('\\', '/'), known: [expected] });
  assert.match(launch, /绝对路径/);
  assert.doesNotMatch(launch, /private-parent|hidden\.md/);
  const output = { file: '笔记.md', kind: 'file_exists' };
  const job = {
    prompt: '按原文新建笔记.md',
    mode: 'produce',
    checks: [output, output, { ...output, file: '其他.md' }],
  };
  const specFor = task =>
    JSON.parse(instruction(task, null, null, { scratch, files: new Map() }).split('\n').at(-1));
  assert.deepEqual(specFor(job).workspace.targets, [join(scratch, output.file).replaceAll('\\', '/')]);
  assert.equal(specFor({ ...job, mode: 'inspect' }).workspace.targets, undefined);
  assert.throws(() => specFor({ ...job, checks: [{ ...output, file: '../笔记.md' }] }));
  const long = instruction({ root: process.cwd(), prompt: '检查两个组件', context: '示例"'.repeat(10000) });
  assert.match(long, /检查两个组件/);
  assert.match(long, /已省略/);
  assert.ok(long.length < 28000);
  const report = { complete: false, summary: '缺少 README.md。', files: [] };
  assert.match(incompleteReason(report), /缺少 README\.md/);
  assert.doesNotMatch(incompleteReason({ ...report, summary: 'token=placeholder' }), /placeholder/);
  assert.doesNotMatch(incompleteReason({ ...report, complete: true }), /README/);
  assert.ok(incompleteReason({ ...report, summary: '字'.repeat(500) }).length < 480);
});

const exe = process.env.GALAMA_TEST_RUNTIME
  ? join(process.env.GALAMA_TEST_RUNTIME, process.env.GALAMA_TEST_EXE || 'ZCode-Win7.exe')
  : process.execPath;

test('the CLI can only write its own logs and an approved edit copy', async t => {
  const parent = await realpath(process.env.GALAMA_TEST_DIR || tmpdir());
  const dir = await mkdtemp(join(parent, 'galama-path-'));
  t.after(async () => {
    assert.equal(await realpath(dir), dir);
    assert.ok(dirname(dir) === parent && basename(dir).startsWith('galama-path-'));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const bundle = join(dir, 'runtime');
  await mkdir(join(bundle, 'glm'), { recursive: true });
  const original = join(dir, 'original.txt');
  await writeFile(original, 'unchanged');
  const neighbor = join(dir, 'similar');
  await mkdir(neighbor);
  for (const mode of ['inspect', 'produce']) {
    const base = join(dir, '工作 区 ' + mode);
    await mkdir(base);
    const { scratch, user, flags } = await prepareWorkspace(base, bundle, mode);
    const copy = join(scratch, '副本.txt');
    await writeFile(copy, 'in');
    const script = [
      'const [mode,copy,log,original,other]=process.argv.slice(1);',
      "const {writeFileSync:write,readFileSync:read}=require('node:fs');",
      "const assert=require('node:assert/strict');",
      "const blocked=fn=>assert.throws(fn,{code:'ERR_ACCESS_DENIED'});",
      "assert.equal(read(copy,'utf8'),'in');write(log,'ok');",
      "blocked(()=>read(original));blocked(()=>write(original,'out'));blocked(()=>write(other,'out'));",
      "if(mode==='mode=inspect') blocked(()=>write(copy,'out'));else write(copy,'out');",
    ].join('\n');
    const log = join(user, 'attempt.txt');
    await runChild(
      exe,
      [...flags, '-e', script, 'mode=' + mode, copy, log, original, join(neighbor, 'stray.txt')],
      {
        cwd: scratch,
        env: { SystemRoot: process.env.SystemRoot, WINDIR: process.env.WINDIR, ELECTRON_RUN_AS_NODE: '1' },
        signal: AbortSignal.timeout(15000),
      },
    );
    assert.equal(await readFile(original, 'utf8'), 'unchanged');
    assert.equal(await readFile(copy, 'utf8'), mode === 'inspect' ? 'in' : 'out');
    assert.equal(await readFile(log, 'utf8'), 'ok');
    await assert.rejects(readFile(join(neighbor, 'stray.txt')), { code: 'ENOENT' });
  }
});

async function setup(t, options = {}) {
  const parent = await realpath(process.env.GALAMA_TEST_DIR || tmpdir());
  const dir = await mkdtemp(join(parent, 'galama-rework-'));
  const root = join(dir, 'project');
  await mkdir(root);
  await writeFile(join(root, 'sum.cjs'), 'module.exports = (x,y) => x - y;');
  await writeFile(
    join(root, 'sum.test.cjs'),
    "require('node:test')('sum',()=>require('node:assert/strict').equal(require('./sum.cjs')(2,3),5));",
  );
  const db = new Store(join(dir, 'local'));
  t.after(async () => {
    db.close();
    assert.equal(await realpath(dir), dir);
    assert.ok(dirname(dir) === parent && basename(dir).startsWith('galama-rework-'));
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  });
  const space = db.pref('current');
  db.run('UPDATE spaces SET root=? WHERE id=?', root, space);
  const job = db.create(space, 'assignment', '修复加法', 'running', {
    root,
    workerModel: 'gpt-6-luna',
    needsApproval: true,
    approved: true,
    repairLimit: 1,
    mode: 'produce',
    verify: 'node-test',
    prompt: '修复求和函数',
    checks: [],
    ...options,
  });
  const calls = [],
    alerts = [];
  const ac = new AbortController();
  const engine = {
    db,
    signal: () => {},
    alert: j => alerts.push(j.id),
    luna: { judge: async (_p, result) => ({ pass: true, note: '已核对 ' + result.files[0].relative }) },
    // Only the paid/model-facing component is replaced. Each test actually
    // copies a project, runs the Node executable and records files in SQLite.
    worker: {
      async run(j, signal, progress, prior, repair) {
        calls.push({ j, prior, repair });
        progress('准备副本');
        const cwd = join(dir, 'attempt-' + calls.length);
        await mkdir(cwd);
        const original = await scan(root, cwd, signal);
        const files = repair?.files || prior;
        const path = join(cwd, 'sum.cjs');
        if (files.length) await writeFile(path, await verifiedFile(files[0]));
        const body =
          calls.length === 1 ? 'module.exports = (x,y) => x * y;' : 'module.exports = (x,y) => x + y;';
        await writeFile(path, body);
        const build = await runBuild({
          payload: j.payload,
          exe,
          scratch: cwd,
          dir: cwd + '-build',
          files: (await scan(cwd)).files,
          originals: testManifest(original.files),
          signal,
        });
        return {
          build,
          summary: '已修正',
          eligible: !build || build.passed,
          repairable: true,
          results: [],
          baseline: 'v1',
          files: [
            {
              relative: 'sum.cjs',
              project: root,
              root: cwd,
              path,
              digest: digest(body),
              size: Buffer.byteLength(body),
              base: original.files.get('sum.cjs').digest,
            },
          ],
          use: { calls: 1, tokens: 10 },
          delta: {},
          evidenceFiles: [{ afterReadFromDisk: body }],
          sources: [],
          limitation: build && !build.passed ? build.summary : '',
        };
      },
    },
  };
  const run = (j = job) => runAssignment(engine, j, ac.signal);
  const latest = () => db.job(job.id);
  return { engine, db, root, space, latest, ac, calls, alerts, job, run };
}

test('failed real Node tests feed a bounded repair, independent review and one final staged delivery', async t => {
  const { engine, db, root, job, run, latest, calls, alerts } = await setup(t);
  let judged = 0;
  engine.luna.judge = async (p, r) => {
    judged++;
    assert.ok(r.build.passed);
    assert.equal(r.earlierRounds.length, 1);
    assert.equal(r.earlierRounds[0].build.passed, false);
    assert.match(r.earlierRounds[0].build.output, /not ok .*sum/);
    assert.match(r.earlierRounds[0].verifiedDeliverables[0].afterReadFromDisk, /x \* y/);
    assert.match(r.evidenceFiles[0].afterReadFromDisk, /x \+ y/);
    assert.equal(p.context, '来自前序任务的证据');
    return { pass: true, note: '结果通过。' };
  };
  await run({ ...job, payload: { ...job.payload, context: '来自前序任务的证据' } });
  assert.equal(latest().state, 'done');
  assert.equal(calls.length, 2);
  assert.equal(judged, 1);
  assert.equal(calls[1].j.payload.context, '来自前序任务的证据');
  assert.match(calls[1].repair.issues.diagnostics, /not ok .*sum/);
  assert.equal(calls[1].repair.baseline, 'v1');
  assert.deepEqual(
    latest().payload.attempts.map(r => r.passed),
    [false, true],
  );
  assert.equal(latest().payload.checkpoint, undefined);
  assert.ok(!JSON.stringify(latest().payload).includes('afterReadFromDisk'));
  assert.deepEqual(alerts, [job.id]);
  const rows = db.all('SELECT * FROM files WHERE job=?', job.id);
  assert.equal(rows.length, 1);
  assert.match((await verifiedFile(rows[0])).toString(), /x \+ y/);
  assert.match(await readFile(join(root, 'sum.cjs'), 'utf8'), /x - y/);
});

test('receipt checks the real original before approval including a newly occupied path', async t => {
  const { root, ac } = await setup(t);
  const files = [
    { relative: 'sum.cjs', base: digest(await readFile(join(root, 'sum.cjs'))) },
    { relative: 'new.txt', base: null },
  ];
  const proof = () => originalProof(root, files, ac.signal);
  assert.deepEqual((await proof()).originalPathsVerifiedUnchanged, ['sum.cjs', 'new.txt']);
  await writeFile(join(root, 'new.txt'), '我的改动');
  assert.equal((await proof()).changedOriginal, 'new.txt');
  await writeFile(join(root, 'sum.cjs'), 'changed');
  assert.equal((await proof()).changedOriginal, 'sum.cjs');
  ac.abort();
  await assert.rejects(proof(), { name: 'AbortError' });
});

test('review rejection alone permits bounded rework, but three failures stay visible as attention', async t => {
  const { engine, run, latest, calls } = await setup(t, { verify: '', repairLimit: 2 });
  engine.luna.judge = async () => ({ pass: false, note: '还需要核对原需求。' });
  await run();
  assert.equal(latest().state, 'attention');
  assert.equal(calls.length, 3);
  assert.equal(latest().payload.attempts.length, 3);
  assert.equal(calls[1].repair.issues.problem, '还需要核对原需求。');
  assert.equal(calls[2].repair.round, 3);
});

test('a lost review does not spend the rework budget or turn a failure into success', async t => {
  const { engine, run, latest, calls } = await setup(t, { verify: '' });
  engine.luna.judge = async () => {
    throw new Error('offline');
  };
  await run();
  assert.equal(calls.length, 1);
  assert.equal(latest().state, 'attention');
  assert.match(latest().note, /复核未能完成/);
});

test('cancel during checking keeps only the checked checkpoint for explicitly re-approved successor', async t => {
  const { engine, db, job, space, run, ac, latest, calls } = await setup(t, { verify: '' });
  engine.luna.judge = async () => {
    db.change(latest(), 'paused', '已暂停');
    ac.abort();
    return { pass: false, note: '返工' };
  };
  await assert.rejects(run(), { name: 'AbortError' });
  const paused = latest();
  assert.equal(paused.state, 'paused');
  assert.equal(calls.length, 1);
  assert.equal(paused.payload.checkpoint.files.length, 1);
  assert.equal(db.all('SELECT * FROM files').length, 0);
  const successor = db.create(space, 'assignment', '接续', 'running', {
    ...job.payload,
    approved: false,
    previous: job.id,
  });
  await assert.rejects(runAssignment(engine, successor, new AbortController().signal), /确认/);
  assert.equal(calls.length, 1);
  const next = db.change(successor, 'running', '重新确认', { ...successor.payload, approved: true });
  engine.luna.judge = async () => ({ pass: true, note: '已核对' });
  await runAssignment(engine, next, new AbortController().signal);
  assert.equal(db.job(next.id).state, 'done');
  assert.deepEqual(
    calls[1].prior.map(f => f.path),
    paused.payload.checkpoint.files.map(f => f.path),
  );
});

test('disconnecting the project before rework prevents new execution and stale completion', async t => {
  const { engine, db, space, run, calls, alerts } = await setup(t, { verify: '' });
  engine.luna.judge = async () => {
    db.run('UPDATE spaces SET root=NULL WHERE id=?', space);
    return { pass: false, note: '需要补充' };
  };
  await assert.rejects(run(), /断开/);
  assert.equal(calls.length, 1);
  assert.equal(alerts.length, 0);
});

test('review evidence resolves only to authenticated nonblank line ranges in this snapshot', async () => {
  let evidence, seen;
  const luna = new Luna('local-test', {
    transport: async (_url, init) => {
      const request = JSON.parse(init.body);
      seen = JSON.parse(request.input).referenceDocuments;
      const text = JSON.stringify({ evidence, pass: true, note: '已核实构建号。' });
      return Response.json({
        model: request.model,
        status: 'completed',
        output: [{ role: 'assistant', type: 'message', content: [{ type: 'output_text', text }] }],
      });
    },
  });
  const source = '文档\r\n\r\n构建号 378\r\n';
  const judge = async (spans, hashVerified = true) => {
    evidence = spans;
    return luna.judge(
      { mode: 'inspect', prompt: '查构建号' },
      { summary: '378', sources: [{ file: 'README.md', source, hashVerified }], use: {} },
    );
  };
  const valid = { document: 1, first: 3, last: 3, values: ['378'] };
  const verified = await judge([valid]);
  assert.equal(verified.pass, true);
  assert.deepEqual(verified.references, [{ file: 'README.md', first: 3, last: 3 }]);
  assert.equal(seen[0].source, '1 | 文档\n3 | 构建号 378');
  for (const span of [
    { first: 0 },
    { document: 0 },
    { first: 4 },
    { first: 1.5 },
    { last: 5 },
    { first: 2, last: 2 },
    { values: ['78'] },
    { values: ['00378'] },
    { values: ['构建号'] },
    { document: 'other.md' },
    { document: 2 },
  ]) {
    assert.equal((await judge([{ ...valid, ...span }])).pass, false);
  }
  assert.equal((await judge([])).pass, false);
  assert.equal((await judge([valid], false)).pass, false);
});

test('a narrow request wins over the workline brief, with explicit fields only', () => {
  const goal = '只列组件、语言和编号。';
  const fields = ['组件', '语言', '编号'];
  const parse = onlyFields =>
    validatePlan(
      JSON.stringify({
        reply: '好',
        remember: [],
        steps: [
          {
            kind: 'routine',
            title: '更新',
            request: goal,
            mode: 'produce',
            repeat: 'daily',
            when: '08:00',
            onlyFields,
          },
        ],
      }),
      goal,
    ).steps[0].onlyFields;
  assert.deepEqual(parse(fields), fields);
  assert.equal(parse([...fields, '依据']), undefined);
  const file = {
    path: '进度.md',
    afterReadFromDisk: '|组件|语言|编号|依据|\n|:---|--|---:|--|\n|A|Go|2|手册|',
  };
  assert.match(columnIssue(fields, [file]), /实际有 4 列/);
  assert.equal(columnIssue(fields, [{ ...file, beforeFromSnapshot: '原始表格' }]), undefined);
  assert.equal(
    columnIssue(fields, [{ ...file, afterReadFromDisk: '~~~\n' + file.afterReadFromDisk + '\n~~~' }]),
    undefined,
  );
  assert.equal(
    columnIssue(fields, [{ ...file, afterReadFromDisk: '组件|语言|编号\n:-|--|-:\nA\\|B|Go|2' }]),
    undefined,
  );
  assert.match(
    columnIssue(fields, [{ path: 'report.tsv', afterReadFromDisk: '组件\t语言\t编号\t说明\n' }]),
    /实际有 4 列/,
  );
});

test('an extra column in a verified Markdown file rejects approval and triggers the same repair budget', async t => {
  const { engine, run, calls, latest } = await setup(t, { verify: '', onlyFields: ['组件', '语言', '编号'] });
  const worker = engine.worker.run;
  engine.worker.run = async (...args) => {
    const result = await worker(...args);
    const f = result.files[0];
    const body =
      calls.length === 1
        ? '组件|语言|编号|来源\n---|---|---|---\nA|Go|3|手册'
        : '组件|语言|编号\n---|---|---\nA|Go|3';
    f.relative = '表.md';
    f.path = join(f.root, f.relative);
    f.base = null;
    await writeFile(f.path, body);
    f.size = Buffer.byteLength(body);
    f.digest = digest(body);
    result.evidenceFiles = [{ path: f.relative, afterReadFromDisk: await readFile(f.path, 'utf8') }];
    return result;
  };
  await run();
  assert.equal(calls.length, 2);
  assert.match(calls[1].repair.issues.problem, /实际有 4 列/);
  assert.equal(latest().state, 'done');
});

test('a reviewer verdict must belong to the live report, arrive once and be claimed before conclusion', () => {
  const job = { id: 'assignment', payload: {} };
  const result = { summary: '交付', sources: [], files: [{ relative: 'a.md', digest: 'abc' }] };
  const active = startReview(job, result, 1, 55);
  assert.throws(() => takeReview(active, 'owner', 56));
  const recorded = receiveReview(active, active.reviewTask, 'pass', 'verifier', 57);
  assert.throws(() => receiveReview(recorded, active.reviewTask, 'pass', 'verifier', 58));
  assert.throws(() => receiveReview(recorded, active.reviewTask, 'fail', 'verifier', 58));
  const taken = takeReview(recorded, 'owner', 59);
  assert.throws(() => takeReview(taken, 'owner', 60));
  const next = startReview({ ...job, payload: { gate: taken } }, result, 2, 61);
  assert.equal(next.verdict, undefined);
  assert.equal(next.verdictClaim, undefined);
  assert.throws(() => receiveReview(next, active.reviewTask, 'pass', 'verifier', 62));
  assert.throws(() => receiveReview(next, { ...next.reviewTask, reportKey: 'old' }, 'pass', 'verifier', 63));
  assert.throws(() => receiveReview(next, next.reviewTask, 'success', 'verifier', 64));
});
test('a changed delivery cannot receive a passing verdict while a model is still checking it', async t => {
  const { run, latest, engine, calls } = await setup(t, { verify: '' });
  engine.luna.judge = async (_p, result) => {
    await writeFile(result.files[0].path, 'changed during the review');
    return { pass: true, note: '通过' };
  };
  await run();
  const j = latest();
  assert.equal(j.state, 'attention');
  assert.equal(j.payload.gate.verdict.outcome, 'fail');
  assert.equal(j.payload.gate.verdict.source, 'runtime');
  assert.match(j.note, /复核期间文件发生变化/);
  assert.equal(calls.length, 1);
  assert.equal(j.payload.reviewInput, undefined);
});
test('rechecking cannot consume a replaced file, restart a worker or charge twice for its work', async t => {
  const { run, latest, db, engine, calls } = await setup(t, { verify: '' });
  const judge = engine.luna.judge;
  engine.luna.judge = async () => {
    throw Error('offline');
  };
  await run();
  const pending = latest();
  assert.equal(pending.payload.gate.verdict.outcome, 'partial');
  const row = db.get('SELECT * FROM files WHERE job=?', pending.id);
  assert.equal((await recheck(engine, pending, new AbortController().signal)).existing, true);
  await writeFile(row.path, 'a replacement');
  await assert.rejects(recheck(engine, pending, new AbortController().signal), /改变/);
  await writeFile(row.path, 'module.exports = (x,y) => x * y;');
  engine.luna.judge = judge;
  const requeued = db.change(pending, 'running', '复核', { ...pending.payload, reviewOnly: true });
  await run(requeued);
  assert.equal(calls.length, 1);
  assert.equal(latest().state, 'done');
  assert.equal(latest().payload.reviewInput, undefined);
  assert.equal(db.get('SELECT count(*) n FROM files WHERE job=?', pending.id).n, 1);
});

test('a changed reference during an otherwise passing review cannot become new work evidence', async t => {
  const { engine, latest, root, run } = await setup(t, { verify: '' });
  const file = join(root, 'README.md');
  await writeFile(file, 'before');
  const worker = engine.worker.run;
  engine.worker.run = async (...args) => ({
    ...(await worker(...args)),
    sources: [
      {
        file: 'README.md',
        source: 'before',
        projectDigest: digest('before'),
        hashVerified: true,
      },
    ],
  });
  engine.luna.judge = async () => {
    await writeFile(file, 'after');
    return { pass: true, note: '旧文件的内容已核对' };
  };
  await run();
  assert.equal(latest().state, 'attention');
  assert.equal(latest().payload.reads, undefined);
  assert.equal(latest().payload.gate.verdict.outcome, 'fail');
});

test('an explicitly approved reread only retries a rejected report, never an unanswered question or lost verdict', async t => {
  for (const mode of ['reject', 'denied', 'offline', 'question', 'changed', 'exhausted']) {
    const { engine, db, root, latest, run } = await setup(t, {
      mode: 'inspect',
      verify: '',
      repairLimit: mode === 'denied' ? 0 : 1,
      prompt: '只读取 README.md，汇报组件名称。',
    });
    const original = '青石组件使用 PHP。';
    const file = join(root, 'README.md');
    await writeFile(file, original);
    let calls = 0;
    engine.worker.run = async (work, _signal, _progress, _prior, repair) => {
      calls++;
      assert.equal(work.payload.mode, 'inspect');
      if (calls === 2) {
        assert.equal(repair.round, 2);
        assert.deepEqual(repair.files, []);
        assert.match(instruction(work.payload, repair), /权限仍是只读/);
        assert.doesNotMatch(instruction(work.payload, repair), /初稿已经置入/);
      }
      return {
        use: { calls: 1, tokens: 100 },
        results: [],
        files: [],
        eligible: mode !== 'question',
        repairable: true,
        sources: [
          { file: 'README.md', source: original, projectDigest: digest(original), hashVerified: true },
        ],
        baseline: 'v1',
        summary: calls === 1 ? '青石' : '青石组件',
        question: mode === 'question' ? '请指明区域。' : undefined,
        workerReceipt: {
          executor: 'ZCode CLI',
          mode: 'inspect',
          modelCalls: 1,
          model: 'gpt-6-luna',
          exitCode: 0,
        },
        evidenceFiles: [],
        delta: {},
      };
    };
    engine.luna.judge = async () => {
      if (mode === 'offline') throw Error('offline');
      if (mode === 'changed') await writeFile(file, 'new contents');
      return calls === 2 && mode === 'reject'
        ? { pass: true, note: '名称完整' }
        : { pass: false, note: '名称缩写了' };
    };
    await run();
    const row = latest();
    assert.equal(row.state, mode === 'reject' ? 'done' : 'attention', mode);
    assert.equal(calls, ['exhausted', 'reject'].includes(mode) ? 2 : 1, mode);
    assert.equal(row.payload.attempts.length, calls, mode);
    assert.equal(db.get('SELECT count(*) n FROM files').n, 0);
    if (mode !== 'changed') assert.equal(await readFile(file, 'utf8'), original);
  }
});
