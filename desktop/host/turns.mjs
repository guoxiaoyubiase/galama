import { turnTools } from './tools.mjs';
import { changesSinceReply } from './state.mjs';
import { onboarding } from './onboarding.mjs';
import { currentLine, namedDelivery } from './recall.mjs';
import { conversation } from './conversation.mjs';
import { skillName, listSkills } from '../shared/skills.mjs';
import { parts } from '../shared/attachments.mjs';
import { retain, openAsset } from './assets.mjs';
import { nativeMention, routeSession } from './session-request.mjs';
import { connected, lineInput, projects } from './worklines.mjs';
import { dispatchPayload } from './dispatch.mjs';
import {
  canHandoff,
  handoffScope,
  sameHandoff,
  dependencyLinks,
  blockedState,
  pauseWork,
  repeatAssignment,
  settleHandoff,
  offerOperation,
  setLine,
} from './coordinator.mjs';
// Model turns resolve references in a conversation before publishing any work.
// All work creation, memory proposals and messages commit together.
import { ensure, text } from '../shared/spec.mjs';
import { verifiedFile, asText } from './files.mjs';
import { sensitive } from '../shared/content.mjs';
import { prepareStep, dueTime, fmt } from './actions.mjs';
import { timing, firstOccurrence, nextOccurrence, periodText } from './schedule.mjs';
import { scheduled } from '../shared/labels.mjs';

const actionLabels = {
  handoff: '交接',
  stop: '取消',
  continue: '恢复',
  pause: '暂停',
  snooze: '延后 15 分钟提醒',
  reschedule: '更改时间',
};
const mutable = (j, action) =>
  j &&
  j.kind !== 'session' &&
  (action === 'handoff'
    ? canHandoff(j)
    : action === 'stop'
      ? ['scheduled', 'paused', 'queued', 'waiting', 'running', 'checking', 'blocked'].includes(j.state)
      : action === 'pause'
        ? j.state === 'scheduled' ||
          (j.kind === 'assignment' && ['blocked', 'queued', 'running', 'checking'].includes(j.state))
        : action === 'continue'
          ? j.state === 'paused' ||
            (j.kind === 'assignment' &&
              (j.state === 'interrupted' ||
                (j.state === 'failed' && (j.draftCount || j.payload?.checkpoint?.files?.length))))
          : action === 'snooze'
            ? j.kind === 'reminder' && ['done', 'scheduled'].includes(j.state)
            : action === 'reschedule' &&
              ['reminder', 'schedule', 'routine'].includes(j.kind) &&
              scheduled(j));

export function resolveReference(engine, space, ref) {
  const db = engine.db;
  if (ref.job) {
    const job = db.job(ref.job);
    ensure(
      job.space === space.id && !['turn', 'forget', 'legacy', 'digest'].includes(job.kind),
      '这项工作不能在这里引用。',
    );
    if (job.kind === 'session') {
      ensure(
        job.payload.link && !ref.file && !['waiting', 'archived'].includes(job.state),
        '请先选择有效的原生任务。',
      );
      return { job: job.id, title: '追加到 ' + job.title, native: true };
    }
    ensure(connected(db, space.id, job.payload.root), '关联项目已更改。请先切回原来的项目。');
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
// Only reconstruct a draft on a local user gesture. Never enqueue a new
// turn, pick a similarly named file, read a path or replay a previous grant.
export function recoverTurn(engine, space, a) {
  const { db } = engine;
  const job = db.job(a.id),
    p = job.payload;
  ensure(
    job.space === space.id &&
      db.pref('current') === space.id &&
      job.rev === a.rev &&
      job.kind === 'turn' &&
      p.attachment &&
      !p.provider &&
      ['failed', 'stopped', 'interrupted'].includes(job.state) &&
      p.n > space.since &&
      p.root === space.root &&
      (p.pin || null) === (db.pref('pin:' + space.id) || null) &&
      JSON.stringify(p.bindings) === JSON.stringify(projects(db, space.id)),
    '原对话、事项或项目已有变化，请核对后重新添加。',
  );
  ensure(!engine.references.has(space.id), '请先处理输入框中的引用。');
  const message = db.get(
    "SELECT body,extra FROM messages WHERE space=? AND n=? AND role='user'",
    space.id,
    p.n,
  );
  const extra = message && JSON.parse(message.extra);
  ensure(
    extra && !extra.private && !extra.provider && !sensitive(message.body) && extra.filename,
    '请重新添加附件后发送。',
  );
  const manifest = extra.files || [{ name: extra.filename }];
  const stored = db.all('SELECT id,title FROM assets WHERE space=? AND n=? ORDER BY rowid', space.id, p.n);
  // Don't fall back to a stale in-memory copy of a removed or revoked asset.
  if (stored.length) {
    const settings = db.settings();
    ensure(
      settings.memory && settings.retainAttachments && stored.length === manifest.length,
      '还原范围已更改。请重新添加完整附件。',
    );
  }
  const files = manifest.map(({ id, name }, i) => {
    if (!stored.length) return { id, title: name };
    ensure(stored[i].title === name && (!id || id === stored[i].id), '这组附件已经改变。请重新添加。');
    return openAsset(db, space.id, stored[i].id);
  });
  return {
    goal: message.body,
    reference: p.reference && resolveReference(engine, space, p.reference),
    n: p.n,
    files,
  };
}

export function submit(engine, space, a, provider) {
  const db = engine.db;
  const goal = text(a.goal, 7000, '消息');
  ensure(!sensitive(goal), '消息可能包含密码、密钥或验证码。请删除后再发。');
  ensure(
    db.get("SELECT COUNT(*) AS count FROM jobs WHERE kind='turn' AND state='queued'").count < 12,
    '待回复消息较多，请稍等。',
  );
  const reference = a.reference ? resolveReference(engine, space, a.reference) : undefined;
  if (reference?.native)
    ensure(
      !provider && !a.attachment && Number.isInteger(a.windowId) && engine.device?.sessions,
      '引用原生任务只支持在本机发送文字。',
    );
  const attachment = a.attachment ? engine.device.take(a.attachment, space.id) : undefined;
  ensure(!a.attachment || attachment, '附件已过期，请重新选择。');
  const native =
    !provider &&
    (!reference || reference.native) &&
    !attachment &&
    Number.isInteger(a.windowId) &&
    !!engine.device?.sessions &&
    (reference?.native || (!skillName(goal)?.startsWith('/') && nativeMention(goal)));
  const id = db.tx(() => {
    const n = db.say(space.id, 'user', goal, null, {
      filename:
        attachment &&
        parts(attachment)
          .map(f => f.name)
          .join('、'),
      files: attachment && parts(attachment).map(({ id, name }) => ({ id: id || a.attachment, name })),
      reference,
      provider,
      ...(native ? { private: true, noMemory: true } : {}),
    });
    if (!provider)
      for (const file of parts(attachment)) retain(db, space.id, n, file.id || a.attachment, file);
    return db.create(
      space.id,
      'turn',
      '对话',
      'queued',
      {
        n,
        reference,
        provider,
        native: native || undefined,
        desk:
          !provider && !native && !attachment && !reference && goal.length <= 1400
            ? engine.browserDesk?.intent(space.id, goal)
            : undefined,
        tools:
          !provider && !native && !reference?.native && Number.isInteger(a.windowId)
            ? turnTools(db, space.id, goal)
            : undefined,
        windowId: native || (!provider && skillName(goal)) ? a.windowId : undefined,
        attachment: !!attachment,
        root: space.root,
        pin: db.pref('pin:' + space.id),
        bindings: projects(db, space.id),
      },
      '正在排队',
    ).id;
  });
  if (reference) engine.references.delete(space.id);
  if (attachment) engine.uploads.set(id, attachment);
  return id;
}
function proposedSchedule(current, change) {
  if (!change.rule)
    return {
      ...current,
      at: change.at,
      regularAt: current.repeat === 'once' ? undefined : current.regularAt || current.at,
    };
  const { expression, timezone, maxRuns } = change.rule;
  return { ...current, repeat: 'cron', expression, timezone, maxRuns, at: change.at, regularAt: undefined };
}
function planTimeChange(engine, item, payload) {
  const { db } = engine,
    job = db.job(item.id);
  ensure(job.rev === item.rev, '这项工作刚刚变更，请核对新的计划。');
  const current = job.payload,
    now = engine.now();
  if (payload.expression) {
    const remaining = payload.remainingRuns;
    ensure(
      Number.isSafeInteger(remaining) && remaining >= -1 && remaining <= 10000,
      '请指定有效的剩余次数。',
    );
    const zone = payload.timezone;
    payload.rule = timing({
      repeat: 'cron',
      expression: payload.expression,
      timezone: zone === 'local' ? undefined : zone || current.timezone,
      maxRuns: remaining === -1 ? 0 : remaining ? (current.runCount || 0) + remaining : current.maxRuns,
    });
    payload.at = firstOccurrence(payload.rule, now);
  } else payload.at = dueTime(payload.when, now);
  const next = proposedSchedule(current, payload);
  const later = nextOccurrence(next, payload.at);
  const count = next.maxRuns ? next.maxRuns - (next.runCount || 0) : null;
  const details = [
    '原计划　' + periodText(current) + ' · 下次 ' + fmt(current.at),
    payload.rule
      ? '新计划　' + periodText(next) + (count ? ' · 剩余 ' + count + ' 次' : ' · 不限次数')
      : current.repeat === 'once'
        ? '更改本次时间'
        : '仅调整下一次，之后恢复原有周期',
    '本机时间　' + fmt(payload.at) + (later ? '、' + fmt(later) : ''),
    job.state === 'paused' && '工作仍将暂停，恢复后才执行。',
    job.kind !== 'reminder' && '每次执行都会使用模型额度。工作范围保持不变。',
  ];
  payload.content = details.filter(Boolean).join('\n');
  payload.line = current.line;
  payload.root = current.root;
}
export async function confirmChange(engine, job) {
  const db = engine.db;
  if (job.kind === 'manage' && job.payload.action === 'handoff') {
    const original = db.job(job.payload.ref);
    if (
      original.space === job.space &&
      sameHandoff(original, job.payload.refRev, job.payload.handoffScope) &&
      canHandoff(original)
    ) {
      const ready = await settleHandoff(engine, original, job.payload.addition);
      // Only advance the reference by our own pause + checkpoint. The
      // confirmation card itself must still be the one the user approved.
      ensure(!engine.closed && db.job(job.id).rev === job.rev, '交接已取消，请核对原任务。');
      job = { ...job, payload: { ...job.payload, refRev: ready.rev } };
    }
  }
  const p = job.payload;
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
    if (p.action === 'handoff') {
      const next = repeatAssignment(engine, j, p.addition, { confirmedHandoff: job });
      return db.finish(job, 'done', '已把补充要求交给「' + next.title + '」，可以在这里查看进度。', {
        related: next.id,
      });
    }
    if (p.action === 'stop') engine.stop(j);
    else if (j.kind === 'assignment' && p.action === 'pause') pauseWork(engine, j);
    else if (j.kind === 'assignment' && p.action === 'continue') repeatAssignment(engine, j);
    else if (p.action === 'reschedule') {
      ensure(p.at > engine.now(), '预定时间已过，请重新指定。');
      const updated = proposedSchedule(j.payload, p);
      const result =
        (p.rule ? '计划已改为 ' + periodText(updated) + '，' : '') +
        '下次时间为 ' +
        fmt(updated.at) +
        (j.state === 'paused' ? '，仍在暂停中' : '') +
        '。';
      db.change(j, j.state, result, updated);
      return db.finish(job, 'done', result, { related: j.id });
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
      db.change(
        j,
        p.action === 'pause' ? 'paused' : 'scheduled',
        p.action === 'pause' ? '已暂停' : '继续跟进',
      );
    return db.finish(job, 'done', '已' + job.title + '。');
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
  const active = cited?.payload.line || currentLine(db, space, p.n, p.pin, input);
  const activities = ref ? (cited ? [cited] : []) : db.activities(space, active);
  // Keep the approval fingerprints local, out of the model input.
  for (const item of activities) {
    if (item.kind === 'assignment' && item.state === 'running')
      item.handoffScope = handoffScope(db.job(item.id));
  }
  const context = db.context(space, p.n, activities, active);
  const scope = lineInput(db, space, active);
  const changes = !ref && context.memoryEnabled ? changesSinceReply(db, space, activities, scope) : null;
  if (changes?.lines.length) context.changes = changes.lines;
  context.projects = scope.projects;
  context.pinned = scope.pinned;
  context.worklines = scope.worklines;
  if (ref) {
    context.recall = [];
    context.recaps = [];
    context.workingState = [];
    context.worklines = [];
  }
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
      "SELECT j.id,j.title FROM jobs j WHERE j.space=? AND j.kind='assignment' AND j.state IN ('done','attention') AND j.ts>? AND (? IS NULL OR json_extract(j.payload,'$.line')=?) AND NOT EXISTS(SELECT 1 FROM messages m WHERE m.job=j.id AND (json_extract(m.extra,'$.noMemory') OR json_extract(m.extra,'$.private'))) AND EXISTS(SELECT 1 FROM files f WHERE f.job=j.id) ORDER BY j.updated DESC,j.rowid DESC LIMIT 1",
      space,
      since,
      active,
      active,
    );
    if (
      context.memoryEnabled &&
      !p.provider &&
      !/\.\w{1,14}/.test(input) &&
      /上[一次份张个]|刚才|改成|改为|沿用|接着|加一|这[个份张]/.test(input)
    ) {
      const latest = db.get(
        "SELECT f.* FROM files f JOIN jobs j ON j.id=f.job JOIN messages m ON m.job=j.id WHERE f.space=? AND f.ts>? AND (? IS NULL OR json_extract(j.payload,'$.line')=?) AND coalesce(json_extract(m.extra,'$.noMemory'),0)=0 AND coalesce(json_extract(m.extra,'$.private'),0)=0 ORDER BY f.ts DESC,f.rowid DESC LIMIT 1",
        space,
        since,
        active,
        active,
      );
      const content = latest && JSON.parse(latest.meta).preview;
      if (content) {
        await verifiedFile(latest);
        context.previousDocument = { name: latest.title, text: content.slice(0, 6500) };
      }
    }
  }
  if (prior && connected(db, space, db.job(prior.id).payload.root))
    context.previousWork = {
      title: prior.title,
      files: db
        .all('SELECT id,title FROM files WHERE job=?', prior.id)
        .filter(f => !ref?.file || f.id === ref.file)
        .map(f => f.title),
    };
  return { context, ref, cited, activities, prior, scope, changes };
}
export async function route(engine, job, signal) {
  const db = engine.db,
    p = job.payload,
    thread = db.thread(job.space);
  ensure(p.root === thread.root && p.n > thread.since, '对话或项目已更改，请重新发送。');
  const { body: input, extra } = db.get('SELECT body,extra FROM messages WHERE n=?', p.n);
  const noMemory = Boolean(JSON.parse(extra).noMemory);
  const epoch = db.epoch(job.space);
  const upload = engine.uploads.get(job.id);
  engine.uploads.delete(job.id);
  ensure(!p.attachment || upload, '上一次会话的附件已释放，请重新选择并发送。');
  if (
    p.native &&
    !p.provider &&
    !upload &&
    (!p.reference || p.reference.native) &&
    (await routeSession(engine, thread, job, input, signal))
  )
    return;
  const match = !noMemory && namedDelivery(db, thread, p, input);
  if (match?.choices) {
    // No paid call, file read or dispatch before the user chooses a version.
    db.tx(() => {
      db.change(job, 'done', '等你选择文件', { n: p.n });
      db.say(
        job.space,
        'assistant',
        '我找到了几份符合描述的交付。点开要用的版本，选择「引用这份文件」就能接着处理。',
        job.id,
        { choices: match.choices },
      );
    });
    return;
  }
  const selected = match?.reference ? { ...p, reference: match.reference } : p;
  const { context, ref, cited, activities, prior, scope, changes } = await turnContext(
    engine,
    thread,
    selected,
    input,
  );
  const name = !p.provider && skillName(input);
  if (name) {
    const bound = scope.selected.find(x => x.id === context.memoryLine);
    const roots = scope.roots.filter((_, i) => !bound?.projects.length || bound.projects.includes(i + 1));
    context.skill = await listSkills(engine.device, p.windowId, roots, name);
  }
  const memories = db.memories(job.space, context.memoryLine);
  if (!name && p.tools?.mode && !p.provider) context.preferredTool = p.tools.mode;
  if (upload) context.userAttachment = upload;
  signal.throwIfAborted();
  ensure(
    !engine.closed && epoch === db.epoch(job.space) && db.thread(job.space).root === p.root,
    '对话或项目已更改，请重新发送。',
  );
  const grant = p.provider
    ? db.get('SELECT grant_id FROM private_requests WHERE turn=?', job.id)?.grant_id
    : undefined;
  if (p.provider) ensure(grant && grant === db.pref('privateChat')?.id, '私聊已断开。');
  const history =
    context.memoryEnabled &&
    !ref &&
    !p.provider &&
    !p.native &&
    !noMemory &&
    !upload &&
    !name &&
    db.get(
      "SELECT 1 FROM messages WHERE space=? AND n>? AND n<? AND role IN ('user','assistant') LIMIT 1",
      thread.id,
      thread.since,
      p.n,
    )
      ? conversation(db, thread, p.n, context, { epoch, scope, signal, goal: input })
      : undefined;
  const guide = onboarding(db, p);
  const plan = p.desk
    ? engine.browserDesk.plan(job.space, p.desk, input)
    : await engine.luna.plan(context, input, signal, engine.now(), history, guide.instructions);
  signal.throwIfAborted();
  if (engine.closed) return;
  const settings = await engine.runtime.policy();
  signal.throwIfAborted();
  const current = db.thread(job.space);
  ensure(
    (!p.bindings || JSON.stringify(p.bindings) === JSON.stringify(projects(db, job.space))) &&
      current.root === p.root &&
      epoch === db.epoch(job.space),
    '在回复期间项目或记忆已变更，请重新发送。',
  );
  if (p.provider) ensure(grant === db.pref('privateChat')?.id, '私聊已断开。');
  const steps = plan.steps.map(step => prepareStep(step, engine.now()));
  const jobs = [];
  const sources = new Set(steps.flatMap(step => step.after || []));
  db.tx(() => {
    const details = { input, thread, settings, activities, cited, scope, context, prior, ref, upload, steps };
    changes?.commit();
    if (guide.report) db.pref('introducedReport', true);
    const active = cited?.payload.line || context.memoryLine;
    if (active) db.run('INSERT OR IGNORE INTO line_messages VALUES(?,?)', p.n, active);
    db.change(job, 'done', '已回复', {
      n: p.n,
      attachment: !!p.attachment,
      ack: plan.intentOnly ? plan.reply : undefined,
    });
    for (const step of steps) {
      const payload = dispatchPayload(engine, job, step, details, jobs);
      if (history?.used) {
        payload.needsApproval = true;
        payload.approval = ['已查阅历史对话，请核对本轮操作。', payload.approval].filter(Boolean).join('\n');
      }
      if (context.skill?.body) {
        payload.needsApproval = true;
        payload.approval = [
          (context.skill.command ? '已参考命令 ' : '已参考技能 @') +
            context.skill.name +
            '，请核对执行范围。',
          payload.approval,
        ]
          .filter(Boolean)
          .join('\n');
      }
      if (p.provider) {
        payload.grantId = grant;
        payload.needsApproval = true;
        payload.approval = ['来自配对的私聊，请在本机核对后确认。', payload.approval]
          .filter(Boolean)
          .join('\n');
      }
      if (sources.has(jobs.length + 1)) payload.intermediate = true;
      if (step.kind === 'assignment' && steps.length > 1) {
        payload.partOf = {
          number: jobs.length + 1,
          steps: steps.map(s => ({ kind: s.kind, title: s.title, after: s.after })),
        };
      }
      if (step.kind === 'manage') {
        const item = activities[step.item - 1];
        if (item?.kind === 'computer' && step.action === 'continue') {
          ensure(
            steps.length === 1 && !upload && !p.provider && (!cited || cited.id === item.id),
            '请单独确认要接续的本机操作。',
          );
          const old = db.job(item.id);
          ensure(old.space === job.space && old.rev === item.rev, '操作进度已变化，请先核对。');
          jobs.push(offerOperation(engine, old));
          continue;
        }
        ensure(item && mutable(item, step.action), '这项工作当前无法这样更改，请在活动中核对。');
        ensure(!cited || item.id === cited.id, '引用和操作目标不一致，未更改任何工作。');
        payload.ref = item.id;
        payload.refRev = item.rev;
        payload.title = step.title = actionLabels[step.action] + '「' + item.title + '」';
        if (step.action === 'reschedule') planTimeChange(engine, item, payload);
        else payload.content = '仅调整这项工作。';
        if (step.action === 'handoff' || (step.action === 'continue' && item.kind === 'assignment')) {
          // New continuation offers carry the full scope and go through
          // exactly the same one-confirmation handoff as a clarification.
          payload.action = 'handoff';
          ensure(steps.length === 1 && !upload, '请单独发送要交接的要求，不带附件。');
          const old = db.job(item.id),
            prev = old.payload;
          ensure(
            sameHandoff(old, item.rev, item.handoffScope) && connected(db, job.space, prev.root, prev.line),
            '原任务已变化，请核对进度。',
          );
          payload.refRev = old.rev;
          payload.handoffScope = handoffScope(old);
          payload.addition = text(input, 1600, '补充要求');
          payload.freshSession =
            /(?:换(?:一|另)?个?(?:新)?(?:任务|会话|人|代理|助手|agent)|(?:新开|另开|启用新|交给新|另一个|新的?)(?:一?个)?(?:任务|会话|代理|助手|agent)|重新接手|fresh (?:session|agent)|new (?:worker|agent|session))/i.test(
              input,
            );
          payload.line = prev.line;
          payload.root = prev.root;
          payload.content = [prev.prompt, prev.question, '补充要求　' + input].filter(Boolean).join('\n');
          payload.approval = [
            p.provider && '来自配对的私聊。',
            payload.freshSession
              ? '确认后换新会话接手，按原要求、已保存的草稿和本次补充继续。'
              : '确认后按原范围、已保存的草稿和本次补充继续。条件允许时沿用原会话。',
            old.state === 'running'
              ? '确认时先暂停原任务，核对当时能保留的最新草稿。'
              : prev.checkpoint?.files?.length &&
                '本机已有 ' + prev.checkpoint.files.length + ' 份草稿，执行前会重新核对。',
            prev.approval,
          ]
            .filter(Boolean)
            .join('\n');
          payload.needsApproval = true;
        }
      } else if (step.kind === 'forget') {
        const m = memories[step.item - 1];
        ensure(m && context.memory[step.item - 1] === m.fact, '这条记忆已变化，请打开记忆核对。');
        payload.title = step.title = '忘记一条记忆';
        payload.memoryId = m.id;
        payload.content = m.fact;
      }
      const state = blockedState(payload);
      const note = state === 'blocked' ? '等待前序交付' : payload.approval || '准备处理';
      const next = db.create(job.space, step.kind, step.title, state, payload, note);
      jobs.push(next);
    }
    const remembered = p.provider ? 0 : db.remember(job.space, p.n, plan.remember, epoch, active);
    if (!plan.intentOnly)
      db.say(job.space, 'assistant', plan.reply, job.id, {
        remembered,
        history: plan.history,
        reference: cited ? ref : undefined,
      });
    for (const [i, next] of jobs.entries()) {
      const { note } = next;
      const n = db.say(job.space, 'assistant', note, next.id, {
        noMemory,
        remembered: plan.intentOnly && i === 0 ? remembered : 0,
        history: plan.intentOnly && i === 0 ? plan.history : undefined,
        private: next.kind === 'forget',
        reference: cited ? ref : undefined,
      });
      setLine(db, next, n);
    }
    const report = dependencyLinks(jobs, job);
    if (report)
      db.create(
        job.space,
        'report',
        '汇总工作结果',
        'blocked',
        { ...report, n: p.n, noMemory },
        '等待各项交付',
      );
  });
  if (jobs.some(j => j.state === 'waiting')) engine.alert(job);
  compact(engine, job.space);
}
function compact(engine, space) {
  const db = engine.db;
  if (engine.compacting.has(space) || !db.settings().memory || !engine.luna.ready) return;
  const version = db.epoch(space, 'memoryVersion');
  const row = db.thread(space),
    epoch = db.epoch(space);
  const history = db.all(
    'SELECT n,role,body,extra FROM messages WHERE space=? AND n>? ORDER BY n LIMIT 34',
    space,
    Math.max(row.since, row.cursor),
  );
  if (history.length < 32) return;
  const old = history.slice(0, 20);
  const log = old
    .filter(r => !JSON.parse(r.extra).private && !JSON.parse(r.extra).noMemory && !sensitive(r.body))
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
        db.epoch(space) !== epoch ||
        db.epoch(space, 'memoryVersion') !== version ||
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
