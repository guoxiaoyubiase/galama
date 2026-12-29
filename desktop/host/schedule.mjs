// One persistent schedule, one wakeup per due occurrence. Re-evaluate the
// calendar after sleep instead of replaying missed, possibly billable runs.
import { Cron } from '../vendor/croner/croner.js';
import { ensure, InputError } from '../shared/spec.mjs';
import {
  toSchedulerSchedule,
  normalizeCronSchedule,
  hasReachedMaxRuns,
} from '../vendor/minimax/bunny-core.js';
export const periods = {
  once: '一次',
  daily: '每天',
  weekly: '每周',
  weekdays: '工作日',
  cron: '自定义周期',
};
export function timing(s) {
  ensure(Object.hasOwn(periods, s.repeat), '提醒周期无效');
  const maxRuns = s.maxRuns ?? 0;
  ensure(Number.isSafeInteger(maxRuns) && maxRuns >= 0 && maxRuns <= 10000, '请设置有效的执行次数。');
  if (s.repeat === 'once') return { repeat: s.repeat };
  const options = { repeat: s.repeat, ...(maxRuns ? { maxRuns } : {}) };
  if (s.repeat !== 'cron') return options;
  const expression = s.expression?.trim();
  const timezone = s.timezone?.trim() || undefined;
  ensure(
    typeof expression === 'string' &&
      expression.length <= 90 &&
      /^[0-9*/,\-#L ]+$/i.test(expression) &&
      expression.split(/\s+/).length === 5,
    '需要五段式定时规则，依次为分钟、小时、日期、月份、星期。',
  );
  ensure(!timezone || /^[A-Za-z0-9/_+.-]{1,64}$/.test(timezone), '时区格式无效。');
  try {
    if (timezone) new Intl.DateTimeFormat('zh-CN', { timeZone: timezone });
    const plan = normalizeCronSchedule(
      toSchedulerSchedule({ kind: 'recurring', expression, timezone, maxRuns: options.maxRuns }),
    );
    return { ...options, expression: plan.expression, timezone: plan.timezone };
  } catch {
    throw new InputError('请核对定时规则和时区。');
  }
}
function nextCron(p, now) {
  try {
    const clock = new Cron(p.expression, { timezone: p.timezone, paused: true, unref: true });
    try {
      return clock.nextRun(new Date(now))?.getTime() || 0;
    } finally {
      clock.stop();
    }
  } catch {
    throw new InputError('无法计算这个定时规则，请核对日期、时间和时区。');
  }
}
export function firstOccurrence(p, now) {
  const at = nextCron(p, now);
  ensure(at > now, '定时规则没有可用的未来时间。');
  return at;
}
export function nextOccurrence(p, now) {
  if (p.repeat === 'once') return 0;
  if (
    p.maxRuns &&
    hasReachedMaxRuns({ schedule: { kind: 'cron', maxRuns: p.maxRuns }, runCount: (p.runCount || 0) + 1 })
  )
    return 0;
  // An exception consumes exactly one occurrence. Moving Wednesday to
  // Tuesday must neither schedule Wednesday again nor shift future weeks.
  const anchor = p.regularAt || p.at;
  const after = Math.max(anchor, p.at, now);
  if (p.repeat === 'cron') return nextCron(p, after);
  return nextLocalTime(anchor, p.repeat, after);
}
export function nextLocalTime(at, repeat, now) {
  const date = new Date(at);
  while (date.getTime() <= now || (repeat === 'weekdays' && [0, 6].includes(date.getDay()))) {
    date.setDate(date.getDate() + (repeat === 'weekly' ? 7 : 1));
  }
  return date.getTime();
}
function describe(expression) {
  const match = /^(\d{1,2}) +(\d{1,2}) +\* +\* +(\*|1-5|[0-7](?:,[0-7])*)$/.exec(expression);
  if (!match) {
    const minutes = /^\*\/(\d+) +\* +\* +\* +\*$/.exec(expression);
    return minutes && +minutes[1] && 60 % Number(minutes[1]) === 0
      ? '每 ' + Number(minutes[1]) + ' 分钟'
      : expression;
  }
  const [, minute, hour, days] = match;
  const day =
    days === '*'
      ? '每天'
      : days === '1-5'
        ? '工作日'
        : '每周' +
          days
            .split(',')
            .map(n => '日一二三四五六日'[n])
            .join('、');
  return day + ' ' + hour.padStart(2, '0') + ':' + minute.padStart(2, '0');
}
export function periodText(p) {
  const timing =
    p.repeat === 'cron'
      ? describe(p.expression) +
        ' · ' +
        (p.timezone === 'Asia/Shanghai' ? '北京时间' : p.timezone || '本机时区')
      : periods[p.repeat];
  return timing + (p.maxRuns ? ' · 最多 ' + p.maxRuns + ' 次' : '');
}
export function advanceSchedule(p, next, now) {
  return { ...p, regularAt: undefined, at: next || p.at, last: now, runCount: (p.runCount || 0) + 1 };
}
