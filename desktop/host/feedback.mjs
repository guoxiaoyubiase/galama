import { release } from 'node:os';
import { BUNNY_FEEDBACK_WINDOW_MS, candidateReason } from '../vendor/minimax/conversation.js';
import { states } from '../shared/labels.mjs';

const families = new Map([
  ['turn', '主对话'],
  ['assignment', '项目执行'],
  ['report', '汇总'],
  ['research', '检索'],
  ['computer', '电脑与网页操作'],
  ['browse', '网页阅读'],
  ['session', 'ZCode 任务'],
  ['schedule', '定时检索'],
  ['reminder', '提醒'],
  ['routine', '巡检'],
  ['digest', '文件跟进'],
  ['watch', '文件跟进'],
  ['compose', '文件制作'],
  ['document', '文档'],
]);

// Fixed labels and counts only. Neither a snapshot nor a task payload belongs
// in a support request. Never read raw messages, project names, paths or logs.
export function diagnostics(db, space, version = '') {
  db.thread(space);
  const from = db.now() - BUNNY_FEEDBACK_WINDOW_MS;
  const categories = new Map(),
    problems = new Map();
  for (const { kind, state, recent, n } of db.all(
    'SELECT kind,state,(updated>=?) AS recent,count(*) AS n FROM jobs WHERE space=? GROUP BY kind,state,recent',
    from,
    space,
  )) {
    const reason = candidateReason({
      isMain: kind === 'turn' && !!recent,
      unfinished: [
        'blocked',
        'checking',
        'waiting',
        'running',
        'routing',
        'queued',
        'scheduled',
        'paused',
      ].includes(state),
      troubled: ['failed', 'attention', 'interrupted', 'stopped'].includes(state),
      recent: !!recent,
    });
    if (!reason) continue;
    categories.set(reason, (categories.get(reason) || 0) + n);
    if (['failed', 'attention', 'interrupted', 'stopped'].includes(state)) {
      const label = (families.get(kind) || '其他') + ' · ' + states[state];
      problems.set(label, (problems.get(label) || 0) + n);
    }
  }
  const count = key => categories.get(key) || 0;
  return [
    '小狐娘 ' + (/^\d+\.\d+\.\d+$/.test(version) ? version : '本地构建') + ' · ZCode Win7 社区版',
    'Windows NT ' + release().replace(/[^0-9.]/g, '') + ' · ' + process.arch,
    'Electron ' + (process.versions.electron || '未加载') + ' · Node ' + process.versions.node,
    '当前对话 · 近 7 天 ' + count('current-main') + ' 轮',
    '进行中或等待处理 ' + count('unfinished-task') + ' 项（含早前任务）',
    '近 7 天结束或需查看 ' + (count('troubled-task') + count('recent-activity')) + ' 项',
    ...[...problems].sort().map(([key, n]) => key + ' × ' + n),
  ].join('\n');
}
