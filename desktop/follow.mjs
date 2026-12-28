// Durable one-shot and repeating reminders, approved file watches and nudges.
// Passive checks never use the model. An explicit digest is a separate queue item.
import { safeError } from './lib/spec.js';
import { watchStamp, difference } from './files.mjs';
import { nextOccurrence, fmt } from './actions.mjs';

export async function follow(engine) {
  const db = engine.db,
    now = engine.now();
  const enabled = () => !engine.closed && !db.settings().pause && db.settings().proactive;
  if (!enabled()) return;
  for (const job of db.jobs("state='scheduled'")) {
    if (!enabled()) return;
    const p = job.payload;
    if (job.kind === 'watch') {
      if (engine.lastWatch && now - engine.lastWatch < db.settings().watchInterval * 1000) continue;
      try {
        if (!p.root || db.thread(job.space).root !== p.root) {
          db.finish(job, 'stopped', '项目已变更，已停止跟进。');
          engine.signal();
          continue;
        }
        if (p.explain && p.last && now - p.last < 120000) continue;
        const stamp = await watchStamp(p.root, p.file, p.stamp, p.explain, p.event === 'build');
        if (!enabled() || db.job(job.id).rev !== job.rev || stamp.signature === p.stamp.signature) continue;
        if (
          stamp.signature === '-' ||
          (p.event === 'build' && !stamp.build) ||
          (stamp.hash && stamp.hash === p.stamp.hash)
        ) {
          p.stamp = stamp;
          db.run('UPDATE jobs SET payload=? WHERE id=? AND rev=?', JSON.stringify(p), job.id, job.rev);
          continue;
        }
        const message =
          p.event === 'build'
            ? (stamp.build === 'success' ? '构建日志显示成功。' : '构建日志里出现了错误。') +
              '\n' +
              stamp.evidence
            : p.file + (p.event === 'exists' ? ' 已出现' : ' 有新变化') + '，现在是 ' + stamp.size + ' 字节。';
        const change = p.explain && difference(p.stamp, stamp);
        db.tx(() => {
          const next = p.ongoing ? 'scheduled' : stamp.build === 'failure' ? 'attention' : 'done';
          const current = db.change(job, next, p.explain ? '检测到文件内容更新' : message, {
            ...p,
            stamp: p.ongoing ? stamp : null,
            last: now,
          });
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
                change: { ...change, goal: job.title },
              },
              '正在核对文件更新',
            );
            db.say(job.space, 'assistant', '正在分析更新。', digest.id, { private: true });
          } else db.say(current.space, 'assistant', message, null, { related: job.id, private: true });
        });
        if (change) engine.signal();
        else engine.alert(job);
      } catch (e) {
        if (engine.closed || db.job(job.id).rev !== job.rev) continue;
        db.change(job, 'attention', safeError(e));
        db.say(job.space, 'assistant', job.title + ' 暂停跟进。' + safeError(e), null, { related: job.id });
        engine.alert(job);
      }
    } else if (['reminder', 'schedule'].includes(job.kind) && p.at <= now) {
      const next = nextOccurrence(p, now);
      db.tx(() => {
        const label = job.title + (next ? ' · 下次 ' + fmt(next) : '');
        db.change(job, next ? 'scheduled' : 'done', label, { ...p, at: next || p.at, last: now });
        if (job.kind === 'reminder')
          db.say(job.space, 'assistant', '提醒你，' + job.title, null, { related: job.id, alarm: true });
        else {
          const task = db.create(
            job.space,
            'research',
            job.title,
            'queued',
            { question: p.question, origin: job.id },
            '按计划查询公开资料',
          );
          db.say(job.space, 'assistant', '正在查询。', task.id);
        }
      });
      engine.alert(job);
    }
  }
  if (!engine.lastWatch || now - engine.lastWatch >= db.settings().watchInterval * 1000) engine.lastWatch = now;
  // One nudge per outstanding decision. Status checks alone never call a model.
  for (const job of db.jobs("state IN ('waiting','attention','running') AND updated<?", now - 30 * 60000)) {
    if (job.payload.nudged || job.kind === 'turn') continue;
    const msg = job.state === 'running' ? '还在处理中。' : '还需要你看一下。';
    db.tx(() => {
      db.run('UPDATE jobs SET payload=? WHERE id=?', JSON.stringify({ ...job.payload, nudged: true }), job.id);
      db.say(job.space, 'assistant', '「' + job.title + '」' + msg, null, { related: job.id });
    });
    engine.alert(job);
  }
}
