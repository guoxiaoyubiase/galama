import { test } from 'node:test';
import assert from 'node:assert/strict';
import { link, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { relativeFile, taskSpec, workerReply } from '../desktop/shared/spec.mjs';
import { verifyDelivery } from '../desktop/host/review.mjs';

async function project(t) {
  const dir = await mkdtemp(join(tmpdir(), 'galama-review-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const workspacePath = join(dir, '项目 A');
  await mkdir(workspacePath);
  const session = { workspacePath, sourceServerId: 'local' };
  const run = (checks, files, incomplete = false) => verifyDelivery(session, checks, { files, incomplete });
  return { dir, workspacePath, run };
}

const file = '说明.md';
const rules = [
  { kind: 'file_exists', file },
  { kind: 'heading', file, all: ['安装'] },
  { kind: 'contains', file, all: ['Win7', '会话'] },
  { kind: 'not_contains', file, any: ['TODO'] },
];

test('the four vendored Bunny checks run against a user-approved exact relative path', async t => {
  const { workspacePath, run } = await project(t);
  await writeFile(join(workspacePath, file), '## 安装指南\nWin7 下启动会话。');
  const delivery = await run(rules, [file, 'not-requested.md']);
  assert.equal(delivery.status, 'passed');
  assert.equal(delivery.results.length, 4);
  assert.equal(delivery.files[1].verified, false);
  await writeFile(join(workspacePath, file), 'TODO 安装');
  const result = await run(rules, [file]);
  assert.equal(result.status, 'changes');
  assert.deepEqual(
    result.results.map(r => r.passed),
    [true, false, false, false],
  );
  assert.equal((await run(rules, ['elsewhere/' + file])).status, 'review');
});

test('absolute paths, ADS, hidden files, device names and parent traversal rejected', () => {
  for (const path of [
    'C:\\file',
    '/root',
    '\\\\host\\file',
    'C:tmp',
    '../file',
    'ok/../file',
    'ok//file',
    '.env',
    '.git/config',
    'config/.env.local',
    'con',
    'aux.txt',
    'LPT1',
    'NUL.md',
    'NTUSER.DAT',
    'file:stream',
    'auth.pem',
    'id_rsa',
    'data./test',
    'foo~1/secret',
    'key.pfx',
    'a\0b',
  ]) {
    assert.throws(() => relativeFile(path), undefined, path);
  }
  assert.equal(relativeFile('docs\\安装 说明.md'), 'docs/安装 说明.md');
});

test('links, directories, absent files and remote contexts cannot pass as present', async t => {
  const { dir, workspacePath, run } = await project(t);
  const outside = join(dir, 'outside');
  await mkdir(outside);
  await writeFile(join(outside, file), 'text');
  await symlink(outside, join(workspacePath, 'shortcut'), process.platform === 'win32' ? 'junction' : 'dir');
  await link(join(outside, file), join(workspacePath, 'alias.txt'));
  for (const name of ['shortcut/' + file, 'alias.txt', 'not-found.md', 'shortcut']) {
    const result = await run([{ kind: 'file_exists', file: name }], [name]);
    assert.equal(result.status, 'review');
    assert.equal(result.results[0].unchecked, true);
  }
  await writeFile(join(workspacePath, file), 'text');
  const remote = await verifyDelivery({ workspacePath, sourceServerId: 'remote' }, [rules[0]], {
    files: [file],
  });
  assert.equal(remote.status, 'review');
});

test('binary, oversized and incomplete reports do not silently pass text checks', async t => {
  const { workspacePath, run } = await project(t);
  for (const content of [Buffer.from([0, 255, 99]), 'x'.repeat(1024 * 1024 + 1), 'x'.repeat(11000)]) {
    await writeFile(join(workspacePath, file), content);
    const result = await run(rules, [file]);
    assert.equal(result.results[0].passed, true);
    assert.equal(result.results[1].unchecked, true);
    assert.equal(result.status, 'review');
  }
  assert.equal((await run([rules[0]], [file], true)).status, 'review');
  assert.equal((await run([], [file])).status, 'review');
});

test('a malformed text rule never becomes a passing file existence check', () => {
  const good = { title: '说明', prompt: '检查文档', checks: rules };
  for (const check of [
    { kind: 'file_exists', file, heading: ['安装'] },
    { kind: 'file_exists', file, contains: ['版本'] },
    { kind: 'file_exists', file, not_contains: ['TODO'] },
    { kind: 'file_exists', file, all: ['标题'] },
    { kind: 'contains', file, heading: ['安装'] },
    { kind: 'heading', file, all: ['安装'], any: ['测试'] },
    { kind: 'not_contains', file, any: ['TODO'], all: ['草稿'] },
  ]) {
    assert.throws(() => taskSpec({ ...good, checks: [check] }));
  }
});

test('old jobs with repeated existence checks are held for manual review', async t => {
  const { workspacePath, run } = await project(t);
  await writeFile(join(workspacePath, file), '缺少原任务要求的内容');
  const repeated = Array(4).fill(rules[0]);
  assert.throws(() => taskSpec({ title: '核对', prompt: '检查标题', checks: repeated }), /重复/);
  const result = await run(repeated, [file]);
  assert.equal(result.status, 'review');
  assert.deepEqual(
    result.results.map(r => !!r.unchecked),
    [false, true, true, true],
  );
});

test('worker output cannot supply runnable operations or escape the project', () => {
  const report = workerReply(
    JSON.stringify({ complete: true, files: ['../untouched', file], summary: 'foo', action: 'grant' }),
  );
  assert.deepEqual(report, { files: [file], summary: 'foo', incomplete: true });
  assert.equal(workerReply('done').incomplete, true);
});
