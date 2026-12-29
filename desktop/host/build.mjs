import { execFile } from 'node:child_process';
import { access, mkdir } from 'node:fs/promises';
import { join, isAbsolute } from 'node:path';
import { promisify, stripVTControlCharacters } from 'node:util';
import { ensure } from '../shared/spec.mjs';
import { remoteProject } from '../shared/scope.mjs';
import { sensitive } from '../shared/content.mjs';
import { MAX_REVIEW_RETRIES } from '../vendor/minimax/bunny-core.js';

const exec = promisify(execFile);
// Node signals AbortError before the OS has necessarily released the process
// and its handles. The queue must keep its slot and scratch directory until
// close, including on cancellation, timeout and output overflow.
export async function runChild(exe, args, options) {
  options.signal.throwIfAborted();
  const task = exec(exe, args, { ...options, shell: false, windowsHide: true });
  const closed = new Promise(resolve => task.child.once('close', resolve));
  try {
    return await task;
  } finally {
    await closed;
  }
}
const labels = {
  'node-check': 'JavaScript 语法检查',
  'node-test': 'Node 原生测试',
  'csharp-build': 'C# 类库编译',
};
const testFile = /\.test\.(?:js|mjs|cjs)$/i;
const js = /\.(?:js|mjs|cjs)$/i;
const cs = /\.cs$/i;

// Validation at the execution boundary. A model can propose a plan, never
// arguments, a command string, a path to an executable or the approval itself.
export function approvedPlan(p) {
  const id = p.verify ?? '';
  const limit = p.repairLimit ?? 0;
  ensure(typeof id === 'string' && (!id || Object.hasOwn(labels, id)), '本机不支持这项验证。');
  ensure(
    Number.isInteger(limit) && limit >= 0 && limit <= MAX_REVIEW_RETRIES,
    '返工次数必须在 0 至 2 次之间。',
  );
  if (id || limit) {
    if (remoteProject(p.root)) ensure(!id || id === 'node-check', '远程项目只允许在本机副本上检查语法。');
    else ensure(typeof p.root === 'string' && isAbsolute(p.root), '运行验证或自动返工前请先关联项目。');
    ensure(p.needsApproval === true && p.approved === true, '请先确认验证方案与自动返工次数。');
    ensure(
      !limit || p.mode === 'produce' || (p.mode === 'inspect' && !id && !remoteProject(p.root)),
      '只允许在已确认的本地只读任务中复查报告。',
    );
  }
  return { id, limit, label: labels[id] };
}

export function testManifest(files) {
  return new Map(
    [...files].filter(([name]) => testFile.test(name)).map(([name, info]) => [name, info.digest]),
  );
}

function envForBuild(dir) {
  // Never inherit OPENAI_API_KEY, NODE_OPTIONS, PATH, npm config, or the
  // executor's profile. Tests run with the shipped runtime's permission model,
  // which is not an OS sandbox and does not prevent networking on Node 24.
  const env = { CI: '1', NO_COLOR: '1' };
  for (const key of ['SystemRoot', 'WINDIR', 'SystemDrive'])
    if (process.env[key]) env[key] = process.env[key];
  for (const key of ['USERPROFILE', 'HOME', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP']) env[key] = dir;
  return env;
}

function safeOutput(output, root) {
  const text = stripVTControlCharacters(output)
    .replaceAll(root, '.')
    .replaceAll(root.replaceAll('\\', '/'), '.')
    .replace(/[\u202a-\u202e\u2066-\u2069]/g, '')
    .trim();
  if (sensitive(text)) return '输出中可能有凭证，已隐藏。';
  return text.length > 3000 ? text.slice(0, 1850) + '\n…中间省略…\n' + text.slice(-1080) : text;
}

// Tests are opt-in, read-only, and must already exist in the source project.
// Build in a private throwaway folder outside the candidate tree. The compiler
// receives ordinary .cs files directly, never a .csproj, targets or a script.
export async function runBuild({ payload, exe, scratch, dir, files, originals, signal }) {
  const { id, label } = approvedPlan(payload);
  if (!id) return;
  signal.throwIfAborted();
  const started = Date.now();
  const finish = (passed, note, output = '', exitCode = null, retryable = false) => ({
    id,
    label,
    passed,
    summary: label + ' · ' + note,
    output: safeOutput(output, scratch),
    exitCode,
    elapsedMs: Date.now() - started,
    retryable,
  });
  const names = [...files.keys()].filter(name =>
    (id === 'node-test' ? testFile : id === 'node-check' ? js : cs).test(name),
  );
  if (
    id === 'node-test' &&
    (names.length !== originals.size || names.some(name => originals.get(name) !== files.get(name).digest))
  )
    return finish(false, '测试文件与原项目不一致，未执行。');
  if (!names.length)
    return finish(
      false,
      id === 'node-test'
        ? '原项目没有 *.test.js、*.test.mjs 或 *.test.cjs，未执行。'
        : '找不到对应源码，未执行。',
    );
  if (names.length > (id === 'node-check' ? 80 : 200))
    return finish(false, '待查文件过多，请选更小的子项目。');
  await mkdir(dir);
  const env = envForBuild(dir);
  let command = exe;
  let batches;
  const paths = names.map(f => join(scratch, f));
  if (id === 'csharp-build') {
    if (process.platform !== 'win32' || !env.SystemRoot)
      return finish(false, '本机没有 Windows .NET Framework。');
    for (const version of ['v4.0.30319', 'v3.5']) {
      command = join(env.SystemRoot, 'Microsoft.NET', 'Framework', version, 'csc.exe');
      if (
        await access(command).then(
          () => true,
          () => false,
        )
      )
        break;
      command = null;
    }
    if (!command) return finish(false, '未找到 .NET Framework 4.x 或 3.5 的 C# 编译器。');
    batches = [
      [
        '/noconfig',
        '/nologo',
        '/utf8output',
        '/target:library',
        '/reference:System.dll,System.Core.dll,System.Xml.dll',
        '/out:' + join(dir, 'result.dll'),
        ...paths,
      ],
    ];
  } else {
    env.ELECTRON_RUN_AS_NODE = '1';
    const flags = ['--permission', '--allow-fs-read=' + scratch, '--max-old-space-size=192'];
    if (id === 'node-test' && names.some(name => /[*?[\]{}!]/.test(name)))
      return finish(false, '测试文件路径中有通配字符，未执行。');
    batches =
      id === 'node-test'
        ? [
            [
              ...flags,
              '--test',
              '--test-isolation=none',
              '--test-reporter=tap',
              '--test-timeout=15000',
              '--',
              ...names.map(n => './' + n),
            ],
          ]
        : paths.map(path => [...flags, '--check', '--', path]);
  }
  if (batches.some(args => args.join(' ').length + args.length * 2 > 27000))
    return finish(false, '文件路径总长超出系统限制，请选择更小的子项目。');
  let output = '',
    tap = '';
  for (const args of batches) {
    signal.throwIfAborted();
    const timeout = 45000 - (Date.now() - started);
    if (timeout <= 0) return finish(false, '验证超过 45 秒，已停止。');
    try {
      const r = await runChild(command, args, {
        cwd: scratch,
        env,
        timeout,
        signal,
        encoding: 'utf8',
        maxBuffer: 256 * 1024,
      });
      output = r.stdout + '\n' + r.stderr;
      if (id === 'node-test') tap = r.stdout;
    } catch (e) {
      signal.throwIfAborted();
      if (e.killed || e.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER')
        return finish(false, '用时超过 45 秒或输出超过 256 KiB，已停止。');
      if (!Number.isInteger(e.code)) return finish(false, '无法启动验证程序。');
      return finish(false, '失败，退出码 ' + e.code, e.stdout + '\n' + e.stderr, e.code, true);
    }
  }
  signal.throwIfAborted();
  if (id === 'node-test') {
    // A successful process that ran zero tests or only skipped cases is not a pass.
    const summary =
      /# tests (\d+)\s+# suites \d+\s+# pass (\d+)\s+# fail (\d+)\s+# cancelled (\d+)\s+# skipped (\d+)\s+# todo (\d+)\s+# duration_ms [.\d]+\s*$/u.exec(
        tap,
      );
    // Node reports an empty file as a passing subtest named after the
    // file itself. Require at least one named test beyond that fallback.
    const named = [...tap.matchAll(/^# Subtest: (.+)$/gm)].some(
      m => !names.includes(m[1].replaceAll('\\', '/').replace(/^\.\//, '')),
    );
    if (!summary || Number(summary[2]) === 0 || !named)
      return finish(false, '没有可核对的通过记录。', output, 0);
    if (Number(summary[1]) !== Number(summary[2]))
      return finish(false, '部分用例未通过或被跳过。', output, 0);
    return finish(true, summary[2] + ' 项全部通过', output, 0);
  }
  if (
    id === 'csharp-build' &&
    !(await access(join(dir, 'result.dll')).then(
      () => true,
      () => false,
    ))
  )
    return finish(false, '没有找到编译输出。', output, 0);
  return finish(true, names.length + ' 个文件通过', output, 0);
}
