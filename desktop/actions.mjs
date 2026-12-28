import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join } from 'node:path';
import { InputError, ensure } from './lib/spec.js';
import { address } from './lib/policy.js';
import { createDocument, newFile, table } from './lib/documents.js';
import { localTime } from './luna.mjs';
import { sensitive } from './store.mjs';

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
export const repeatNames = { once: '一次', daily: '每天', weekdays: '工作日', weekly: '每周' };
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
  if (s.kind === 'reminder' || s.kind === 'schedule') s.at = dueTime(s.when, now);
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
    title: step.title.replace(/(?:\.(?:docx?|xlsx?|txt))+$/i, '') + file.name.slice(file.name.lastIndexOf('.')),
    path: file.path,
    digest: receipt.digest,
    size: receipt.size,
    meta: { format: step.format, preview: step.content, relative: file.name, root: join(dir, 'documents') },
  };
}
export function dueTime(when, now) {
  const at = /^\+\d{1,6}$/.test(when) ? now + Number(when.slice(1)) * 60000 : Date.parse(when);
  ensure(
    Number.isSafeInteger(at) &&
      (when.startsWith('+') || localTime(at).slice(0, 16) === when) &&
      at > now &&
      at - now <= 367 * 86400000,
    '没有识别到未来一年内的有效提醒时间。请补充日期和时间。',
  );
  return at;
}
export function nextOccurrence(payload, now) {
  if (payload.repeat === 'once') return 0;
  const date = new Date(payload.at);
  do {
    date.setDate(date.getDate() + (payload.repeat === 'weekly' ? 7 : 1));
  } while (date.getTime() <= now || (payload.repeat === 'weekdays' && [0, 6].includes(date.getDay())));
  return date.getTime();
}

export const fmt = at => localTime(at).slice(0, 16).replace('T', ' ');
