import { firstOccurrence, nextLocalTime } from './schedule.mjs';
export { periods as repeatNames, nextOccurrence } from './schedule.mjs';
import { readFile } from 'node:fs/promises';
import { digest } from '../shared/content.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { InputError, ensure } from '../shared/spec.mjs';
import { address } from '../shared/policy.mjs';
import { createDocument, newFile, table } from './documents.mjs';
import { localTime } from './luna.mjs';
import { sensitive } from '../shared/content.mjs';

const run = promisify(execFile);
export const appNames = {
  browser: '默认浏览器',
  edge: 'Microsoft Edge',
  chrome: 'Google Chrome',
  firefox: 'Firefox',
  calculator: '计算器',
  notepad: '记事本',
  explorer: '文件资源管理器',
};
const appMap = {
  'msedge.exe': 'Microsoft Edge',
  'chrome.exe': 'Google Chrome',
  'firefox.exe': 'Firefox',
  'brave.exe': 'Brave',
  'iexplore.exe': 'Internet Explorer',
  'opera.exe': 'Opera',
  'vivaldi.exe': 'Vivaldi',
  '360se.exe': '360 浏览器',
  'qqbrowser.exe': 'QQ 浏览器',
};
export const formats = { sheet: 'Excel 表格', note: '文本笔记', word: 'Word 文档' };
const mentioned = {
  browser: /浏览器|browser/i,
  edge: /edge|微软浏览器/i,
  chrome: /chrome|谷歌浏览器/i,
  firefox: /火狐|firefox/i,
  notepad: /记事本|notepad/i,
  calculator: /计算器|calculator|calc/i,
  explorer: /文件夹|资源管理器|explorer/i,
};
export function directLaunch(step, goal) {
  return (
    step.kind === 'launch' &&
    !!mentioned[step.app]?.test(goal) &&
    goal.length <= 90 &&
    /打开|启动|调出|唤起|来个|开一下|开个|开一个|open|launch|start/i.test(goal) &&
    !/别|不要|不准|无需|不用|不能|不想|不许|禁止|假如|怎么|怎样|如何|如果|例子|比如|假设|为什么|仅|只说|不要|再说|拒绝|取消|n['’]t|\b(no|never|not|if|what|why|how)\b|[「」“”"‘’]/i.test(
      goal,
    )
  );
}
export async function launch(bin, op, signal) {
  ensure(Object.hasOwn(appNames, op), '不支持打开这个程序。');
  if (import.meta.galamaLauncher)
    ensure(
      digest(await readFile(bin)) === import.meta.galamaLauncher,
      '启动助手与构建版本不一致，请检查安装。',
    );
  const env = {};
  for (const k of [
    'SystemRoot',
    'WINDIR',
    'SystemDrive',
    'APPDATA',
    'LOCALAPPDATA',
    'USERPROFILE',
    'ProgramFiles',
    'ProgramFiles(x86)',
    'ProgramW6432',
    'CommonProgramFiles',
    'TEMP',
    'TMP',
    'USERNAME',
    'HOMEDRIVE',
    'HOMEPATH',
    'PROGRAMDATA',
  ])
    if (process.env[k]) env[k] = process.env[k];
  env.PATH = join(env.SystemRoot, 'System32') + ';' + env.SystemRoot;
  let msg;
  try {
    const { stdout } = await run(bin, [op], {
      cwd: env.SystemRoot,
      windowsHide: true,
      shell: false,
      env,
      timeout: 12000,
      signal,
      maxBuffer: 1024,
    });
    msg = stdout.trim();
  } catch (e) {
    throw new InputError(
      e.code === 4
        ? '未找到受支持的' + appNames[op] + '。可以指定 Edge、Chrome 或 Firefox。'
        : '无法确认' + appNames[op] + '已启动，请检查本机应用。',
    );
  }
  const [result, exe] = msg.split('|');
  const name = appMap[exe?.toLowerCase()] || appNames[op];
  if (result === 'NEW')
    return { verified: true, body: '已打开' + (/^[a-z]/i.test(name) ? ' ' : '') + name + '，检测到新窗口。' };
  if (result === 'ACTIVE') return { verified: true, body: name + ' 已在前台。' };
  ensure(result === 'REQUESTED', '无法确认启动结果。');
  return { verified: false, body: '已请求打开' + name + '，但还没检测到新窗口。' };
}
export function prepareStep(s, now) {
  if (['reminder', 'schedule', 'routine'].includes(s.kind))
    s.at = s.repeat === 'cron' ? firstOccurrence(s, now) : dueTime(s.when, now, s.repeat);
  if (s.kind === 'document') {
    ensure(!sensitive(s.content), '检测到疑似凭证，已取消生成文件。');
    if (s.format === 'sheet')
      s.content = table(s.content)
        .map(r => r.join('\t'))
        .join('\n');
    s.title =
      s.title
        .replace(/(?:\.(?:docx?|xlsx?|txt))+$/i, '')
        .replace(/[<>:"/\\|?*\u0000-\u001f\u202a-\u202e\u2066-\u2069]/g, '-')
        .trim() || formats[s.format];
  }
  if (s.kind === 'link' || s.kind === 'browse') s.url = address(s.url);
  if (s.kind === 'search') s.url = address('https://www.bing.com/search?q=' + encodeURIComponent(s.query));
  return {
    ...s,
    title:
      s.title ||
      (s.kind === 'launch'
        ? '打开' + appNames[s.app]
        : s.kind === 'link'
          ? '访问 ' + new URL(s.url).hostname
          : s.kind === 'browse'
            ? '阅读 ' + new URL(s.url).hostname
            : s.kind === 'search'
              ? '搜索 ' + s.query
              : s.kind === 'research'
                ? s.question.slice(0, 90)
                : '任务'),
  };
}
export async function materialize(dir, step) {
  const file = newFile(dir, step.format);
  const receipt = await createDocument(dir, file, step.content);
  return {
    title:
      step.title.replace(/(?:\.(?:docx?|xlsx?|txt))+$/i, '') + file.name.slice(file.name.lastIndexOf('.')),
    path: file.path,
    digest: receipt.digest,
    size: receipt.size,
    meta: { format: step.format, preview: step.content, relative: file.name, root: join(dir, 'documents') },
  };
}
export function dueTime(when, now, repeat = 'once') {
  const relative = /^\+\d{1,6}$/.test(when);
  const recurring = ['daily', 'weekdays', 'weekly'].includes(repeat);
  if (!relative) {
    if (recurring && repeat !== 'weekly' && /^\d{2}:\d{2}$/.test(when))
      when = localTime(now).slice(0, 11) + when;
    when = when.replace(/^(\d{4}-\d\d-\d\d)[ T](\d\d:\d\d)(?::00)?$/, '$1T$2');
  }
  let at = relative ? now + Number(when.slice(1)) * 60000 : Date.parse(when);
  ensure(
    Number.isSafeInteger(at) && (relative || localTime(at).slice(0, 16) === when),
    '请补充有效的本地日期和时间。',
  );
  // A repeating wall-clock schedule may be proposed with today's date
  // even after the clock has passed it. Never move a one-off reminder.
  if (recurring && !relative) {
    ensure(at >= now - 7 * 86400000, '周期的起始日期过早，请确认下一次时间。');
    at = nextLocalTime(at, repeat, now);
  }
  ensure(
    Number.isSafeInteger(at) && at > now && at - now <= 367 * 86400000,
    '没有识别到未来一年内的有效提醒时间。请补充日期和时间。',
  );
  return at;
}
export const fmt = at => localTime(at).slice(0, 16).replace('T', ' ');
