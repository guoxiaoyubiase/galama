import { advanceSchedule, nextOccurrence } from './schedule.mjs';
import { connected } from './worklines.mjs';
import { scheduleAssignment, dispatchPlanned } from './coordinator.mjs';
// Durable one-shot and repeating reminders, approved file watches and nudges.
// Passive checks never use the model. An explicit digest is a separate queue item.
import { sensitive } from '../shared/content.mjs';
import { safeError } from '../shared/spec.mjs';
import { watchStamp, difference } from './files.mjs';
import { fmt } from './actions.mjs';

export async function follow(engine) {
  const db = engine.db,
    now = engine.now();
  const enabled = () => !engine.closed && !db.settings().pause && db.settings().proactive;
  if (!enabled()) return;
  for (const job of db.jobs("state='scheduled' AND kind!='watch'")) {
    if (!enabled()) return;
    const p = job.payload;
    if (job.kind === 'routine' && p.at <= now) {
      try {
        scheduleAssignment(engine, job, now);
      } catch (e) {
        db.finish(job, 'attention', safeError(e));
        engine.alert(job);
      }
      engine.signal();
      engine.again = true;
    } else if (['reminder', 'schedule'].includes(job.kind) && p.at <= now) {
      const next = nextOccurrence(p, now);
      db.tx(() => {
        const label = job.title + (next ? ' · 下次 ' + fmt(next) : '');
        db.change(job, next ? 'scheduled' : 'done', label, advanceSchedule(p, next, now));
        if (job.kind === 'reminder')
          db.say(job.space, 'assistant', '提醒你，' + job.title, null, { related: job.id, alarm: true });
        else {
          const task = db.create(
            job.space,
            'research',
            job.title,
            'queued',
            { question: p.question, origin: job.id, line: p.line },
            '按计划查询公开资料',
          );
          db.say(job.space, 'assistant', '正在查询。', task.id);
          engine.again = true;
        }
      });
      engine.alert(job);
    }
  }
  // One useful update per conversation, not one toast per stalled worker.
  const outstanding = new Map();
  for (const job of db.jobs(
    "state IN ('waiting','attention','running','interrupted') AND updated<?",
    now - 30 * 60000,
  )) {
    const { nudged } = job.payload;
    if (nudged === true || nudged === job.state || job.kind === 'turn') continue;
    if (!outstanding.has(job.space)) outstanding.set(job.space, []);
    outstanding.get(job.space).push(job);
  }
  for (const [space, items] of outstanding) {
    if (!enabled()) break;
    const primary =
      items.find(job => job.payload.question) || items.find(job => job.state === 'waiting') || items[0];
    const more = items.length > 1 ? '\n还有 ' + (items.length - 1) + ' 项进度可在「活动」查看。' : '';
    db.tx(() => {
      for (const job of items)
        db.run(
          "UPDATE jobs SET payload=json_set(payload,'$.nudged',state) WHERE id=? AND rev=?",
          job.id,
          job.rev,
        );
      db.say(space, 'assistant', followUp(primary) + more, null, {
        related: primary.id,
        nudge: true,
        private: true,
      });
    });
    engine.alert(primary);
  }

  // One scan at a time, independent of the clock and conversation queue.
  // Stop/close cancel the active read. A suspended scan also has to recheck
  // each remaining job before reading, since its scope may have changed.
  if (engine.scanning || (engine.lastWatch && now - engine.lastWatch < db.settings().watchInterval * 1000))
    return;
  engine.lastWatch = now;
  engine.scanning = true;
  try {
    for (const job of db.jobs("state='scheduled' AND kind='watch'")) {
      if (!enabled()) return;
      if (engine.inflight.has(job.id) || db.job(job.id).rev !== job.rev) continue;
      const controller = new AbortController();
      const stillCurrent = () => enabled() && !controller.signal.aborted && db.job(job.id).rev === job.rev;
      engine.inflight.set(job.id, controller);
      try {
        await checkFile(engine, job, now, controller.signal, stillCurrent);
      } catch (e) {
        if (!stillCurrent()) continue;
        db.change(job, 'attention', safeError(e));
        db.say(job.space, 'assistant', job.title + ' 暂停跟进。' + safeError(e), null, { related: job.id });
        engine.alert(job);
      } finally {
        engine.inflight.delete(job.id);
      }
    }
  } finally {
    engine.scanning = false;
  }
}

async function checkFile(engine, job, now, signal, stillCurrent) {
  const db = engine.db,
    p = job.payload;
  if (!p.root || !connected(db, job.space, p.root, p.line)) {
    db.finish(job, 'stopped', '项目已变更，已停止跟进。');
    engine.signal();
    return;
  }
  if (p.explain && p.last && now - p.last < 120000) return;
  const stamp = await watchStamp(
    p.root,
    p.file,
    p.stamp,
    p.explain,
    p.event === 'build',
    engine.device.remoteSnapshot,
    signal,
  );
  if (!stillCurrent() || stamp.signature === p.stamp.signature) return;
  if (
    stamp.signature === '-' ||
    (p.event === 'build' && !stamp.build) ||
    (stamp.hash && stamp.hash === p.stamp.hash)
  ) {
    p.stamp = stamp;
    db.run('UPDATE jobs SET payload=? WHERE id=? AND rev=?', JSON.stringify(p), job.id, job.rev);
    return;
  }
  const message =
    p.event === 'build'
      ? (stamp.build === 'success' ? '构建日志显示成功。' : '构建日志里出现了错误。') + '\n' + stamp.evidence
      : p.file + (p.event === 'exists' ? ' 已出现' : ' 有新变化') + '，现在是 ' + stamp.size + ' 字节。';
  const change = p.explain && difference(p.stamp, stamp);
  let dispatched = false;
  db.tx(() => {
    const next = p.ongoing ? 'scheduled' : stamp.build === 'failure' ? 'attention' : 'done';
    const current = db.change(job, next, p.explain ? '检测到文件内容更新' : message, {
      ...p,
      stamp: p.ongoing ? stamp : null,
      last: now,
    });
    if (
      p.onFailure &&
      p.approved &&
      stamp.build === 'failure' &&
      !db.get(
        "SELECT 1 FROM jobs WHERE kind='assignment' AND json_extract(payload,'$.origin')=? AND state IN ('queued','waiting','running','checking','paused')",
        job.id,
      )
    ) {
      dispatchPlanned(
        db,
        current,
        p.onFailure + '\n请查阅 ' + p.file + ' 中的最新构建错误。只生成修订建议或文件副本，不执行命令。',
        'produce',
        '跟进构建失败 · ' + job.title,
        {
          buildTrigger: {
            file: p.file,
            detected: now,
            size: stamp.size,
            segment: stamp.segment,
            evidence: stamp.evidence,
          },
        },
      );
      dispatched = true;
    }
    if (change) {
      const digest = db.create(
        job.space,
        'digest',
        '分析 ' + p.file + ' 的变化',
        'queued',
        {
          file: p.file,
          root: p.root,
          approved: p.approved,
          origin: job.id,
          line: p.line,
          change: { ...change, goal: job.title },
        },
        '正在核对文件更新',
      );
      db.say(job.space, 'assistant', '正在分析更新。', digest.id, { private: true });
    } else db.say(current.space, 'assistant', message, null, { related: job.id, private: true });
  });
  if (change) engine.signal();
  else engine.alert(job);
  if (change || dispatched) engine.kick();
}

function followUp(job) {
  const p = job.payload;
  const title = '「' + job.title + '」';
  if (job.state === 'waiting') return title + '还在等你确认。打开活动核对范围后，才能开始执行。';
  if (job.state === 'interrupted') return title + '上次被中断了。可以查看已保存的进度，再决定是否接续。';
  if (p.question && !sensitive(p.question)) return title + '还缺一条信息。\n' + p.question;
  if (job.state === 'running') return title + '已有 30 分钟没有新进展。可以查看最后一步或停止任务。';
  const detail = p.review?.note || p.build?.summary || job.note;
  return (
    title +
    '需要你核对。' +
    (detail && !sensitive(detail) ? '\n' + detail.replace(/\s+/g, ' ').trim().slice(0, 140) : '')
  );
}
