import { Worker as Thread } from 'node:worker_threads';
import { namedControls } from './control-policy.mjs';
import { execFile, spawn } from 'node:child_process';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { ensure, InputError } from '../shared/spec.mjs';
import { documentName, documentLimit, textLimit, textFile, attachmentName } from '../shared/attachments.mjs';
import { sensitive } from '../shared/content.mjs';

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
        '/reference:System.Xml.dll',
        '/reference:System.Windows.Forms.dll',
        '/reference:System.Drawing.dll',
        ...references.map(f => '/reference:' + f),
        input,
        ...(input === source ? ['Office.cs', 'Screen.cs'].map(file => join(dirname(source), file)) : []),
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
    timeout: mode === 'pick' ? 135000 : 605000,
  });
  const stop = () => {
    if (proc.exitCode === null && !proc.killed) proc.kill();
  };
  const reader = createInterface({ input: proc.stdout, crlfDelay: Infinity });
  // Pixels and command replies have independent consumers. A slow WM_PRINT
  // handler must neither stall the action channel nor build a frame backlog.
  const lines = [];
  let wake,
    video,
    ended = false,
    sequence = 0;
  reader.on('line', line => {
    if (line.startsWith('FRAME|')) {
      if (!video) return;
      clearTimeout(video.timer);
      if (line === 'FRAME|SAME') {
        video.resolve({ same: true });
        video = undefined;
        return;
      }
      const split = line.indexOf('|', 6);
      video.resolve(
        split >= 6 && split <= 24 && line.length > split + 1 && line.length <= split + 1000001
          ? {
              sequence: ++sequence,
              bytes: Buffer.from(line.slice(split + 1), 'base64'),
              pointer: split === 6 ? undefined : line.slice(6, split).split(',').map(Number),
            }
          : { unavailable: true },
      );
      video = undefined;
      return;
    }
    lines.push(line);
    wake?.();
  });
  reader.once('close', () => {
    ended = true;
    wake?.();
    if (video) {
      clearTimeout(video.timer);
      video.resolve({ hidden: true });
      video = undefined;
    }
  });
  signal?.addEventListener('abort', stop, { once: true });
  proc.once('close', () => signal?.removeEventListener('abort', stop));
  proc.once('error', () => reader.close());
  proc.stdin.on('error', stop);
  return {
    stop,
    write: line => proc.stdin.write(line + '\n'),
    send: line => proc.stdin.end(line + '\n'),
    frame(since) {
      if (ended || proc.killed || signal?.aborted) return { hidden: true };
      if (!video) {
        const request = (video = Promise.withResolvers());
        // Keep the slot occupied until the late reply arrives or the helper
        // exits. Do not queue more capture requests on an unresponsive app.
        request.timer = setTimeout(() => request.resolve({ unavailable: true }), 1600);
        proc.stdin.write(sequence && since === sequence ? 'FRAME-NEXT\n' : 'FRAME\n');
      }
      return video.promise;
    },
    async read(timeout, message) {
      const alarm = setTimeout(stop, timeout);
      try {
        if (!lines.length && !ended)
          await new Promise(resolve => {
            wake = resolve;
          });
        const value = lines.shift();
        ensure(value && value.length < 8192 && value !== 'REJECTED', message);
        return value;
      } finally {
        wake = undefined;
        clearTimeout(alarm);
      }
    },
  };
}

// The parser gets a copy of the selected bytes and an empty environment.
// Terminating a worker does not stop ongoing conversations or reminders.
async function pdfText(bytes) {
  ensure(Buffer.from(bytes.subarray(0, 5)).toString('latin1') === '%PDF-', '请选择有效的 PDF 文件。');
  const failed = '无法提取 PDF 文字，请检查文件或导出文本。';
  const thread = new Thread(new URL('./galama-pdf.mjs', import.meta.url), {
    workerData: new Uint8Array(bytes),
    env: {},
    execArgv: [],
    resourceLimits: { maxOldGenerationSizeMb: 128, maxYoungGenerationSizeMb: 16 },
  });
  let timer;
  try {
    const value = await new Promise((resolve, reject) => {
      const fail = () => reject(new InputError(failed));
      thread.once('message', resolve);
      thread.once('error', fail);
      thread.once('exit', fail);
      timer = setTimeout(fail, 10000);
    });
    if (!value?.content)
      throw new InputError(
        {
          limit: 'PDF 最多 50 页、42,000 字，请分段添加。',
          empty: '未提取到 PDF 文字。扫描件请先识别文字。',
          locked: '不读取加密 PDF，请另选文件。',
        }[value?.error] || failed,
      );
    return Buffer.from(value.content, 'utf8');
  } finally {
    clearTimeout(timer);
    await thread.terminate();
  }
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

  // Only the selected bytes go to the short-lived reader, never user paths,
  // the API key, a workbook on disk or an Office application.
  async document(name, bytes) {
    const extension = documentName.exec(attachmentName(name));
    ensure(
      extension && bytes instanceof Uint8Array && bytes.length > 0 && bytes.length <= documentLimit,
      '请选择不超过 5 MiB 的 PDF、DOCX、XLSX 或 PPTX。',
    );
    if (extension[1].toLowerCase() === 'pdf') return textFile(name + '.txt', await pdfText(bytes));
    const exe = await this.prepare();
    let result;
    try {
      const pending = run(exe, ['document', extension[1].toLowerCase()], {
        cwd: dirname(exe),
        env: environment(),
        windowsHide: true,
        timeout: 8000,
        maxBuffer: textLimit,
        encoding: 'buffer',
      });
      pending.child.stdin.on('error', () => {}); // A rejected file may close the pipe early.
      pending.child.stdin.end(bytes);
      result = (await pending).stdout;
    } catch {
      throw new InputError('未能读取文档正文。请检查文件格式、加密、宏或大小，或导出为文本再试。');
    }
    return textFile(name + '.txt', result);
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

  async session(
    mode,
    signal,
    progress,
    {
      title,
      confirm,
      desktop = false,
      readText = false,
      matchLabel,
      names = [],
      original,
      written = [],
    } = {},
  ) {
    ensure(mode === 'notepad' || mode === 'window', '只支持新建记事本或用户指定的本地窗口。');
    signal.throwIfAborted();
    progress('正在准备 Windows 辅助功能');
    const exe = await this.prepare();
    signal.throwIfAborted();
    const pipe = exchange(exe, signal, mode === 'window' && title ? 'named' : mode);
    const fail = '窗口已变化、不可用或拒绝了操作。请核对实际窗口，未自动重试。';
    function targets(grants) {
      ensure(Array.isArray(grants) && grants.length <= 12, fail);
      return new Set(
        grants.map(({ kind, label }) => {
          ensure(namedControls.has(kind) && label.length <= 80, fail);
          return kind + ':' + encode(label);
        }),
      );
    }
    let view, binding;
    async function receive(timeout, message) {
      const line = await pipe.read(timeout, message);
      signal.throwIfAborted();
      ensure(line !== 'UNCHANGED', '按钮已调用一次，但没有观察到界面变化。请核对窗口，未重复点击。');
      const [tag, ...rows] = line.split('|');
      let body;
      if ((readText || matchLabel) && rows.at(-1)?.startsWith('text:')) {
        body = Buffer.from(rows.pop().slice(5), 'base64')
          .toString('utf8')
          .replace(/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/g, ' ')
          .trim();
        ensure(body.length <= 1900 && !sensitive(body), '窗口中可能包含敏感资料，已停止。');
      }
      ensure(tag === 'READY' && rows.length <= 24, message);
      const choices = rows.map(row => {
        const [kind, name] = row.split(':');
        ensure((mode === 'notepad' ? kind === 'write' : namedControls.has(kind)) && name, message);
        return { kind, label: decode(name) };
      });
      view = { choices, ...(body ? { body } : {}) };
    }
    try {
      if (mode === 'window') {
        if (title) {
          progress('正在匹配你指定的完整窗口标题。');
          pipe.write(encode(title));
        } else {
          ensure((await pipe.read(8000, unavailable)) === 'COUNTDOWN', unavailable);
          progress('请在 5 秒内把鼠标移到目标窗口，随后回到小狐娘核对。');
        }
        const rejected = title
          ? '未匹配到唯一、可见且允许操作的窗口。请核对完整标题，或还原窗口后重试。'
          : '没有选到可操作的普通窗口。请核对目标窗口。';
        const [marker, app, caption, instance] = (await pipe.read(15000, rejected)).split('|');
        signal.throwIfAborted();
        ensure(
          marker === 'CONFIRM' && app && caption && confirm && (!title || decode(caption) === title),
          rejected,
        );
        ensure(/^\d+:\d+:-?\d+$/.test(instance), rejected);
        binding = createHash('sha256').update([app, caption, instance].join('|')).digest('hex');
        ensure(
          !original || original === binding,
          '原窗口已关闭、重新打开或更名。请先核对已完成的操作，再说明剩余步骤。',
        );
        await confirm({ app: decode(app), title: decode(caption), ...(readText ? { readText: true } : {}) });
        signal.throwIfAborted();
        ensure(!written.length || (original && written.length <= 12), fail);
        const checks = written.map(({ label, value }) => 'EXPECT:' + encode(label) + ':' + encode(value));
        pipe.write(
          [
            'ALLOW',
            ...(desktop === true ? ['DESKTOP'] : []),
            ...(matchLabel ? ['MATCH:' + encode(matchLabel)] : readText ? ['TEXT'] : []),
            ...targets(names),
            ...checks,
          ].join('|'),
        );
        await receive(
          12000,
          written.length
            ? '无法核对原窗口已填内容，请检查窗口后再说明剩余步骤。'
            : '窗口已变化，或没有可操作的普通控件。请手动核对。',
        );
      } else {
        progress('正在启动新的记事本，检查是否为空白文档');
        await receive(16000, '无法确认这个记事本是本次新建的空白文档，未写入。请手动检查。');
      }
      return {
        frame: pipe.frame,
        binding,
        async activate() {
          signal.throwIfAborted();
          ensure(mode === 'window' && desktop === true, fail);
          pipe.write('ACTIVATE');
          const result = await pipe.read(4500, fail);
          ensure(['FOREGROUND', 'VISIBLE', 'BACKGROUND'].includes(result), fail);
          return result;
        },
        live: mode === 'window',
        async observe(_goal, refresh, requested = names) {
          if (refresh && mode === 'window') {
            signal.throwIfAborted();
            pipe.write(['OBSERVE', ...targets(requested)].join('|'));
            await receive(9500, fail);
          }
          return view;
        },
        async perform(choice, value) {
          signal.throwIfAborted();
          const index = view.choices.indexOf(choice);
          ensure(index >= 0, fail);
          view = null;
          pipe.write(String(index) + '|' + encode(value));
          await receive(9500, fail);
          if (mode === 'notepad')
            return '已在新记事本中写入 ' + [...value].length + ' 个字符并逐字回读一致，尚未保存。';
          if (['check', 'uncheck', 'select'].includes(choice.kind)) {
            const verb = { check: '勾选', uncheck: '取消勾选', select: '选中' }[choice.kind];
            return '已' + verb + '「' + choice.label + '」，已回读选中状态。';
          }
          if (choice.kind === 'tab') return '已切换到「' + choice.label + '」标签页并核对选中状态。';
          if (choice.kind === 'scrollTop' || choice.kind === 'scrollBottom')
            return (
              '已将「' +
              choice.label +
              '」滚至' +
              (choice.kind === 'scrollTop' ? '顶部' : '底部') +
              '并核对位置。'
            );
          if (choice.kind === 'combo') return '已选择「' + choice.label + '」，核对了下拉框当前选项。';
          if (choice.kind === 'item') return '已核对列表选中项「' + choice.label + '」。';
          if (choice.kind === 'openNode' || choice.kind === 'closeNode')
            return (
              '已' +
              (choice.kind === 'openNode' ? '展开' : '折叠') +
              '节点「' +
              choice.label +
              '」并核对状态。'
            );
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
