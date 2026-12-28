// Only committed, approved jobs can reach external effects. Final results
// are written to the conversation that created them, even after navigation.
import { ensure, InputError } from './lib/spec.js';
import { address } from './lib/policy.js';
import { sensitive } from './store.mjs';
import { materialize, formats, repeatNames, fmt } from './actions.mjs';
import { watchStamp } from './files.mjs';

export async function execute(engine, job, signal) {
  const db = engine.db,
    p = job.payload;
  ensure(!p.root || p.root === db.thread(job.space).root, '项目已更改，本次任务已停止。');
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
  } else if (job.kind === 'document') {
    const file = await materialize(db.dir, p);
    check();
    db.tx(() => {
      db.file(job, file.title, file.path, file.size, file.digest, file.meta);
      db.finish(
        db.job(job.id),
        'done',
        '已整理成' + (p.format === 'note' ? '' : ' ') + formats[p.format] + '，可以直接预览。',
      );
    });
    engine.alert(job);
  } else if (job.kind === 'browse') {
    ensure(p.approved, '本次阅读需要确认。');
    const report = await engine.device.browse(engine.luna, p, signal, note => {
      check();
      db.change(db.job(job.id), 'running', note);
      engine.signal();
    });
    finish(report.done ? 'done' : 'attention', report.answer, { links: report.links, quote: report.quote });
  } else if (job.kind === 'research') {
    ensure(!sensitive(p.question), '不向搜索服务发送疑似凭证。');
    const report = await engine.luna.research(p.question, signal);
    finish('done', report.output, { links: report.citations });
  } else if (job.kind === 'schedule' || job.kind === 'reminder') {
    ensure(job.kind !== 'schedule' || p.approved, '计划查询需要先确认。');
    const action = job.kind === 'schedule' ? '会查询并发来结果' : '会提醒你';
    finish(
      'scheduled',
      fmt(p.at) + ' ' + action + (p.repeat === 'once' ? '。' : '，之后' + repeatNames[p.repeat] + '重复。'),
    );
    engine.nextWatch = 0;
  } else if (job.kind === 'digest') {
    ensure(p.approved && p.root === db.thread(job.space).root, '分析范围已变化。');
    const report = await engine.luna.explainChange(p.change, signal);
    check();
    ensure(!sensitive(report.answer), '不显示可能包含凭证的分析结果。');
    const current = db.job(job.id);
    db.change(current, 'running', '已核对引用的原文', { ...p, change: undefined });
    finish('done', p.file + ' 有更新。\n' + report.answer, { quote: report.quote, private: true });
  } else if (job.kind === 'watch') {
    ensure(p.root, '请先点“+”关联项目，告诉我需要跟进的文件名。');
    ensure(!p.explain || p.approved, '文件变化分析需要先确认。');
    const stamp = await watchStamp(p.root, p.file, null, p.explain);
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
    const progress = note => {
      check();
      const latest = db.job(job.id);
      db.change(latest, 'running', note);
      engine.signal();
    };
    const prior = p.previous
      ? db
          .all('SELECT * FROM files WHERE job=? AND space=?', p.previous, job.space)
          .filter(f => !p.previousFile || p.previousFile === f.id)
      : [];
    ensure(!p.previous || prior.length, '所引版本已经不可用，请重新选择。');
    const result = await engine.worker.run(job, signal, progress, prior);
    check();
    const payload = { ...p, results: result.results, use: result.use, changes: result.delta };
    delete payload.inputAttachment;
    const verifying = db.change(db.job(job.id), 'checking', '正在独立复核交付结果', payload);
    engine.signal();
    let verdict;
    if (result.eligible && (result.evidenceFiles.length || result.sources.length)) {
      try {
        verdict = await engine.luna.judge(p, result, signal);
      } catch {
        verdict = { pass: false, note: '文件检查完成，独立复核未能完成。请查看交付内容。' };
      }
      check();
    }
    if (result.eligible && !verdict) verdict = { pass: false, note: '缺少可独立复核的原文，需手动核对。' };
    const passed = result.eligible && verdict?.pass === true;
    const summary = [
      passed ? result.summary : '这项工作还需要核对。',
      result.limitation,
      result.use?.sampled ? '文件较长，独立复核只覆盖了部分原文。' : '',
      !verdict?.pass && verdict?.note,
      result.files.length && p.root ? '文件已放在这里，确认后才会写回项目。' : '',
    ]
      .filter(Boolean)
      .join('\n\n');
    db.tx(() => {
      for (const f of result.files) {
        const { path, size, digest, ...details } = f;
        db.file(job, f.relative, path, size, digest, details);
      }
      const latest = db.change(verifying, 'checking', result.eligible ? '已核对本轮执行证据' : '证据不足', {
        ...payload,
        review: verdict,
      });
      db.finish(latest, passed ? 'done' : 'attention', summary);
    });
    engine.alert(job);
  } else throw new InputError('这项工作没有可用的执行器。');
}
