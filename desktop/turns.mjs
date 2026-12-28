// Model turns resolve references in a conversation before publishing any work.
// All work creation, memory proposals and messages commit together.
import { ensure, text } from './lib/spec.js';
import { verifiedFile, asText } from './files.mjs';
import { sensitive } from './store.mjs';
import { directLaunch, prepareStep, dueTime, fmt } from './actions.mjs';
import { scheduled } from './shared.mjs';

const changes = {
  stop: '取消',
  continue: '恢复',
  pause: '暂停',
  snooze: '延后 15 分钟提醒',
  reschedule: '更改时间',
};
const mutable = (j, action) =>
  j &&
  (action === 'stop'
    ? ['scheduled', 'paused', 'queued', 'waiting', 'running', 'checking'].includes(j.state)
    : action === 'pause'
      ? j.state === 'scheduled'
      : action === 'continue'
        ? j.state === 'paused'
        : action === 'snooze'
          ? j.kind === 'reminder' && ['done', 'scheduled'].includes(j.state)
          : action === 'reschedule' && ['reminder', 'schedule'].includes(j.kind) && scheduled(j));

export function resolveReference(engine, space, ref) {
  const db = engine.db;
  if (ref.job) {
    const job = db.job(ref.job);
    ensure(
      job.space === space.id && !['turn', 'forget', 'legacy', 'digest'].includes(job.kind),
      '这项工作不能在这里引用。',
    );
    ensure(!job.payload.root || job.payload.root === space.root, '关联项目已更改。请先切回原来的项目。');
    ensure(!sensitive(job.title), '这项工作可能包含敏感信息，不能直接引用。');
    if (ref.file) {
      const f = db.get(
        'SELECT id,title FROM files WHERE id=? AND space=? AND job=?',
        ref.file,
        space.id,
        job.id,
      );
      ensure(f, '这份交付不属于所选工作。');
      return { job: job.id, file: f.id, title: f.title };
    }
    return { job: job.id, title: job.title };
  }
  const m = db.get(
    'SELECT body,extra FROM messages WHERE space=? AND n=? AND n>?',
    space.id,
    ref.message,
    space.since,
  );
  ensure(m && !JSON.parse(m.extra).private && !sensitive(m.body), '这条消息已退出当前上下文。');
  return { message: ref.message, title: m.body.replace(/\s+/g, ' ').slice(0, 65) };
}
export function submit(engine, space, a) {
  const db = engine.db;
  const goal = text(a.goal, 7000, '消息');
  ensure(!sensitive(goal), '消息可能包含密码、密钥或验证码。请删除后再发。');
  ensure(
    db.get("SELECT COUNT(*) AS count FROM jobs WHERE kind='turn' AND state='queued'").count < 12,
    '待回复消息较多，请稍等。',
  );
  const reference = a.reference ? resolveReference(engine, space, a.reference) : undefined;
  const attachment = a.attachment ? engine.device.take(a.attachment, space.id) : undefined;
  ensure(!a.attachment || attachment, '附件已过期，请重新选择。');
  const id = db.tx(() => {
    const n = db.say(space.id, 'user', goal, null, { filename: attachment?.name, reference });
    return db.create(
      space.id,
      'turn',
      '对话',
      'queued',
      { n, reference, attachment: !!attachment, root: space.root },
      '正在排队',
    ).id;
  });
  if (reference) engine.references.delete(space.id);
  if (attachment) engine.uploads.set(id, attachment);
  return id;
}
export function confirmChange(engine, job) {
  const db = engine.db,
    p = job.payload;
  const result = db.tx(() => {
    if (job.kind === 'forget') {
      const m = db.memories(job.space).find(m => m.id === p.memoryId);
      if (!m) return db.finish(job, 'stopped', '这条记忆已变更，未再次操作。');
      db.updateMemory(p.memoryId);
      // Exclude the confirmation itself from future retrieval and search snippets.
      db.change(job, 'running', '正在更新记忆', {});
      return db.finish(db.job(job.id), 'done', '已忘记这条记忆，原聊天记录仍留在本机。', { private: true });
    }
    const j = db.job(p.ref);
    if (j.space !== job.space || j.rev !== p.refRev || !mutable(j, p.action))
      return db.finish(job, 'stopped', '对应工作已有变化，未执行原先的更改。');
    if (p.action === 'stop') engine.stop(j);
    else if (p.action === 'reschedule') {
      ensure(p.at > engine.now(), '预定时间已过，请重新指定。');
      db.change(j, j.state, '下次时间已改为 ' + fmt(p.at), { ...j.payload, at: p.at });
    } else if (p.action === 'snooze') {
      db.create(
        j.space,
        'reminder',
        j.title,
        'scheduled',
        { repeat: 'once', at: engine.now() + 900000 },
        '15 分钟后提醒',
      );
      if (j.state === 'scheduled' && j.payload.repeat === 'once') engine.stop(j);
    } else
      db.change(j, p.action === 'pause' ? 'paused' : 'scheduled', p.action === 'pause' ? '已暂停' : '继续跟进');
    return db.finish(
      job,
      'done',
      p.action === 'reschedule' ? '下次时间已改为 ' + fmt(p.at) + '。' : '已' + job.title + '。',
    );
  });
  engine.nextWatch = 0;
  return result;
}
// A quoted delivery is a specific revision, not a fuzzy lookup by title.
// Keep unrelated messages and summaries out of this turn entirely.
async function turnContext(engine, thread, p, input) {
  const db = engine.db,
    space = thread.id;
  const ref = p.reference && resolveReference(engine, thread, p.reference);
  const cited = ref?.job ? db.job(ref.job) : null;
  const activities = ref ? (cited ? [cited] : []) : db.activities(space);
  const context = db.context(space, p.n, activities);
  const since = db.get('SELECT ts FROM messages WHERE n=?', thread.since)?.ts || 0;
  let prior;
  if (ref) {
    context.recent = [];
    context.earlier = '';
    if (cited) {
      const files = db
        .all('SELECT * FROM files WHERE space=? AND job=? ORDER BY ts,rowid', space, cited.id)
        .filter(f => !ref.file || f.id === ref.file);
      const evidence = [];
      let budget = 18000;
      for (const f of files) {
        const meta = JSON.parse(f.meta);
        const bytes = await verifiedFile(f);
        const content = meta.preview ?? asText(bytes);
        ensure(!sensitive(content), '这份交付可能包含敏感信息，未发送。');
        const excerpt = content.slice(0, Math.min(budget, 12000));
        evidence.push({ name: f.title, text: excerpt, truncated: excerpt.length < content.length });
        budget -= excerpt.length;
      }
      context.replyTo = { ...context.activity[0], result: cited.note.slice(0, 2000), files: evidence };
      if (files.length && cited.kind === 'assignment' && ['done', 'attention'].includes(cited.state))
        prior = cited;
    } else
      context.replyTo = {
        message: db.get('SELECT body FROM messages WHERE n=?', ref.message).body.slice(0, 7000),
      };
  } else {
    prior = db.get(
      "SELECT j.id,j.title FROM jobs j WHERE j.space=? AND j.kind='assignment' AND j.state IN ('done','attention') AND j.ts>? AND EXISTS(SELECT 1 FROM files f WHERE f.job=j.id) ORDER BY j.updated DESC,j.rowid DESC LIMIT 1",
      space,
      since,
    );
    if (/上[一次份张个]|刚才|改成|改为|沿用|接着|加一|这[个份张]/.test(input)) {
      const latest = db.get(
        'SELECT * FROM files WHERE space=? AND job IS NOT NULL AND ts>? ORDER BY ts DESC,rowid DESC LIMIT 1',
        space,
        since,
      );
      const content = latest && JSON.parse(latest.meta).preview;
      if (content) {
        await verifiedFile(latest);
        context.previousDocument = { name: latest.title, text: content.slice(0, 6500) };
      }
    }
  }
  if (prior && db.job(prior.id).payload.root === thread.root)
    context.previousWork = {
      title: prior.title,
      files: db
        .all('SELECT id,title FROM files WHERE job=?', prior.id)
        .filter(f => !ref?.file || f.id === ref.file)
        .map(f => f.title),
    };
  return { context, ref, cited, activities, prior };
}
export async function route(engine, job, signal) {
  const db = engine.db,
    p = job.payload,
    thread = db.thread(job.space),
    settings = db.settings();
  ensure(p.root === thread.root && p.n > thread.since, '对话或项目已更改，请重新发送。');
  const input = db.get('SELECT body FROM messages WHERE n=?', p.n).body;
  const epoch = db.pref('epoch');
  const upload = engine.uploads.get(job.id);
  engine.uploads.delete(job.id);
  ensure(!p.attachment || upload, '上一次会话的附件已释放，请重新选择并发送。');
  const memories = db.memories(job.space);
  const { context, ref, cited, activities, prior } = await turnContext(engine, thread, p, input);
  if (upload) context.userAttachment = upload;
  signal.throwIfAborted();
  ensure(
    !engine.closed && epoch === db.pref('epoch') && db.thread(job.space).root === p.root,
    '对话或项目已更改，请重新发送。',
  );
  const plan = await engine.luna.plan(context, input, signal, engine.now());
  signal.throwIfAborted();
  if (engine.closed) return;
  const current = db.thread(job.space);
  ensure(current.root === p.root && epoch === db.pref('epoch'), '在回复期间项目或记忆已变更，请重新发送。');
  const steps = plan.steps.map(step => prepareStep(step, engine.now()));
  const jobs = [];
  db.tx(() => {
    const remembered = db.remember(job.space, p.n, plan.remember, epoch);
    db.change(job, 'done', '已回复', {
      n: p.n,
      attachment: !!p.attachment,
      ack: plan.intentOnly ? plan.reply : undefined,
    });
    if (!plan.intentOnly)
      db.say(job.space, 'assistant', plan.reply, job.id, { remembered, reference: cited ? ref : undefined });
    for (const step of steps) {
      const payload = { ...step };
      if (step.kind === 'manage') {
        const item = activities[step.item - 1];
        ensure(item && mutable(item, step.action), '这项工作当前无法这样更改，请在活动中核对。');
        ensure(!cited || item.id === cited.id, '引用和操作目标不一致，未更改任何工作。');
        payload.ref = item.id;
        payload.refRev = item.rev;
        payload.title = step.title = changes[step.action] + '「' + item.title + '」';
        if (step.action === 'reschedule') payload.at = dueTime(step.when, engine.now());
        payload.content = payload.at ? '下次时间将改为 ' + fmt(payload.at) : '仅调整这项工作。';
      } else if (step.kind === 'forget') {
        const m = memories[step.item - 1];
        ensure(m && context.memory[step.item - 1] === m.fact, '这条记忆已变化，请打开记忆核对。');
        payload.title = step.title = '忘记一条记忆';
        payload.memoryId = m.id;
        payload.content = m.fact;
      }
      if (['assignment', 'watch'].includes(step.kind)) {
        payload.root = thread.root;
        if (step.kind === 'assignment') {
          payload.original = input;
          if (step.continueLast && context.previousWork) {
            payload.previous = prior.id;
            payload.previousFile = ref?.file;
          }
          payload.context = [settings.instructions, ...context.memory.slice(0, 8)]
            .filter(Boolean)
            .join('\n')
            .slice(0, 1400);
          payload.inputAttachment = upload?.image ? undefined : upload;
        }
      }
      const wait =
        settings.review ||
        ['link', 'browse', 'search', 'schedule', 'manage', 'forget'].includes(step.kind) ||
        (step.kind === 'watch' && step.explain) ||
        (step.kind === 'launch' && !directLaunch(step, input)) ||
        (step.kind === 'research' &&
          !/搜索|搜一下|查[询查找一]|调研|上网|联网|检索|最新|research|search/i.test(input));
      const note = wait
        ? step.kind === 'schedule'
          ? '确认后会按计划查询公开资料，使用模型额度。'
          : step.kind === 'watch' && step.explain
            ? (step.ongoing ? '持续' : '下次') +
              '跟进文件变化。变更前后的文本片段将发给 OpenAI 分析，使用模型额度。'
            : step.kind === 'browse'
              ? '使用独立浏览器，最多阅读 4 个同站公开网页。相关文字将交给模型。'
              : '请核对本次操作。'
        : '准备处理';
      if (wait) payload.needsApproval = true;
      const next = db.create(job.space, step.kind, step.title, wait ? 'waiting' : 'queued', payload, note);
      jobs.push(next);
      db.say(job.space, 'assistant', note, next.id, {
        remembered: plan.intentOnly && jobs.length === 1 ? remembered : 0,
        private: step.kind === 'forget',
        reference: cited ? ref : undefined,
      });
    }
  });
  if (jobs.some(j => j.state === 'waiting')) engine.alert(job);
  compact(engine, job.space);
}
function compact(engine, space) {
  const db = engine.db;
  if (engine.compacting.has(space) || !db.settings().memory || !engine.luna.ready) return;
  const row = db.thread(space),
    epoch = db.pref('epoch');
  const history = db.all(
    'SELECT n,role,body,extra FROM messages WHERE space=? AND n>? ORDER BY n LIMIT 34',
    space,
    Math.max(row.since, row.cursor),
  );
  if (history.length < 32) return;
  const old = history.slice(0, 20);
  const log = old
    .filter(r => !JSON.parse(r.extra).private)
    .map(r => ({ role: r.role, body: r.body.slice(0, 650) }));
  const marker = old.at(-1).n;
  const id = 'compact-' + space;
  const c = new AbortController();
  engine.inflight.set(id, c);
  engine.compacting.add(space);
  engine.run(
    (async () => {
      const memo = log.length
        ? await engine.luna.compact({ previous: row.summary, log }, c.signal)
        : row.summary;
      if (
        engine.closed ||
        c.signal.aborted ||
        db.pref('epoch') !== epoch ||
        !db.settings().memory ||
        sensitive(memo)
      )
        return;
      db.run('UPDATE spaces SET summary=?,cursor=? WHERE id=? AND cursor=?', memo, marker, space, row.cursor);
    })()
      .catch(() => {})
      .finally(() => {
        engine.inflight.delete(id);
        engine.compacting.delete(space);
        engine.signal();
      }),
  );
}
