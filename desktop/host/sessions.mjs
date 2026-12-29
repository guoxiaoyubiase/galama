import { readbackPlan } from './control-policy.mjs';
import { previewUrls } from '../shared/web-policy.mjs';
// Native task changes always get a local confirmation card, independent of
// the assistant's general approval mode. Receipt monitoring is read-only.
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import { folderStamp, projectFolder } from './files.mjs';
import { modelId } from './models.mjs';
import { ensure, safeError, text } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';

const names = {
  projectName: '重命名项目',
  projectPin: '置顶项目',
  move: '移动任务',
  create: '新建任务',
  send: '补充要求',
  interrupt: '停止本轮',
  pin: '置顶任务',
  archive: '归档任务',
  rename: '重命名',
  fork: '从消息分支',
};
function plain(value, limit, field) {
  const s = text(value, limit, field);
  ensure(!sensitive(s), '请先移除凭证或敏感信息。');
  return s;
}
function target(item) {
  return { id: text(item?.id, 300, '任务'), origin: text(item?.origin, 64, '任务来源') };
}
export async function desktopAction(engine, space, a, turn) {
  const request = input => engine.device.sessions(a.windowId, input, turn?.signal);
  ensure(Number.isInteger(a.windowId) && engine.device.sessions, '请在小狐娘主界面中操作。');
  let { op } = a,
    tracked;
  if (op === 'registerModel') {
    ensure(!turn && a.confirm === true && engine.db.pref('current') === space.id, '请在本机确认模型接入。');
    ensure(
      engine.luna.ready && a.model === engine.db.settings().workerModel,
      '请核对小狐娘的模型和密钥状态。',
    );
    return request({ op, approved: true, requestId: randomUUID(), model: modelId(a.model) });
  }
  if (op === 'projectAdd') {
    // The Window Host never receives a path supplied by a renderer or model.
    // Bind an explicit local pick to the exact directory until confirmation.
    ensure(!turn, '请从本机选择项目目录。');
    const db = engine.db;
    const picked = await engine.device.pickFolder({ mode: 'register' });
    if (!picked) return null;
    const register = await projectFolder(picked, db.dir);
    const title = plain(basename(register), 100, '项目名');
    ensure(!sensitive(register), '请选取不含敏感信息的项目目录。');
    const stamp = await folderStamp(register);
    ensure(
      !engine.closed && db.pref('current') === space.id && db.thread(space.id).since === space.since,
      '对话已变化，请重新选择。',
    );
    const approval =
      '项目目录　' +
      register +
      '\n只在 ZCode 左侧添加已有文件夹，不读取文件内容，不启动任务，也不会自动关联到对话。';
    return record(
      engine,
      space.id,
      '添加项目 · ' + title,
      'waiting',
      { op, requestId: randomUUID(), title, stamp, register, approval },
      approval,
    );
  }
  if (op === 'openPending') {
    const { db } = engine;
    const job = !turn && a.job && db.job(a.job);
    const valid = () => !engine.closed && db.pref('current') === space.id && db.job(job.id).rev === job.rev;
    if (
      job?.kind !== 'session' ||
      job.space !== space.id ||
      job.rev !== a.rev ||
      job.state !== 'scheduled' ||
      !job.payload.blocked ||
      !valid()
    )
      return false;
    // The user may already have answered in ZCode, or the next turn may
    // have started. Never navigate from a stale card to a different prompt.
    await observe(engine, job);
    if (!valid()) return false;
    return request({ op: 'open', ...target(job.payload.link) });
  }
  if (op === 'stopTracked') {
    const job = !turn && a.job && engine.db.job(a.job);
    const p = job?.payload;
    ensure(
      job?.kind === 'session' &&
        job.state === 'scheduled' &&
        job.space === space.id &&
        job.rev === a.rev &&
        engine.db.pref('current') === space.id &&
        p.command &&
        p.activeExecution &&
        !p.blocked,
      '原任务已经变化，请刷新后核对。',
    );
    const link = target(p.link);
    const observed = await request({ op: 'observe', ...link, executionId: p.activeExecution });
    ensure(
      observed.command === p.command && !engine.closed && engine.db.job(job.id).rev === job.rev,
      '当前执行与这张卡不一致，未发出停止请求。',
    );
    tracked = { jobId: job.id, rev: job.rev, execution: p.activeExecution };
    a = { ...link, windowId: a.windowId };
    op = 'interrupt';
  }
  if (op === 'prompt' || op === 'answer' || op === 'nativeReview') {
    const job = !turn && a.job && engine.db.job(a.job);
    const p = job?.payload;
    ensure(
      job?.kind === 'session' &&
        job.state === 'scheduled' &&
        job.rev === a.rev &&
        job.space === space.id &&
        space.id === engine.db.pref('current') &&
        p.blocked &&
        p.command &&
        p.link &&
        p.promptStamp &&
        p.promptKind &&
        !p.answered,
      '请求已过期，请核对当前任务。',
    );
    const ref = { op, ...target(p.link), command: p.command, promptStamp: p.promptStamp };
    if (op !== 'answer') {
      const result = await request(ref);
      ensure(
        !engine.closed && engine.db.pref('current') === space.id && engine.db.job(job.id)?.rev === job.rev,
        '请求已经变化，请重新核对。',
      );
      if (op === 'nativeReview') return { ...result, title: job.title };
      ensure(result?.stamp === p.promptStamp && result.kind === p.promptKind, '请重新核对当前请求。');
      return { ...result, scope: p.sourceLabel || p.projectTitle || job.title };
    }
    const permission = p.promptKind === 'permission';
    ensure(
      a.confirm === true &&
        a.stamp === p.promptStamp &&
        p.answerRequest &&
        (permission
          ? (a.decision === 'allowOnce' || a.decision === 'deny') && a.answers === undefined
          : p.promptKind === 'question' && a.decision === undefined && Array.isArray(a.answers)),
      '请先核对本次请求。',
    );
    engine.answering ??= new Set();
    ensure(!engine.answering.has(job.id), '正在提交，请稍候。');
    engine.answering.add(job.id);
    try {
      const result = await request({
        ...ref,
        approved: true,
        confirm: true,
        requestId: p.answerRequest,
        ...(permission ? { decision: a.decision } : { answers: a.answers }),
      });
      ensure(result?.accepted, '请核对原任务的处理结果。');
      if (!engine.closed && engine.db.job(job.id)?.rev === job.rev) {
        const status = permission
          ? a.decision === 'deny'
            ? '已拒绝这次操作'
            : '已允许这一次'
          : '已提交回答';
        engine.db.change(job, 'scheduled', status + '，等待 ZCode 继续。', {
          ...p,
          answered: engine.now(),
          blocked: false,
        });
        engine.signal();
      }
      return { accepted: true };
    } finally {
      engine.answering.delete(job.id);
    }
  }
  if (op === 'projects' || op === 'models') return request({ op });
  if (op === 'pluginState') {
    ensure(
      !turn &&
        a.confirm === true &&
        space.id === engine.db.pref('current') &&
        typeof a.enabled === 'boolean' &&
        /^[a-f0-9]{64}$/.test(a.toggle) &&
        a.project &&
        a.projectStamp,
      '请在本机核对插件和项目。',
    );
    return request({
      op,
      project: a.project,
      projectStamp: a.projectStamp,
      toggle: a.toggle,
      enabled: a.enabled,
      approved: true,
      requestId: randomUUID(),
    });
  }
  if (op === 'extensions')
    return request({ op, project: a.project, projectStamp: a.projectStamp, market: a.market === true });
  if (op === 'list')
    return request({
      op,
      project: a.project,
      archived: a.archived === true,
      query: text(a.query || '', 120, '搜索', true),
      cursor: a.cursor,
    });
  if (['summary', 'messages', 'open'].includes(op)) return request({ op, ...target(a), cursor: a.cursor });
  ensure(Object.hasOwn(names, op) || op === 'watch', '不支持这项任务操作。');
  const payload = { op, requestId: randomUUID() };
  let title,
    verb = names[op];
  const projectEdit = op === 'projectName' || op === 'projectPin';
  if (op === 'create' || projectEdit || op === 'move') {
    const project = (await request({ op: 'projects' })).find(p => p.id === a.project);
    ensure(project && (!a.projectStamp || project.stamp === a.projectStamp), '请重新选择 ZCode 项目。');
    payload.project = project.id;
    payload.projectStamp = project.stamp;
    if (op === 'projectName') payload.title = plain(a.title, 100, '新项目名');
    if (op === 'projectPin' && project.pinned) verb = '取消项目置顶';
    payload.projectTitle = title = project.title;
    payload.sourceLabel = title + ' · ' + project.id.slice(-8);
  }
  if (op !== 'create' && !projectEdit) {
    const current = await request({ op: 'summary', ...target(a), forSend: op === 'send' });
    const changed = tracked ? tracked.execution !== current.executionId : a.stamp !== current.stamp;
    // ZCode can generate the title after the first reply, while the user
    // is still composing. Rebase only a draft addressed to the same task.
    // The review card and the write both use the new, exact revision.
    if (op === 'send') {
      ensure(current.id === a.id && current.origin === a.origin, '任务归属有变化，请重新选择。');
      ensure(!current.archived, '请先恢复已归档任务。');
      payload.sendStamp = current.sendStamp;
    } else ensure(!changed, '任务已有变化，请刷新详情再操作。');
    title = current.title;
    payload.link = target(current);
    const project =
      current.project && (await request({ op: 'projects' })).find(p => p.id === current.project);
    payload.sourceLabel = [project?.title, current.id.slice(-8)].filter(Boolean).join(' · ');
    if (changed) payload.sourceLabel += '\n原任务已更新，请核对最新任务名和补充内容。';
    payload.stamp = current.stamp;
    if (op === 'interrupt') {
      ensure(current.executionId, '当前没有可停止的执行。');
      payload.executionId = current.executionId;
    }
    if (op === 'move')
      ensure(
        current.project !== payload.project && current.status === 'idle' && !current.archived,
        '只能移动其他项目中已空闲且未归档的任务。',
      );
    if (op === 'archive' && current.archived) verb = '恢复任务';
    if (op === 'pin' && current.pinned) verb = '取消置顶';
    if (op === 'rename') payload.title = plain(a.title, 100, '新任务名');
    if (op === 'fork') payload.atMessage = text(a.atMessage, 400, '消息');
    if (op === 'watch') {
      ensure(['running', 'needs_attention'].includes(current.status), '只有正在执行的原生任务需要跟进。');
      payload.executionId = current.executionId;
      const waiting = !turn && current.status === 'needs_attention' && !current.archived;
      if (current.executionId || waiting)
        payload.command = (
          await request({
            op: 'observe',
            ...payload.link,
            executionId: current.executionId,
            ...(waiting ? { waiting: true } : {}),
          })
        ).command;
      if (payload.command && current.status === 'running' && current.actions?.includes('interruptSession'))
        payload.activeExecution = current.executionId;
    }
  }
  if (op === 'create' || op === 'send') {
    payload.prompt = plain(a.prompt, 6000, '发送到 ZCode 的内容');
    if (a.browser) {
      ensure(op === 'create' && !a.mcp, '请为内置浏览器新建原生任务。');
      const ext = await request({
        op: 'extensions',
        project: payload.project,
        projectStamp: payload.projectStamp,
      });
      ensure(ext.browser === a.browser, '浏览器插件有变化，请重新选择。');
      payload.browser = ext.browser;
      payload.urls = previewUrls(payload.prompt);
      const plan = readbackPlan({ target: 'embedded', goal: payload.prompt });
      payload.minClicks = Math.max(plan.named.length, plan.clicks || 0);
      payload.maxClicks = plan.max ?? plan.clicks;
      payload.instructions =
        '使用 ZCode 官方 Browser Use 的 control-browser 技能。只用内置浏览器（iab）新标签，不接管个人浏览器。遇到登录、上传、提交、发送、购买或删除，停下让我处理。不要更改系统或项目配置。无法操作时请直接说明。';
      verb = '内置浏览器';
    }
    if (a.mcp) {
      ensure(op === 'create', '请为所选工具新建原生任务。');
      const { servers } = await request({
        op: 'extensions',
        project: payload.project,
        projectStamp: payload.projectStamp,
      });
      const server = servers.find(s => s.name === a.mcp.name && s.ready && s.stamp === a.mcp.stamp);
      ensure(server, 'MCP 服务状态有变，请重新选择。');
      payload.mcp = { name: server.name, stamp: server.stamp };
      payload.instructions =
        '请使用 ZCode 中已配置的 MCP 服务「' +
        server.name +
        '」处理以下要求。若工具还未加载，请先等待 MCP 服务或搜索该工具。无法调用时请如实说明。';
    }
    if (payload.instructions)
      text(payload.instructions + '\n' + payload.prompt, 6000, '含工具说明的任务内容');
    if (a.model) {
      const chosen = (await request({ op: 'models' })).find(m => m.id === a.model);
      ensure(chosen, '模型已变更，请重新选择。');
      payload.model = chosen.id;
    }
  }
  const db = engine.db;
  ensure(!engine.closed && db.pref('current') === space.id, '当前对话已变化，请重新操作。');
  if (tracked) {
    ensure(db.job(tracked.jobId).rev === tracked.rev, '这项任务已变化，请重新核对。');
    ensure(
      !db.get(
        "SELECT id FROM jobs WHERE kind='session' AND state IN ('waiting','running') AND json_extract(payload,'$.op')='interrupt' AND json_extract(payload,'$.executionId')=?",
        tracked.execution,
      ),
      '已经有停止请求在等待处理。',
    );
  }
  // A workline groups the local receipt. Its brief and history never go to
  // a native task, and the task's private messages stay out of model recall.
  if (['create', 'send', 'watch'].includes(op)) {
    const previous = turn?.job.payload.reference?.native
      ? db.job(turn.job.payload.reference.job).payload.line
      : undefined;
    const id = (turn ? turn.job.payload.pin : db.pref('pin:' + space.id)) || previous;
    const line =
      id && db.get('SELECT id,name FROM worklines WHERE id=? AND space=? AND archived=0', id, space.id);
    if (line) {
      payload.line = line.id;
      payload.sourceLabel += '\n所属事项　' + line.name + '（只归类，不发送简报）';
    }
  }
  if (op === 'send')
    ensure(
      !db.get(
        "SELECT id FROM jobs WHERE kind='session' AND state IN ('waiting','running','scheduled') AND json_extract(payload,'$.link.origin')=? AND json_extract(payload,'$.prompt')=?",
        payload.link.origin,
        payload.prompt,
      ),
      '同样的内容已在核对或执行中。请先查看原任务进度。',
    );
  if (op === 'watch') {
    const existing = db.jobs(
      "space=? AND kind='session' AND state='scheduled' AND json_extract(payload,'$.link.origin')=?",
      space.id,
      payload.link.origin,
    );
    if (existing.length) {
      const matches = existing.filter(j =>
        payload.command
          ? j.payload.command === payload.command
          : payload.executionId
            ? [j.payload.activeExecution, j.payload.executionId].includes(payload.executionId)
            : j.payload.blocked,
      );
      ensure(
        !turn && db.pref('current') === space.id && matches.length === 1,
        '正在跟进这个任务，请先核对当前回合。',
      );
      await observe(engine, matches[0]);
      return matches[0].id;
    }
    const id = record(
      engine,
      space.id,
      '跟进 · ' + title,
      'scheduled',
      payload,
      '正在读取 ZCode 任务状态。',
      turn,
    );
    if (!turn && a.pending === true) await observe(engine, db.job(id));
    return id;
  }
  const detail = payload.prompt
    ? 'ZCode 将使用项目工具，可能修改文件并产生模型费用。\n模型　' +
      (payload.model || (op === 'create' ? 'ZCode 默认模型' : '沿用原任务')) +
      (op === 'create' ? ' · 普通权限' : ' · 沿用原任务权限')
    : op === 'interrupt'
      ? '只停止当前这轮执行，不撤销已经发生的改动。'
      : op === 'rename' || op === 'projectName'
        ? '新名称　' + payload.title
        : op === 'projectPin'
          ? '会更新左侧项目的置顶状态。'
          : op === 'move'
            ? '目标项目　' +
              payload.projectTitle +
              ' · ' +
              payload.project.slice(-8) +
              '\n只调整归属，原始目录和文件保持不变。'
            : op === 'fork'
              ? '将从所选消息创建一个独立的 ZCode 任务分支。'
              : '会更新 ZCode 左侧的原任务。';
  payload.approval =
    payload.sourceLabel +
    '\n' +
    detail +
    (payload.browser
      ? '\n预览网址\n' + payload.urls.join('\n') + '\n画面只在本机显示。可在这段对话中处理工具请求。'
      : payload.mcp
        ? '\nMCP 服务　' + payload.mcp.name
        : '');
  return record(engine, space.id, verb + ' · ' + title, 'waiting', payload, payload.approval, turn);
}
function record(engine, space, title, state, payload, note, turn) {
  const db = engine.db;
  turn?.verify();
  const id = db.tx(() => {
    if (turn) db.change(turn.job, 'done', '已定位原生任务', { n: turn.job.payload.n, native: true });
    const job = db.create(space, 'session', title, state, payload, note);
    if (payload.line)
      db.run('UPDATE worklines SET updatedAtMs=? WHERE id=? AND space=?', db.now(), payload.line, space);
    db.say(space, 'assistant', note, job.id, { private: true, noMemory: true });
    return job.id;
  });
  engine.signal();
  return id;
}
export function endBrowser(engine, job) {
  if (job.payload.browser) engine.device.nativeBrowser?.('close', job.id).catch(() => {});
}
function complete(engine, job, state, note, nativeLinks) {
  endBrowser(engine, job);
  engine.db.finish(job, state, note, { private: true, nativeLinks });
  engine.alert(job);
}
export function confirmSession(engine, job, input) {
  const db = engine.db;
  ensure(
    input.confirm &&
      Number.isInteger(input.windowId) &&
      job.state === 'waiting' &&
      job.space === db.pref('current'),
    '请在本机核对原始任务后确认。',
  );
  const live = db.change(job, 'running', '正在向 ZCode 核对任务');
  const c = new AbortController();
  engine.inflight.set(job.id, c);
  const { op, link, requestId, stamp, executionId, title, project, projectStamp, prompt, model, atMessage } =
    live.payload;
  const run = async () => {
    try {
      const { register } = live.payload;
      if (op === 'projectAdd') {
        const path = await projectFolder(register, db.dir);
        ensure(path === register && (await folderStamp(path)) === stamp, '项目目录已变化，请重新选择。');
        c.signal.throwIfAborted();
        ensure(!engine.closed && db.job(job.id).rev === live.rev, '任务已变化。');
      }
      const result = await engine.device.sessions(
        input.windowId,
        {
          op,
          ...link,
          requestId,
          register,
          stamp,
          sendStamp: live.payload.sendStamp,
          executionId,
          title,
          project,
          projectStamp,
          prompt: live.payload.instructions ? live.payload.instructions + '\n' + prompt : prompt,
          mcp: live.payload.mcp,
          browser: live.payload.browser,
          model,
          atMessage,
          approved: true,
        },
        c.signal,
      );
      if (engine.closed || db.job(job.id).rev !== live.rev) return;
      if (op === 'projectAdd') {
        ensure(result.applied && result.project, '未能核实左侧项目，请刷新列表。');
        complete(
          engine,
          live,
          'done',
          (result.existing ? '项目已在 ZCode 左侧 · ' : '已添加到 ZCode 左侧 · ') + result.project.title,
          [{ label: '查看项目任务', args: { project: result.project.id } }],
        );
      } else if (op === 'send' || op === 'create') {
        ensure(result?.command && result.id && result.origin, '没有收到任务回执，请在 ZCode 核对。');
        db.change(
          live,
          'scheduled',
          result.delivery === 'queued' ? 'ZCode 已入队，等待执行。' : 'ZCode 已接收，正在核对执行进度。',
          {
            ...live.payload,
            link: target(result),
            command: result.command,
            approved: true,
          },
        );
        if (live.payload.browser)
          await engine.device
            .nativeBrowser?.('track', job.id, {
              windowId: input.windowId,
              session: result.id,
              urls: live.payload.urls,
            })
            .catch(() => {});
      } else {
        ensure(result.applied || (op === 'fork' && result.id), '没有收到操作回执。');
        const done =
          op === 'fork' || op === 'move'
            ? db.change(live, 'running', op === 'fork' ? '分支已创建' : '归属已更新', {
                ...live.payload,
                link: target(result),
              })
            : live;
        complete(engine, done, 'done', job.title + '，ZCode 已确认。');
      }
    } catch (e) {
      if (!engine.closed && db.job(job.id).rev === live.rev)
        complete(engine, live, 'attention', safeError(e));
    } finally {
      engine.inflight.delete(job.id);
      engine.signal();
    }
  };
  engine.run(run());
}
// Resume observation of an existing receipt, never its dispatch or a
// permission decision. A newer turn in the same session is not a match.
export function canReconnect(job) {
  const p = job.payload;
  return !!(
    job.kind === 'session' &&
    p.command &&
    p.link?.id &&
    p.link.origin &&
    ((job.state === 'attention' && p.missingSince != null) || (job.state === 'stopped' && p.detached))
  );
}
export async function reconnect(engine, job) {
  const { db } = engine,
    p = job.payload;
  ensure(
    canReconnect(job) && db.pref('current') === job.space && !engine.inflight.has(job.id),
    '无法接续这个回合，请先打开原任务核对。',
  );
  ensure(
    !db.get(
      "SELECT id FROM jobs WHERE kind='session' AND state='scheduled' AND space=? AND json_extract(payload,'$.link.origin')=? AND json_extract(payload,'$.command')=?",
      job.space,
      p.link.origin,
      p.command,
    ),
    '这个回合已有跟进记录。',
  );
  const current = db.change(job, 'scheduled', '正在核对原回合，不会重新发送任务。', {
    ...p,
    detached: undefined,
    missingSince: undefined,
    blocked: false,
    activeExecution: undefined,
  });
  engine.signal();
  await observe(engine, current);
}
const labels = {
  accepted: 'ZCode 已接收',
  queued: '已排队，等待原任务执行',
  running: 'ZCode 正在执行',
  needs_attention: '原任务有待办，正在核对请求。',
};
async function check(engine, job, signal) {
  const db = engine.db,
    p = job.payload;
  const current = () => !engine.closed && !signal.aborted && db.job(job.id).rev === job.rev;

  let status, activity, attention, promptStamp, promptKind, activeExecution;
  try {
    const r = await engine.device.sessions(
      null,
      { op: 'progress', ...p.link, command: p.command, mcp: p.browser ? 'node_repl' : p.mcp?.name },
      signal,
    );
    if (!current()) return;
    status = r.status;
    activity = r.activity;
    attention = r.attention;
    promptStamp = r.promptStamp;
    promptKind = r.promptKind;
    activeExecution = r.activeExecution;
    if (status === 'completed' && p.command) {
      // Never guess from the last chat message. Only the completed turn's
      // source command can identify a response, including after a restart.
      const body = r.body;
      if (p.browser && r.tool !== 'mcp__node_repl__js') {
        complete(engine, job, 'attention', '本轮没有核实到 ZCode 浏览器工具的成功调用。请到原生任务核对。');
        return;
      }
      const evidence = p.browser && (await engine.device.nativeBrowser?.('status', job.id).catch(() => {}));
      if (!current()) return;
      if (p.browser && (!evidence?.matched || evidence.matched !== evidence.requested)) {
        complete(
          engine,
          job,
          'attention',
          '工具已结束，未能核对全部指定网址。请在原生任务查看实际页面。' +
            (body ? '\nZCode 回报（未核验）\n' + body : ''),
        );
        return;
      }
      if (p.browser) {
        const count = evidence.clicks ?? 0;
        const mismatch = count < p.minClicks || count > p.maxClicks;
        if (mismatch || !body) {
          const reason = mismatch
            ? '已打开指定页面，记录到 ' + count + ' 次点击，和要求不符。'
            : '已打开指定页面，未收到可核实的结果。';
          complete(
            engine,
            job,
            'attention',
            reason + '请到原任务核对。' + (body ? '\nZCode 回报\n' + body : ''),
          );
          return;
        }
      }
      if (r.issue) {
        complete(engine, job, 'attention', 'ZCode 本轮已结束，' + r.issue + '。请打开原任务核对。');
        return;
      }
      if (p.mcp && !r.tool) {
        complete(
          engine,
          job,
          'attention',
          '这轮已结束，但未核实「' + p.mcp.name + '」的成功调用。请打开原任务核对。',
        );
        return;
      }
      if (current())
        complete(
          engine,
          job,
          'done',
          (p.browser
            ? '已核对内置浏览器打开的指定网址 · ' +
              evidence.matched +
              ' 个。' +
              (evidence.clicks ? '已记录 ' + evidence.clicks + ' 次点击。' : '') +
              '页内结果由原任务回报。\n'
            : r.tool
              ? '已核对工具调用 · ' + r.tool + '\n'
              : '') +
            (r.files ? 'ZCode 记录本轮改动了 ' + r.files + ' 个文件。\n' : '') +
            (body ? 'ZCode 已完成本轮。\n' + body : 'ZCode 已完成本轮。打开原任务查看完整结果。'),
        );
      return;
    }
    if (status === 'failed' || status === 'interrupted') {
      complete(
        engine,
        job,
        status === 'interrupted' ? 'stopped' : 'attention',
        status === 'failed' ? 'ZCode 报告执行失败。请打开原任务核对原因。' : '原任务已中断。',
      );
      return;
    }
    if (
      !p.command &&
      (status === 'idle' || (p.executionId && r.executionId && p.executionId !== r.executionId))
    ) {
      complete(engine, job, 'done', '先前的执行已结束。请在原任务中查看结果。');
      return;
    }
  } catch (e) {
    if (!current()) return;
    status = 'unknown';
  }
  if (!current()) return;
  if (!status || status === 'unknown' || status === 'idle') {
    // A closed app is not a failed poll. Start the grace period on the
    // first missed read in this process, even if the job is several days old.
    const now = engine.now();
    const fresh = p.missingSince == null || p.missingSince < engine.startedAt || p.missingSince > now;
    if (fresh) {
      db.change(job, 'scheduled', '正在重连原任务，只核对进度。', {
        ...p,
        missingSince: now,
        blocked: false,
        activeExecution: undefined,
      });
      engine.signal();
    } else if (now - p.missingSince > 180000) {
      complete(
        engine,
        job,
        'attention',
        p.command
          ? '还没有读到原回合的结果。可以重新跟进，不会再发送任务。'
          : '暂时没有可核实的执行状态。请打开原任务核对，未自动重发。',
      );
    }
    return;
  }
  const waiting = status === 'needs_attention' && attention;
  if (promptStamp && promptStamp === p.promptStamp && p.answered) {
    if (engine.now() - p.answered > 90000)
      complete(engine, job, 'attention', 'ZCode 仍在显示已处理的请求，请到原任务核对。没有重复提交。');
    return;
  }
  const step = p.browser && activity === 'mcp__node_repl__js' ? '内置浏览器' : activity;
  const note = waiting
    ? attention === 'approval'
      ? promptKind === 'permission'
        ? '等待你的许可'
        : (promptKind ? '需要你的确认' : '原任务等待你批准') + (step ? ' · ' + step : '')
      : '原任务有问题等你回答'
    : (labels[status] || '等待 ZCode 更新状态') + (step ? ' · ' + step : '');
  if (
    p.missingSince != null ||
    job.note !== note ||
    !!p.blocked !== (status === 'needs_attention') ||
    p.promptStamp !== promptStamp ||
    p.promptKind !== promptKind ||
    p.activeExecution !== activeExecution
  ) {
    const blocked = status === 'needs_attention';
    const notify = blocked && (!p.blocked || (promptStamp && p.promptStamp !== promptStamp));
    const changed = db.tx(() => {
      const answerRequest = promptStamp && (promptStamp === p.promptStamp ? p.answerRequest : randomUUID());
      const updated = db.change(job, 'scheduled', note, {
        ...p,
        missingSince: undefined,
        blocked,
        promptStamp,
        promptKind,
        activeExecution,
        answerRequest,
        answered: undefined,
      });
      if (notify) {
        const item = db.get('SELECT n FROM messages WHERE job=?', job.id);
        if (item) db.run('INSERT OR IGNORE INTO unread VALUES(?,?)', item.n, job.space);
      }
      return updated;
    });
    if (notify) engine.alert(changed);
    engine.signal();
  }
}
// Foreground refresh, the scheduler and a click can refer to the same
// receipt. Share that read and its cancellation, never the authority to act.
function observe(engine, job) {
  const active = engine.inflight.get(job.id);
  if (active) return active.receipt;
  const c = new AbortController();
  engine.inflight.set(job.id, c);
  c.receipt = check(engine, job, c.signal).finally(() => engine.inflight.delete(job.id));
  engine.run(c.receipt);
  return c.receipt;
}
export function refreshPending(engine) {
  if (!engine?.device?.sessions || engine.closed) return;
  const jobs = engine.db.jobs(
    "space=? AND kind='session' AND state='scheduled' AND json_extract(payload,'$.blocked')=1",
    engine.db.pref('current'),
  );
  for (const j of jobs.slice(0, 4)) observe(engine, j);
}
// Never hold up the conversation, scheduler or an unrelated window.
export function pollSessions(engine) {
  if (!engine.device?.sessions || engine.closed || engine.nextSessionPoll > engine.now()) return;
  engine.nextSessionPoll = engine.now() + 2500;
  const jobs = engine.db.jobs("kind='session' AND state='scheduled'");
  const start = (engine.nextSessionIndex || 0) % Math.max(jobs.length, 1);
  let free = 4 - jobs.filter(j => engine.inflight.has(j.id)).length;
  for (let i = 0; i < jobs.length && free > 0; i++) {
    const j = jobs[(start + i) % jobs.length];
    if (engine.inflight.has(j.id)) continue;
    free--;
    engine.nextSessionIndex = start + i + 1;
    observe(engine, j);
  }
}
