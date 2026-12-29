import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensure, InputError } from '../shared/spec.mjs';

const run = promisify(execFile);
// The shipped host contains the verified source in its ASAR. Unit tests
// compile the same file directly from the repository.
const source = fileURLToPath(new URL('../native/Control.cs', import.meta.url));
const digest = async file =>
  createHash('sha256')
    .update(await readFile(file))
    .digest('hex');
const encode = value => Buffer.from(value).toString('base64');
const decode = value =>
  Buffer.from(value, 'base64')
    .toString('utf8')
    .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
    .slice(0, 160);
const noControl = '未能选取。请指向有名称的普通 Windows 文本框，或「预览」「查找」「下一页」等浏览按钮。';
const unavailable =
  '本机控件助手不可用。请检查 Windows 上的 .NET Framework 3.5 或 4.x 和 UI Automation 组件。';

function environment() {
  const env = {};
  for (const key of [
    'SystemRoot',
    'WINDIR',
    'TEMP',
    'TMP',
    'SystemDrive',
    'USERPROFILE',
    'APPDATA',
    'LOCALAPPDATA',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramW6432',
    'CommonProgramFiles',
  ]) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.PATH = join(process.env.SystemRoot, 'System32') + ';' + process.env.SystemRoot;
  return env;
}

// Prefer the 4.x toolchain, fall back to the .NET 3.5 toolchain. Some
// machines have UIA reference assemblies only in the .NET 3.0 GAC.
export async function toolchain(version, input = source) {
  const win = process.env.SystemRoot;
  const root = join(win, 'Microsoft.NET', 'Framework');
  const csc = join(root, version, 'csc.exe');
  await access(csc);
  const dlls = ['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'];
  const locations =
    version === 'v3.5'
      ? [
          key => join(root, 'v3.0', 'WPF', key + '.dll'),
          key => join(win, 'assembly', 'GAC_MSIL', key, '3.0.0.0__31bf3856ad364e35', key + '.dll'),
        ]
      : [key => join(root, version, 'WPF', key + '.dll')];
  for (const locate of locations) {
    const references = dlls.map(locate);
    try {
      await Promise.all(references.map(file => access(file)));
    } catch {
      continue;
    }
    return {
      csc,
      args: [
        '/nologo',
        '/noconfig',
        '/target:exe',
        '/optimize+',
        '/codepage:65001',
        '/reference:System.dll',
        '/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll',
        ...references.map(f => '/reference:' + f),
        input,
      ],
    };
  }
  throw new InputError(unavailable);
}

async function compile() {
  const dir = await mkdtemp(join(tmpdir(), 'galama-'));
  const exe = join(dir, 'GalamaDesktop.exe');
  try {
    const input = import.meta.galamaControl ? join(dir, 'Control.cs') : source;
    if (import.meta.galamaControl) await writeFile(input, import.meta.galamaControl, { flag: 'wx' });
    for (const version of ['v4.0.30319', 'v3.5']) {
      try {
        const { csc, args } = await toolchain(version, input);
        await run(csc, ['/out:' + exe, ...args], {
          cwd: dir,
          env: environment(),
          windowsHide: true,
          timeout: 12000,
          maxBuffer: 65536,
        });
        return { dir, exe, hash: await digest(exe) };
      } catch {
        /* Try the other installed compiler. */
      }
    }
    throw new InputError(unavailable);
  } catch (e) {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    throw e;
  }
}

function exchange(exe, signal, mode = 'pick') {
  const proc = spawn(exe, [mode], {
    cwd: dirname(exe),
    windowsHide: true,
    shell: false,
    env: environment(),
    stdio: ['pipe', 'pipe', 'ignore'],
    timeout: mode === 'pick' ? 135000 : 185000,
  });
  const stop = () => {
    if (proc.exitCode === null && !proc.killed) proc.kill();
  };
  const reader = createInterface({ input: proc.stdout, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  signal?.addEventListener('abort', stop, { once: true });
  proc.once('close', () => signal?.removeEventListener('abort', stop));
  proc.once('error', () => reader.close());
  proc.stdin.on('error', stop);
  return {
    stop,
    write: line => proc.stdin.write(line + '\n'),
    send: line => proc.stdin.end(line + '\n'),
    async read(timeout, message) {
      const alarm = setTimeout(stop, timeout);
      try {
        const item = await lines.next();
        ensure(!item.done && item.value.length < 8192 && item.value !== 'REJECTED', message);
        return item.value;
      } finally {
        clearTimeout(alarm);
      }
    },
  };
}

export class Native {
  available = process.platform === 'win32';

  async prepare() {
    ensure(this.available, unavailable);
    this.build ??= compile();
    let artifact;
    try {
      artifact = await this.build;
    } catch {
      this.build = null;
      throw new InputError(unavailable);
    }
    ensure(!this.closed && (await digest(artifact.exe)) === artifact.hash, '本地助手已改变，请重启 ZCode');
    return artifact.exe;
  }

  async check() {
    const exe = await this.prepare();
    await run(exe, ['check'], { cwd: dirname(exe), windowsHide: true, env: environment(), timeout: 10000 });
  }

  async pick(signal, ready) {
    const exe = await this.prepare();
    ensure(!signal.aborted, '已取消');
    const pipe = exchange(exe, signal);
    try {
      ensure((await pipe.read(8000, unavailable)) === 'COUNTDOWN', unavailable);
      ready(5000);
      const [kind, app, title, name, replacing] = (await pipe.read(12000, noControl)).split('|');
      ensure(['fill', 'click'].includes(kind) && name && app && title, noControl);
      const target = {
        kind,
        app: decode(app),
        title: decode(title),
        name: decode(name),
        replacing: replacing === '1',
      };
      return {
        target,
        dispose: pipe.stop,
        async perform(action, body) {
          ensure(action === kind && !signal.aborted, '控件已失效');
          const failure = '控件已改变、超时或未能回读。请核对原窗口，不会自动重试。';
          pipe.send(action + '|' + encode(body));
          ensure((await pipe.read(8000, failure)) === 'OK', failure);
        },
      };
    } catch (e) {
      pipe.stop();
      throw e;
    }
  }

  async session(mode, signal, progress) {
    ensure(mode === 'notepad' || mode === 'window', '只支持新建记事本或用户指定的本地窗口。');
    signal.throwIfAborted();
    progress('正在准备 Windows 辅助功能');
    const exe = await this.prepare();
    signal.throwIfAborted();
    const pipe = exchange(exe, signal, mode);
    const fail = '窗口已变化、不可用或拒绝了操作。请核对实际窗口，未自动重试。';
    let view;
    async function receive(timeout, message) {
      const line = await pipe.read(timeout, message);
      signal.throwIfAborted();
      ensure(line !== 'UNCHANGED', '按钮已调用一次，但没有观察到界面变化。请核对窗口，未重复点击。');
      ensure(line !== 'CANCELLED', '已取消窗口许可，未执行操作。');
      const [tag, ...rows] = line.split('|');
      ensure(tag === 'READY' && rows.length <= 24, message);
      const choices = rows.map(row => {
        const [kind, name] = row.split(':');
        ensure(
          (mode === 'notepad' ? kind === 'write' : ['fill', 'click', 'tab'].includes(kind)) && name,
          message,
        );
        return { kind, label: decode(name) };
      });
      view = { choices };
    }
    try {
      if (mode === 'window') {
        ensure((await pipe.read(8000, unavailable)) === 'COUNTDOWN', unavailable);
        progress('请在 5 秒内把鼠标移到目标窗口，随后核对本机许可提示。');
        await receive(
          77000,
          '没有选到可操作的普通窗口，或确认超时。仅支持有名称的空白输入框、常用标签页和浏览按钮。',
        );
      } else {
        progress('正在启动新的记事本，检查是否为空白文档');
        await receive(16000, '无法确认这个记事本是本次新建的空白文档，未写入。请手动检查。');
      }
      return {
        observe: () => view,
        async perform(choice, value) {
          signal.throwIfAborted();
          const index = view.choices.indexOf(choice);
          ensure(index >= 0, fail);
          view = null;
          pipe.write(String(index) + '|' + encode(value));
          await receive(9500, fail);
          if (mode === 'notepad')
            return '已在新记事本中写入 ' + [...value].length + ' 个字符并逐字回读一致，尚未保存。';
          if (choice.kind === 'tab') return '已切换到「' + choice.label + '」标签页并核对选中状态。';
          return choice.kind === 'fill'
            ? '已填写「' + choice.label + '」，回读一致。'
            : '已点击「' + choice.label + '」，观察到窗口内容变化。';
        },
        dispose: pipe.stop,
      };
    } catch (e) {
      pipe.stop();
      throw e;
    }
  }

  async dispose() {
    this.closed = true;
    const artifact = await this.build?.catch(() => null);
    if (artifact) await rm(artifact.dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
