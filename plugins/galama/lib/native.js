import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensure, InputError } from './spec.js';

const run = promisify(execFile);
const source = fileURLToPath(new URL('../desktop/Control.cs', import.meta.url));
const diagnostic = fileURLToPath(new URL('../desktop/Diagnostic.cs', import.meta.url));
const digest = async file => createHash('sha256').update(await readFile(file)).digest('hex');
const encode = value => Buffer.from(value).toString('base64');
const decode = value => Buffer.from(value, 'base64').toString('utf8')
  .replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ').slice(0, 160);
const noControl = '未能选取。请指向有名称的普通 Windows 文本框，或「预览」「查找」「下一页」等浏览按钮。';
const unavailable = '本机控件助手不可用。请检查 Windows 上的 .NET Framework 3.5 或 4.x 和 UI Automation 组件。';

function environment() {
  const env = {};
  for (const key of ['SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'SystemDrive', 'USERPROFILE',
    'APPDATA', 'LOCALAPPDATA', 'ProgramFiles', 'ProgramFiles(x86)', 'ProgramW6432', 'CommonProgramFiles']) {
    if (process.env[key]) env[key] = process.env[key];
  }
  env.PATH = join(process.env.SystemRoot, 'System32') + ';' + process.env.SystemRoot;
  return env;
}

// Prefer the 4.x toolchain, fall back to the .NET 3.5 toolchain. Some
// machines have UIA reference assemblies only in the .NET 3.0 GAC.
export async function toolchain(version) {
  const win = process.env.SystemRoot;
  const root = join(win, 'Microsoft.NET', 'Framework');
  const csc = join(root, version, 'csc.exe');
  await access(csc);
  const dlls = ['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'];
  const locations = version === 'v3.5' ? [
    key => join(root, 'v3.0', 'WPF', key + '.dll'),
    key => join(win, 'assembly', 'GAC_MSIL', key, '3.0.0.0__31bf3856ad364e35', key + '.dll'),
  ] : [key => join(root, version, 'WPF', key + '.dll')];
  for (const locate of locations) {
    const references = dlls.map(locate);
    try { await Promise.all(references.map(file => access(file))); } catch { continue; }
    return { csc, args: ['/nologo', '/noconfig', '/target:exe', '/optimize+', '/codepage:65001',
      '/reference:System.dll', '/reference:System.Windows.Forms.dll', '/reference:System.Drawing.dll',
      ...references.map(f => '/reference:' + f), source, diagnostic] };
  }
  throw new InputError(unavailable);
}

async function compile() {
  const dir = await mkdtemp(join(tmpdir(), 'galama-'));
  const exe = join(dir, 'GalamaDesktop.exe');
  try {
    for (const version of ['v4.0.30319', 'v3.5']) {
      try {
        const { csc, args } = await toolchain(version);
        await run(csc, ['/out:' + exe, ...args], {
          cwd: dir, env: environment(), windowsHide: true, timeout: 12000, maxBuffer: 65536,
        });
        return { dir, exe, version, hash: await digest(exe) };
      } catch { /* Try the other installed compiler. */ }
    }
    throw new InputError(unavailable);
  } catch (e) {
    await rm(dir, { recursive: true, force: true, maxRetries: 2 }).catch(() => {});
    throw e;
  }
}

function exchange(exe, mode, signal) {
  const proc = spawn(exe, [mode], {
    cwd: dirname(exe), windowsHide: true, shell: false, env: environment(),
    stdio: ['pipe', 'pipe', 'ignore'], timeout: mode === 'pick' ? 135000 : 15000,
  });
  const stop = () => { if (proc.exitCode === null && !proc.killed) proc.kill(); };
  const reader = createInterface({ input: proc.stdout, crlfDelay: Infinity });
  const lines = reader[Symbol.asyncIterator]();
  signal?.addEventListener('abort', stop, { once: true });
  proc.once('close', () => signal?.removeEventListener('abort', stop));
  proc.once('error', () => reader.close());
  proc.stdin.on('error', stop);
  return {
    stop,
    send: line => proc.stdin.end(line + '\n'),
    async read(timeout, message) {
      const alarm = setTimeout(stop, timeout);
      try {
        const item = await lines.next();
        ensure(!item.done && item.value.length < 8192 && item.value !== 'REJECTED', message);
        return item.value;
      } finally { clearTimeout(alarm); }
    },
  };
}

export class Native {
  available = process.platform === 'win32';

  async prepare() {
    ensure(this.available, unavailable);
    this.build ??= compile();
    let artifact;
    try { artifact = await this.build; }
    catch { this.build = null; throw new InputError(unavailable); }
    ensure(!this.closed && (await digest(artifact.exe)) === artifact.hash, '本地助手已改变，请重启插件');
    return artifact.exe;
  }

  async diagnose() {
    const exe = await this.prepare();
    try {
      await run(exe, ['check'], {
        cwd: dirname(exe), env: environment(), windowsHide: true, timeout: 16000, maxBuffer: 1024,
      });
    } catch {
      throw new InputError('控件自检未通过。请在已登录的本地 Windows 桌面检查 UI Automation 组件。仍可新建本地文件。');
    }
    return (await this.build).version === 'v3.5' ? '3.5' : '4.x';
  }

  async pick(signal, ready) {
    const exe = await this.prepare();
    ensure(!signal.aborted, '已取消');
    const pipe = exchange(exe, 'pick', signal);
    try {
      ensure(await pipe.read(8000, unavailable) === 'COUNTDOWN', unavailable);
      ready(5000);
      const [kind, app, title, name, replacing] = (await pipe.read(12000, noControl)).split('|');
      ensure(['fill', 'click'].includes(kind) && name && app && title, noControl);
      const target = { kind, app: decode(app), title: decode(title), name: decode(name), replacing: replacing === '1' };
      return {
        target, dispose: pipe.stop,
        async perform(action, body) {
          ensure(action === kind && !signal.aborted, '控件已失效');
          const failure = '控件已改变、超时或未能回读。请核对原窗口，不会自动重试。';
          pipe.send(action + '|' + encode(body));
          ensure(await pipe.read(8000, failure) === 'OK', failure);
        },
      };
    } catch (e) { pipe.stop(); throw e; }
  }

  async open(kind, target) {
    ensure(kind === 'web' || kind === 'document', '不支持这种打开方式');
    const pipe = exchange(await this.prepare(), kind);
    const failure = '未能确认默认应用已接收请求，请检查文件关联或浏览器。';
    try {
      pipe.send(encode(target));
      ensure(await pipe.read(12000, failure) === 'OK', failure);
    } finally { pipe.stop(); }
  }

  async dispose() {
    this.closed = true;
    const artifact = await this.build?.catch(() => null);
    if (artifact) await rm(artifact.dir, { recursive: true, force: true, maxRetries: 3 }).catch(() => {});
  }
}
