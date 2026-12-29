// Only one desktop bubble at a time. Metadata only: no titles, field
// values, chat content or target names appear above other applications.
import { needed, ongoing, stateLabel } from '../shared/labels.mjs';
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
  if (waiting) return { text: waiting + ' 项等你处理', decisions: true };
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
    const reaction =
      job?.state === 'failed' || job?.kind === 'reminder'
        ? 'wave'
        : !job || job.state === 'done' || job.kind === 'turn'
          ? 'success'
          : 'glm';
    return { text, reaction, delay: 10000 - fresh };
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

// The compact list shows five rows. Surface decisions before progress,
// and keep the newest unread reply reachable during a long-running job.
export function petActivity({ jobs, notices }) {
  const pending = [],
    running = [],
    active = new Set();
  const known = new Map(jobs.map(j => [j.id, j]));
  for (const job of jobs) {
    const decision = needed(job);
    if (!decision && (job.kind === 'turn' || !ongoing(job))) continue;
    active.add(job.id);
    const target = decision ? pending : running;
    target.push({ id: job.id, space: job.space, title: job.title, sub: job.note || stateLabel(job) });
  }
  const unread = [];
  for (const n of notices) {
    if (active.has(n.job)) continue;
    const job = known.get(n.job);
    const task = job?.kind === 'turn' ? undefined : job;
    unread.push({
      id: task?.id,
      space: n.space,
      n: n.n,
      title: n.matter || task?.title || n.title,
      sub: n.body,
    });
  }
  return unread.length ? [...pending, unread[0], ...running, ...unread.slice(1)] : [...pending, ...running];
}
