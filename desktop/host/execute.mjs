import { periodText } from './schedule.mjs';
import { reviewRetry } from '../vendor/minimax/bunny-core.js';
import { runAssignment } from './rework.mjs';
import { connected } from './worklines.mjs';
import { contextualJob, synthesize } from './coordinator.mjs';
import { runComputer } from './computer.mjs';
// Only committed, approved jobs can reach external effects. Final results
// are written to the conversation that created them, even after navigation.
import { columnIssue } from './documents.mjs';
import { ensure, InputError } from '../shared/spec.mjs';
import { address } from '../shared/policy.mjs';
import { sensitive } from '../shared/content.mjs';
import { prepareStep, materialize, formats, fmt } from './actions.mjs';
import { watchStamp } from './files.mjs';

export async function execute(engine, job, signal) {
  const db = engine.db,
    p = job.payload;
  ensure(connected(db, job.space, p.root, p.line), '项目已更改，本次任务已停止。');
  ensure(!p.needsApproval || p.approved, '尚未确认本次工作。');
  const check = () => {
    signal.throwIfAborted();
    ensure(!engine.closed, '应用正在退出。');
  };
  const finish = (state, msg, meta = {}) => {
    check();
    const last = db.finish(db.job(job.id), state, msg, meta);
    engine.alert(last);
  };
  check();
  if (job.kind === 'launch') {
    const result = await engine.device.launch(p.app, signal);
    finish(result.verified ? 'done' : 'attention', result.body);
  } else if (job.kind === 'link' || job.kind === 'search') {
    ensure(p.approved, '本次访问需要确认。');
    await engine.device.openWeb(address(p.url));
    finish('done', '网址已交给默认浏览器。页面内容需要在浏览器里查看。');
  } else if (job.kind === 'computer') {
    ensure(p.approved && p.needsApproval, '电脑操作需要明确批准。');
    const report = await runComputer({
      engine,
      job,
      signal,
      progress: (note, goal, operation) => {
        check();
        const latest = db.job(job.id);
        const payload = operation ? { ...latest.payload, operation } : latest.payload;
        if (goal) {
          db.tx(() => {
            const title =
              (p.target === 'browser' ? '网页操作' : '电脑操作') +
              ' · ' +
              goal.replace(/\s+/gu, ' ').slice(0, 48);
            db.run('UPDATE jobs SET title=? WHERE id=?', title, job.id);
            db.change(latest, 'running', note, { ...payload, goal, title });
            db.say(job.space, 'user', '改口 · ' + goal, null, { noMemory: true });
          });
        } else db.change(latest, 'running', String(note).slice(0, 240), payload);
        engine.signal();
      },
    });
    ensure(report?.summary && !sensitive(report.summary), '没有可展示的电脑操作结果。');
    const headline = report.headline || report.summary;
    const uncertain = db.job(job.id).payload.operation?.pending;
    finish(
      report.attention ? 'attention' : 'done',
      uncertain ? headline + ' 最后一步可能已生效，请先核对。' : headline,
      {
        receipts: report.receipts,
        links: report.links,
        quote: report.quote,
      },
    );
  } else if (['document', 'compose', 'report'].includes(job.kind)) {
    const isReport = job.kind === 'report';
    let sources,
      plan = p,
      review,
      revision;
    const columns = doc =>
      doc.format === 'sheet' &&
      columnIssue(p.onlyFields, [{ path: 'sheet.tsv', afterReadFromDisk: doc.content }]);
    const attempts = [],
      budget = { review: { reportKey: job.id } };
    if (job.kind === 'document') {
      const excess = columns(plan);
      if (excess) review = { pass: false, note: excess };
    }
    if (job.kind !== 'document') {
      for (let round = 1; ; round++) {
        check();
        if (revision) {
          db.change(db.job(job.id), 'running', '正在按照复核意见修订汇总', { ...p, attempts });
          engine.signal();
        }
        sources = await synthesize(engine, job, signal, revision);
        check();
        plan = isReport
          ? { format: 'report', content: sources.content }
          : prepareStep({ ...p, kind: 'document', content: sources.content }, engine.now());
        db.change(db.job(job.id), 'checking', '正在逐项核对成品与原始资料', { ...p, attempts });
        engine.signal();
        let retryable = true;
        try {
          const excess = columns(plan);
          review = excess
            ? { pass: false, note: excess }
            : await engine.luna.reviewComposition(
                {
                  request: sources.request,
                  goal: sources.goal,
                  format: plan.format,
                  items: sources.items,
                  content: plan.content,
                },
                signal,
              );
          ensure(!sensitive(review.note), '汇总复核包含敏感内容。');
        } catch {
          retryable = false;
          review = { pass: false, note: '成品复核未能完成。请先检查草稿，或重新汇总。' };
        }
        check();
        // An answer may have taken minutes. Compare the same project inputs
        // and on-disk deliveries again before publishing or paying for repair.
        await sources.verify();
        check();
        attempts.push({ round, passed: review.pass, review });
        const retry = reviewRetry(budget, retryable && !review.pass && round <= (p.repairLimit || 0));
        if (!retry.retry) break;
        budget.reviewRetries = retry.reviewRetries;
        revision = { draft: plan.content, feedback: review.note };
      }
    }
    if (isReport) {
      const missing = sources.failed.map(item => item.title);
      const body = review.pass ? plan.content : '汇总未通过复核，请查看各项工作。\n' + review.note;
      const state = review.pass && !missing.length ? 'done' : 'attention';
      db.tx(() => {
        const updated = db.change(db.job(job.id), 'checking', '已取得汇报复核结果', {
          ...p,
          review,
          attempts,
        });
        db.finish(updated, state, body + (missing.length ? '\n\n尚未通过　' + missing.join('、') : ''), {
          links: sources.links,
          noMemory: p.noMemory,
        });
      });
      engine.alert(job);
      return;
    }
    const file = await materialize(db.dir, plan);
    check();
    db.tx(() => {
      db.file(job, file.title, file.path, file.size, file.digest, file.meta);
      if (review) db.change(db.job(job.id), 'checking', '已取得成品复核结果', { ...p, review, attempts });
      db.finish(
        db.job(job.id),
        review && !review.pass ? 'attention' : 'done',
        review && !review.pass
          ? '已保留草稿，请核对。\n' + review.note
          : '已整理成' + (p.format === 'note' ? '' : ' ') + formats[p.format] + '，可以直接预览。',
        { links: sources?.links },
      );
    });
    engine.alert(job);
  } else if (job.kind === 'browse') {
    ensure(p.approved, '本次阅读需要确认。');
    const report = await engine.device.browse(
      engine.luna,
      p,
      signal,
      note => {
        check();
        db.change(db.job(job.id), 'running', note);
        engine.signal();
      },
      frame => engine.previews?.open(job, signal, frame),
    );
    finish(report.done ? 'done' : 'attention', report.answer, { links: report.links, quote: report.quote });
  } else if (job.kind === 'research') {
    ensure(!sensitive(p.question), '不向搜索服务发送疑似凭证。');
    const report = await engine.luna.research(p.question, signal);
    finish('done', report.output, { links: report.citations });
  } else if (job.kind === 'routine') {
    ensure(p.root && p.approved && p.at > engine.now(), '项目计划需要有效的授权、时间和目录。');
    finish(
      'scheduled',
      fmt(p.at) + ' 开始执行「' + job.title + '」，' + periodText(p) + '。结果留在交付区。',
    );
    engine.nextWatch = 0;
  } else if (job.kind === 'schedule' || job.kind === 'reminder') {
    ensure(job.kind !== 'schedule' || p.approved, '计划查询需要先确认。');
    const action = job.kind === 'schedule' ? '会查询并发来结果' : '会提醒你';
    finish(
      'scheduled',
      fmt(p.at) + ' ' + action + (p.repeat === 'once' ? '。' : '，之后' + periodText(p) + '重复。'),
    );
    engine.nextWatch = 0;
  } else if (job.kind === 'digest') {
    ensure(p.approved && connected(db, job.space, p.root, p.line), '分析范围已变化。');
    const report = await engine.luna.explainChange(p.change, signal);
    check();
    ensure(!sensitive(report.answer), '不显示可能包含凭证的分析结果。');
    const current = db.job(job.id);
    db.change(current, 'running', '已核对引用的原文', { ...p, change: undefined });
    finish('done', p.file + ' 有更新。\n' + report.answer, { quote: report.quote, private: true });
  } else if (job.kind === 'watch') {
    ensure(p.root, '请先点“+”关联项目，告诉我需要跟进的文件名。');
    ensure(!(p.explain || p.onFailure) || p.approved, '文件变化分析需要先确认。');
    const stamp = await watchStamp(
      p.root,
      p.file,
      null,
      p.explain,
      p.event === 'build',
      engine.device.remoteSnapshot,
      signal,
    );
    check();
    if (p.event === 'exists' && stamp.signature !== '-')
      return finish('done', '已核对，' + p.file + ' 目前存在，共 ' + stamp.size + ' 字节。');
    job.payload.stamp = stamp;
    db.change(job, 'scheduled', '等待文件更新', job.payload);
    finish(
      'scheduled',
      '正在' +
        (p.ongoing ? '持续' : '') +
        '跟进 ' +
        p.file +
        '，' +
        (p.explain ? '有变化会在这里告诉你改了什么。' : '有结果会在这里告诉你。'),
    );
    engine.nextWatch = 0;
  } else if (job.kind === 'assignment') {
    return runAssignment(
      engine,
      job.payload.reviewOnly ? job : await contextualJob(db, job, engine.device?.remoteSnapshot, signal),
      signal,
    );
  } else throw new InputError('这项工作没有可用的执行器。');
}
