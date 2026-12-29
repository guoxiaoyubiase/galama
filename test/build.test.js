import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, dirname, join } from 'node:path';
import { runBuild, approvedPlan, testManifest } from '../desktop/host/build.mjs';
import { scan } from '../desktop/host/files.mjs';

const runtime = process.env.GALAMA_TEST_RUNTIME;
const exe = runtime ? join(runtime, process.env.GALAMA_TEST_EXE || 'ZCode-Win7.exe') : process.execPath;
const payload = { root: process.cwd(), approved: true, needsApproval: true, mode: 'produce', repairLimit: 1 };

async function setup(t, source) {
  const parent = await realpath(process.env.GALAMA_TEST_DIR || tmpdir());
  const root = await mkdtemp(join(parent, 'galama-build-'));
  t.after(async () => {
    assert.equal(await realpath(root), root);
    assert.ok(dirname(root) === parent && basename(root).startsWith('galama-build-'));
    await rm(root, { recursive: true, force: true, maxRetries: 3 });
  });
  const project = join(root, '测试 空格');
  const scratch = join(root, '副本 空格');
  await mkdir(project);
  await mkdir(scratch);
  for (const [file, code] of Object.entries(source)) {
    await mkdir(dirname(join(project, file)), { recursive: true });
    await writeFile(join(project, file), code);
  }
  const originals = testManifest((await scan(project, scratch)).files);
  let count = 0;
  const run = async (verify, signal = new AbortController().signal) =>
    runBuild({
      payload: { ...payload, root: project, verify },
      exe,
      scratch,
      dir: join(root, 'output' + count++),
      signal,
      files: (await scan(scratch)).files,
      originals,
    });
  return { project, scratch, run };
}

test('verification only accepts known plans, linked projects, bounded repairs and explicit approval', () => {
  for (const verify of ['npm-test', 'node --test', 'toString', 'constructor', '__proto__', {}, true])
    assert.throws(() => approvedPlan({ ...payload, verify }));
  for (const v of [
    { root: null },
    { root: 'a' },
    { approved: false },
    { approved: 1 },
    { needsApproval: false },
    { repairLimit: 3 },
    { repairLimit: -1 },
    { repairLimit: '1' },
    { mode: 'inspect' },
  ])
    assert.throws(() => approvedPlan({ ...payload, verify: 'node-test', ...v }));
  assert.deepEqual(approvedPlan({}), { id: '', limit: 0, label: undefined });
  assert.equal(
    approvedPlan({ ...payload, mode: 'inspect', repairLimit: 0, verify: 'node-test' }).id,
    'node-test',
  );
});

test('reads JavaScript syntax with the built-in runtime without executing it', async t => {
  const { run, scratch } = await setup(t, { 'syntax.mjs': 'throw new Error("do not execute")' });
  const ok = await run('node-check');
  assert.ok(ok.passed, JSON.stringify(ok));
  await writeFile(join(scratch, 'syntax.mjs'), 'const = ;');
  const broken = await run('node-check');
  assert.equal(broken.passed, false);
  assert.equal(broken.retryable, true);
  assert.match(broken.output, /SyntaxError/);
  assert.ok(!broken.output.includes(scratch));
});

test('native tests fail, then pass against the repaired copy, ignoring npm hooks and the source project', async t => {
  const { run, scratch, project } = await setup(t, {
    'package.json': JSON.stringify({ scripts: { pretest: 'exit 9', test: 'exit 9' } }),
    'math.cjs': 'module.exports = (a,b) => a-b;',
    '加法.test.cjs': [
      "const test = require('node:test'), assert = require('node:assert/strict');",
      "test('环境', () => {",
      '  assert.equal(process.env.OPENAI_API_KEY, undefined);',
      '  assert.equal(process.env.NODE_OPTIONS, undefined);',
      "  assert.equal(process.permission.has('child'), false);",
      "  assert.equal(process.permission.has('fs.write', process.cwd()), false);",
      '});',
      "test('加法', () => assert.equal(require('./math.cjs')(2,1),3));",
    ].join('\n'),
  });
  const fail = await run('node-test');
  assert.equal(fail.passed, false);
  assert.equal(fail.retryable, true);
  assert.match(fail.output, /not ok .*加法/);
  await writeFile(join(scratch, 'math.cjs'), 'module.exports = (a,b) => a+b;');
  const ok = await run('node-test');
  assert.ok(ok.passed, JSON.stringify(ok));
  assert.match(ok.summary, /2 项/);
  assert.match(await readFile(join(project, 'math.cjs'), 'utf8'), /a-b/);
  await writeFile(join(scratch, '加法.test.cjs'), 'throw Error("cannot rewrite tests");');
  const blocked = await run('node-test');
  assert.equal(blocked.exitCode, null);
  assert.equal(blocked.retryable, false);
  assert.match(blocked.summary, /不一致/);
});

test('ES modules under a subfolder can emit warnings to stderr without corrupting TAP results', async t => {
  const { run } = await setup(t, {
    'tests/health.test.mjs':
      "import test from 'node:test'; console.error('diagnostic'); test('suite',()=>{});",
  });
  const result = await run('node-test');
  assert.ok(result.passed, JSON.stringify(result));
  assert.match(result.output, /diagnostic/);
});

test('empty or newly generated tests, zero assertions and skipped suites never pass', async t => {
  const { run, scratch } = await setup(t, { 'lib.js': '42' });
  const none = await run('node-test');
  assert.equal(none.exitCode, null);
  assert.match(none.summary, /没有/);
  await writeFile(join(scratch, 'fake.test.js'), 'throw Error("not granted")');
  assert.match((await run('node-test')).summary, /不一致/);
  for (const code of ['0;', "require('node:test').skip('skipped',()=>{})"]) {
    const x = await setup(t, { 'skip.test.js': code });
    const result = await x.run('node-test');
    assert.equal(result.passed, false, JSON.stringify(result));
  }
});

test('abort interrupts the real child and a diagnostic containing credentials is withheld', async t => {
  const x = await setup(t, {
    'pending.test.cjs':
      "require('node:test')('pending', () => new Promise(() => {setTimeout(()=>{},30000)}));",
  });
  const c = new AbortController();
  const promise = x.run('node-test', c.signal);
  setTimeout(() => c.abort(), 300);
  await assert.rejects(promise, { name: 'AbortError' });
  const sensitive = await setup(t, { 'x.test.cjs': "throw Error('pass'+'word=placeholder');" });
  const failed = await sensitive.run('node-test');
  assert.equal(failed.passed, false);
  assert.doesNotMatch(failed.output, /placeholder/);
  assert.match(failed.output, /已隐藏/);
});

test(
  'Windows .NET compiles source directly as a library; it does not execute build hooks or output',
  { skip: process.platform !== 'win32' },
  async t => {
    const { run, scratch } = await setup(t, {
      'Sample.cs': 'public class Sample { public const int Answer = 42; }',
      'project.cmd': 'exit 1',
    });
    const ok = await run('csharp-build');
    assert.ok(ok.passed, JSON.stringify(ok));
    await writeFile(join(scratch, 'Sample.cs'), 'public class Sample { public const int Answer = ; }');
    const fail = await run('csharp-build');
    assert.equal(fail.passed, false);
    assert.match(fail.output, /CS\d+/);
  },
);
