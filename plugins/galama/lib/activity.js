// Local, status-based follow-up. A reminder is never a task, a model call
// or an authorization. Only aggregate counts can reach the OS notification.
import { randomUUID } from 'node:crypto';
import { ensure, text } from './spec.js';

const minute = 60_000;
const hhmm = /^(?:[01]\d|2[0-3]):[0-5]\d$/;
export const reasons = ['attention', 'unknown', 'offline', 'failed', 'due', 'changes', 'review', 'running', 'queued', 'paused', 'computer'];
const ranks = ['attention', 'unknown', 'offline', 'failed', 'due', 'computer', 'changes', 'review', 'running', 'queued', 'paused'];

export function preferences(input = {}, prev = {}) {
  const cadence = input.cadence ?? prev.cadence ?? 30;
  const quietStart = input.quietStart ?? prev.quietStart ?? '';
  const quietEnd = input.quietEnd ?? prev.quietEnd ?? '';
  ensure([0, 5, 15, 30, 60, 120].includes(cadence), '跟进间隔无效');
  ensure(typeof quietStart === 'string' && typeof quietEnd === 'string' &&
    ((!quietStart && !quietEnd) || (hhmm.test(quietStart) && hhmm.test(quietEnd) && quietStart !== quietEnd)),
  '请填写两个不同的免打扰时间，或同时留空');
  return { cadence, quietStart, quietEnd };
}

export function quiet(settings, now) {
  const { quietStart: from, quietEnd: to } = settings;
  if (!from || !to) return false;
  const local = new Date(now);
  const time = [local.getHours(), local.getMinutes()].map(n => String(n).padStart(2, '0')).join(':');
  return from < to ? time >= from && time < to : time >= from || time < to;
}

export function initActivity(state) {
  Object.assign(state.settings, preferences(state.settings));
  state.follow ??= { marks: {}, reminders: [], last: 0 };
  const f = state.follow;
  ensure(f && Array.isArray(f.reminders) && f.reminders.length <= 40 &&
    f.marks && typeof f.marks === 'object' && !Array.isArray(f.marks) && Number.isSafeInteger(f.last),
  '跟进记录格式有误，已暂停处理');
}

export function addReminder(state, input, now) {
  ensure(state.follow.reminders.length < 40, '最多保留 40 个提醒，请先完成旧提醒');
  const title = text(input.title, 120, '提醒内容');
  ensure(Number.isSafeInteger(input.at) && input.at > now && input.at - now <= 366 * 86400000,
    '请选择未来一年内的时间');
  const reminder = { id: randomUUID(), at: input.at, title, topic: input.topic };
  state.follow.reminders.push(reminder);
  return reminder.id;
}

// Wake for the next local deadline instead of waiting for the idle poll.
// A due item that is already visible must never cause a busy loop.
export function nextDelay(state, interval, now) {
  let delay = interval;
  const due = at => { if (at > now) delay = Math.min(delay, at - now); };
  for (const reminder of state.follow.reminders) due(reminder.at);
  for (const mark of Object.values(state.follow.marks)) due(mark.until);
  return delay;
}

const label = {
  attention: '会话在等你答复', unknown: '执行结果待核对', failed: '本轮未完成',
  changes: '交付检查未通过', review: '交付待验收', running: '本轮仍在进行',
  queued: '排队时间较长', paused: '已暂停新派发', offline: '会话跟踪已断开', due: '提醒到时间了',
  computer: '操作预览已就绪',
};

export function activity(state, access, now = Date.now(), computer) {
  const { settings, follow } = state;
  const limit = settings.cadence * minute;
  const items = [];
  const jobs = [state.brain, state.writer, ...state.tasks].filter(Boolean);
  const waiting = jobs.filter(j => j.status === 'queued');
  function append(reason, key, title, when, note, job, reminder) {
    const mark = follow.marks[key] || {};
    const caption = reason === 'attention' && note.includes('审批') ? 'ZCode 等你审批' :
      reason === 'computer' && job.note ? '还需要你补充材料' : label[reason];
    items.push({ key, reason, label: caption, title, when, note, id: job?.id,
      topic: job?.topic ?? reminder?.topic, reminder: reminder?.id, hidden: mark.hidden === true,
      until: mark.until > now ? mark.until : 0 });
  }
  const stalled = ['offline', 'denied'].includes(access) &&
    jobs.find(j => ['queued', 'sending', 'running', 'stopping', 'unknown', 'attention'].includes(j.status));
  if (stalled) append('offline', 'link-' + access + '-' + stalled.version, '连接 ZCode', stalled.updated,
    access === 'denied' ? '请授权后继续核对会话。' : '请刷新连接。离线时仍可查看本地记录。');
  if (settings.paused && waiting.length) append('paused', 'paused-' + waiting[0].version,
    waiting.length + ' 项任务在等待', waiting[0].queued, '确认后可以恢复派发。');
  for (const job of jobs) {
    const { status, updated } = job;
    const name = job.id === 'brain' ? '管家主会话' : job.id === 'writer' ? '电脑 · 模型规划' : job.title;
    const add = (reason, note) => append(reason, job.id + '-' + job.version + '-' + reason,
      name, updated, note, job);
    if (job.id === 'writer' && status === 'idle' && (job.note ||
        (computer?.proposal?.origin.startsWith('模型') && !computer.position))) {
      add('computer', job.note || '请打开电脑页核对内容。还没有写入文件或打开网页。');
    } else if (['attention', 'unknown', 'failed'].includes(status)) {
      add(status, job.note || '请打开原会话核对。');
    } else if (status === 'changes') {
      const issue = job.results?.find(row => !row.passed);
      add(status, issue?.detail || job.note || '核对检查结果后，可以发回原会话修改。');
    } else if (['review', 'passed'].includes(status)) {
      add('review', status === 'passed' ? '已通过 ' + job.checks.length + ' 条检查，请确认实际交付。' :
        job.note || '请核对交付内容。');
    } else if (!stalled && limit && now - updated >= limit) {
      if (status === 'running' || status === 'stopping') add('running', status === 'stopping' ?
        '中断仍未得到确认，请查看原会话。' : '执行状态长时间未变，可查看进度或请求停止。');
      if (status === 'queued' && !settings.paused) {
        const same = jobs.find(j => j !== job && j.projectKey === job.projectKey &&
          ['sending', 'running', 'attention', 'unknown', 'stopping'].includes(j.status));
        add('queued', same ? '同一项目的上一项还没结束。' : '请核对并发数和正在执行的工作。');
      }
    }
  }
  for (const reminder of follow.reminders) {
    if (reminder.at <= now) append('due', 'due-' + reminder.id, reminder.title,
      reminder.at, '在本机设置的提醒', null, reminder);
  }
  items.sort((a, b) => ranks.indexOf(a.reason) - ranks.indexOf(b.reason) || a.when - b.when);
  return { items, active: items.filter(i => !i.hidden && !i.until), quiet: quiet(settings, now),
    upcoming: follow.reminders.filter(r => r.at > now).sort((a, b) => a.at - b.at) };
}

export function markActivity(state, access, input, now, computer) {
  const item = activity(state, access, now, computer).items.find(row => row.key === input.key);
  ensure(item, '动态已变化，请刷新后查看');
  const marks = state.follow.marks;
  if (input.mode === 'snooze') {
    ensure([15, 60].includes(input.minutes), '稍后提醒时间无效');
    marks[item.key] = { until: now + input.minutes * minute };
  } else if (input.mode === 'restore') {
    marks[item.key] = { sent: now };
  } else {
    ensure(input.mode === 'hide' && !item.reminder, '请选择有效的提醒操作');
    marks[item.key] = { hidden: true };
  }
}

// Mutate the delivery ledger before handing anything to the host. Crashing
// after the OS receives a toast must not cause a second toast on restart.
export function advanceActivity(state, access, now, computer) {
  const { marks } = state.follow;
  const feed = activity(state, access, now, computer);
  const keys = new Set(feed.items.map(r => r.key));
  let changed = false;
  for (const key of Object.keys(marks)) {
    if (!keys.has(key)) { delete marks[key]; changed = true; }
  }
  const viewKey = JSON.stringify([feed.quiet, feed.items.map(i => [i.key, i.hidden, i.until])]);
  const result = { changed, viewKey };
  const last = state.follow.last;
  if (!state.settings.notify || feed.quiet || (last > 0 && last <= now && now - last < 30000)) return result;
  const pending = feed.active.filter(row => {
    const mark = marks[row.key];
    if (row.reason === 'paused' && !mark?.until) return false;
    if (!mark?.sent) return true;
    // One follow-up per unresolved decision. Do not keep waking idle users.
    return state.settings.cadence && !mark.followed && ['attention', 'unknown', 'review', 'changes'].includes(row.reason) &&
      now - mark.sent >= state.settings.cadence * minute;
  });
  if (!pending.length) return result;
  for (const item of pending) {
    const old = marks[item.key];
    marks[item.key] = { sent: now, followed: !!old?.sent || !!old?.until };
  }
  state.follow.last = now;
  result.changed = true;
  const groups = [
    ['需处理', ['attention', 'unknown', 'offline', 'failed', 'changes', 'computer']],
    ['待验收', ['review']], ['有进度更新', ['running', 'queued', 'paused']], ['提醒到期', ['due']],
  ];
  result.message = groups.map(([caption, types]) => {
    const count = pending.filter(i => types.includes(i.reason)).length;
    return count ? count + ' 项' + caption : '';
  }).filter(Boolean).join('，') + '。打开小狐娘查看动态。';
  return result;
}
