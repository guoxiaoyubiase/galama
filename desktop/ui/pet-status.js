// Only one desktop bubble at a time. Metadata only: no titles, field
// values, chat content or target names appear above other applications.
import { needed, ongoing } from '../shared/labels.mjs';
export function petStatus(data, scheduled, now = Date.now()) {
  const c = data.control;
  if (c?.review) return { text: '等待核对原文' };
  if (c?.selecting) return { text: '等待确认窗口' };
  if (c?.paused) return { text: '已暂停，等你交还' };
  if (c)
    return {
      text:
        (c.space !== data.space.id ? '其他对话' : c.target === 'browser' ? '网页操作' : '正在操作') +
        ' · 已核实 ' +
        c.count +
        ' 步',
    };
  if (data.petStop) return { text: '正在切换操作' };
  if (data.settings.petQuiet) return {};
  const waiting = data.jobs.filter(needed).length;
  if (waiting) return { text: waiting + ' 项等你处理' };
  const recent = data.notices[0];
  const fresh = recent && now - recent.when;
  if (fresh >= 0 && fresh < 10000) {
    const job = data.jobs.find(j => j.id === recent.job);
    const text =
      job?.state === 'failed'
        ? '有任务需要核对'
        : job?.kind === 'reminder'
          ? '有一条新提醒'
          : job?.state === 'done'
            ? '有任务完成了'
            : job
              ? '收到新进展'
              : '收到新回复';
    return { text, delay: 10000 - fresh };
  }
  const at = !data.settings.pause && data.settings.proactive && scheduled[0]?.at;
  const until = at ? at - now : Infinity;
  const left = Math.ceil(until / 60000);
  if (left <= 15)
    return {
      text: left > 0 ? left + ' 分钟后有待办' : '有到期的待办',
      agenda: true,
      delay: left > 0 ? until - (left - 1) * 60000 : undefined,
    };
  const running = data.jobs.filter(j => j.kind !== 'turn' && ongoing(j)).length;
  return {
    text: running ? running + ' 项任务进行中' : data.typing.length ? '正在处理…' : '',
    delay: at ? Math.min(until - 15 * 60000, 3600000) : undefined,
  };
}
