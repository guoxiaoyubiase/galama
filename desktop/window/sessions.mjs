// The native ZCode client is bound by the Window Host. Project and workspace
// references come back from ZCode itself. Never execute an arbitrary RPC name.
import { randomUUID } from 'node:crypto';
import { win32 } from 'node:path';
import { digest, sensitive } from '../shared/content.mjs';
import { ensure, InputError, text } from '../shared/spec.mjs';

const label = (v, n = 180) =>
  sensitive(v || '')
    ? '内容已隐去'
    : String(v || '')
        .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu, ' ')
        .trim()
        .slice(0, n);
const outdated = 'ZCode 项目或任务已变化，请刷新后核对。';
const origin = s =>
  digest(
    JSON.stringify([
      s.sourceServerId,
      s.workspaceIdentity || '',
      s.workspacePath,
      s.project?.projectId || '',
      s.sessionId,
    ]),
  );
function summary(row) {
  const { session: s, availableActions: actions, status, title, executionId, updatedAt } = row;
  return {
    id: s.sessionId,
    origin: origin(s),
    project: s.project?.projectId,
    title: label(title) || '未命名任务',
    status,
    actions,
    executionId,
    updatedAt,
    pinned: !!row.pinned,
    archived: !!row.archived,
    stamp: digest(
      JSON.stringify([origin(s), title, executionId, status, row.pinned, row.archived, updatedAt]),
    ),
  };
}
const changes = {
  send: 'sendToSession',
  interrupt: 'interruptSession',
  rename: 'renameSession',
  archive: 'setSessionArchived',
  pin: 'setSessionPinned',
  fork: 'forkSession',
};
// Automatic title generation can change updatedAt while a review card is
// open. Bind a follow-up to the actual turn, task and workspace instead.
function sendStamp(task, state) {
  const latest = state.rows?.window?.findLast(r => r.kind === 'turnHeader');
  if (!latest?.turnId) return;
  return digest(
    JSON.stringify([
      task.origin,
      task.archived,
      task.executionId,
      task.status,
      latest.turnId,
      latest.sourceCommandId,
      latest.state,
    ]),
  );
}
const reasonCode = reason => (/^[a-z][a-zA-Z0-9_.-]{1,60}$/.test(reason || '') ? '（' + reason + '）' : '');
function receipt(r) {
  const s = r.session;
  const admitted = r.admission ?? r.firstInput;
  ensure(
    admitted !== 'rejected' && r.creation !== 'rejected',
    'ZCode 拒绝了这次派单' + reasonCode(r.reason) + '，请检查项目和模型设置。',
  );
  ensure(
    admitted === 'accepted' && s && r.operation?.sessionId === s.sessionId && r.operation.commandId,
    '未能确定 ZCode 是否已接收，请先查看原生任务。没有自动重发。',
  );
  return {
    id: s.sessionId,
    origin: origin(s),
    command: r.operation.commandId,
    delivery: r.delivery,
  };
}
function message(m) {
  return {
    id: m.id,
    role: m.role,
    text: sensitive(m.text) ? '内容已隐去' : m.text.slice(0, 12000),
    truncated: m.text.length > 12000,
  };
}
function projectInfo(p) {
  const fields = { id: p.project.projectId, title: label(p.title), pinned: !!p.local?.pinned };
  const roots = (p.local?.roots || []).map(r => [r.rootPath, r.isPrimary]);
  return { ...fields, stamp: digest(JSON.stringify([fields, roots])), folders: roots.length };
}
import { handleInteraction } from './interactions.mjs';
import { background, currentCommand, observedTurn, waitingCommand } from './session-stream.mjs';
import { inventory, verifyMcp, changeExtension } from './extensions.mjs';
import { registerProvider } from './provider.mjs';
export function sessionService(app, models, directory, observer, extensions) {
  const connectionId = 'galama-' + randomUUID();
  return async function sessions(a, signal) {
    ensure(app?.service && app.sourceServerId === 'local', '此窗口没有可用的本机 ZCode 任务服务。');
    const { service, sourceServerId } = app;
    const assertCurrent = () => signal.throwIfAborted();
    const { op } = a;
    if (op === 'registerModel') {
      ensure(a.approved && a.requestId, '请先确认模型设置。');
      return registerProvider(extensions.providers(), models, a.model, signal);
    }
    const projectEdit = op === 'projectName' || op === 'projectPin';
    const write =
      op === 'answer' ||
      op === 'pluginState' ||
      op === 'create' ||
      op === 'projectAdd' ||
      projectEdit ||
      op === 'move' ||
      Object.hasOwn(changes, op);
    if (write) ensure(a.approved === true && a.requestId, '需要先在小狐娘确认这项操作。');
    const local = s => s?.kind === 'app' && s.sourceServerId === sourceServerId;
    try {
      const ctx = await service.bindClient({
        kind: 'client',
        clientId: 'galama',
        sourceServerId,
        connectionId,
        ...(write ? { inputSource: { kind: 'extension', pluginId: 'galama' } } : {}),
        signal,
        assertCurrent,
      });
      const api = service.control;
      async function projects() {
        const [accessible, listings] = await Promise.all([
          api.listProjects(ctx, {}),
          directory.readProjects(),
        ]);
        const entries = new Map(listings.filter(p => !p.deleted).map(p => [p.id, p]));
        return accessible.projects
          .filter(x => local(x.project) && entries.has(x.project.projectId))
          .map(x => ({ ...x, local: entries.get(x.project.projectId) }));
      }
      const selectedProject = async () => {
        const p = (await projects()).find(x => x.project.projectId === a.project);
        ensure(p && projectInfo(p).stamp === a.projectStamp, outdated);
        return p;
      };
      if (op === 'projects') return (await projects()).map(projectInfo);
      if (op === 'projectAdd') {
        const root = a.register;
        ensure(
          typeof root === 'string' &&
            /^[a-z]:[\\/]/i.test(root) &&
            win32.resolve(root) === root &&
            win32.basename(root) === a.title,
          '请重新选择本机文件夹。',
        );
        const contains = p => p.local.roots?.some(r => win32.relative(root, r.rootPath) === '');
        const current = (await projects()).filter(contains);
        ensure(current.length <= 1, '多个项目包含这个目录，请在列表中选择。');
        if (current.length === 1) return { applied: true, existing: true, project: projectInfo(current[0]) };
        assertCurrent();
        // ZCode's idempotent open-directory operation sets the title itself.
        const saved = await directory.saveProject({ roots: [root], reuseExistingRoot: true });
        const verified = (await projects()).find(p => p.project.projectId === saved?.id && contains(p));
        ensure(verified, 'ZCode 还未确认新项目，请先刷新左侧列表。');
        return { applied: true, project: projectInfo(verified) };
      }
      if (op === 'pluginState') return await changeExtension(extensions, await selectedProject(), a, signal);
      if (op === 'extensions') return inventory(extensions, await selectedProject(), a.market === true);
      if (projectEdit) {
        const p = await selectedProject(),
          before = projectInfo(p);
        const patch =
          op === 'projectName' ? { name: text(a.title, 100, '项目名') } : { pinned: !before.pinned };
        assertCurrent();
        await directory.saveProject({ id: before.id, ...patch });
        const updated = (await projects()).map(projectInfo).find(v => v.id === before.id);
        ensure(
          updated && (op === 'projectName' ? updated.title === patch.name : updated.pinned === patch.pinned),
          'ZCode 未确认项目变更，请刷新后核对。',
        );
        return { applied: true };
      }
      if (op === 'models') {
        const v = await models.getView();
        const chosen = v.preferredSelection;
        return v.providers
          .filter(p => p.config?.visibility !== 'hidden')
          .flatMap(p =>
            p.models.map(m => ({
              id: p.providerId + '/' + m.modelId,
              title: label(m.modelId),
              provider: label(p.providerName || p.name || p.providerId),
              preferred: p.providerId === chosen?.providerId && m.modelId === chosen.modelId,
            })),
          );
      }
      const requestId = a.requestId;
      if (op === 'list' || op === 'create') {
        const selected = a.project && (await projects()).find(p => p.project.projectId === a.project);
        ensure(!a.project || selected, outdated);
        if (op === 'list') {
          const result = await api.listSessions(ctx, {
            project: selected?.project,
            archived: a.archived ? 'only' : 'exclude',
            query: a.query || undefined,
            limit: 40,
            cursor: a.cursor,
          });
          return {
            items: result.sessions
              .filter(x => local(x.session) && x.availableActions.includes('readSession'))
              .map(summary),
            cursor: result.nextCursor,
          };
        }
        ensure(selected && projectInfo(selected).stamp === a.projectStamp, outdated);
        if (a.mcp) await verifyMcp(extensions, selected, a.mcp);
        if (a.browser)
          ensure(
            (await inventory(extensions, selected, false)).browser === a.browser,
            '浏览器插件有变化，请刷新后核对。',
          );
        assertCurrent();
        return receipt(
          await api.createSession(ctx, {
            project: selected.project,
            prompt: text(a.prompt, 6000, '任务内容'),
            // ZCode's normal permission prompts also let it verify that a fork
            // cannot inherit an automatically approved tool policy.
            mode: 'build',
            model: a.model || undefined,
            requestId,
          }),
        );
      }
      const sessionId = text(a.id, 300, '任务编号');
      const { summary: row } = await api.readSession(ctx, { sessionId, view: 'summary' });
      ensure(
        local(row.session) &&
          row.session.sessionId === sessionId &&
          row.availableActions.includes('readSession'),
        outdated,
      );
      const current = summary(row);
      ensure(!a.origin || current.origin === a.origin, outdated);
      const target = { session: row.session };
      async function messages(cursor) {
        const r = await api.readSession(ctx, { ...target, view: 'messages', limit: 60, cursor });
        return {
          messages: r.messages.filter(m => ['assistant', 'user'].includes(m.role)).map(message),
          cursor: r.nextCursor,
        };
      }
      if (op === 'summary') {
        if (a.forSend)
          current.sendStamp = await background(observer, row.session, signal, state =>
            sendStamp(current, state),
          );
        return current;
      }
      if (op === 'messages') return messages(a.cursor);
      const allowed = name =>
        ensure(row.availableActions.includes(name), '当前任务暂不支持这项操作，请刷新或在 ZCode 中处理。');
      if (op === 'open') {
        allowed('openSession');
        const r = await api.openSession(ctx, target);
        ensure(r.status === 'opened', '此窗口未能打开该任务。请在 ZCode 左侧任务列表中查看。');
        return true;
      }
      if (op === 'prompt' || op === 'answer' || op === 'nativeReview') {
        allowed('waitSessions');
        ensure(a.origin === current.origin && a.command && !current.archived, outdated);
        return await background(observer, row.session, signal, state =>
          handleInteraction(state, row.session, a, extensions.agent, signal),
        );
      }
      if (op === 'observe') {
        allowed('waitSessions');
        const waiting = a.waiting === true && current.status === 'needs_attention' && !current.archived;
        ensure(
          (waiting || a.executionId) && current.executionId === a.executionId,
          '原任务已结束或切换，请刷新。',
        );
        const command = await background(observer, row.session, signal, state =>
          a.executionId ? currentCommand(state, a.executionId) : waitingCommand(state),
        );
        return { command };
      }
      if (op === 'progress') {
        if (!a.command) return { status: current.status, executionId: current.executionId };
        allowed('waitSessions');
        const trace = await background(observer, row.session, signal, state => {
          const trace = observedTurn(state, a.command, a.mcp);
          if (
            trace?.status === 'running' &&
            current.executionId &&
            row.availableActions.includes('interruptSession') &&
            currentCommand(state, current.executionId) === a.command
          )
            trace.activeExecution = current.executionId;
          return trace;
        }).catch(() => undefined);
        if (trace && (trace.status !== 'running' || current.status !== 'needs_attention')) return trace;
        const operation = { ...target, sessionId, commandId: a.command };
        const result = await api.waitSessions(ctx, { operations: [operation], mode: 'all', timeoutMs: 750 });
        const r = result.operations.find(
          item => item.operation.commandId === a.command && item.operation.sessionId === sessionId,
        );
        if (r?.status === 'completed') {
          const finished = await background(observer, row.session, signal, state =>
            observedTurn(state, a.command, a.mcp),
          ).catch(() => undefined);
          if (finished?.status === 'completed') return finished;
          // The dispatcher can finish before the final turn has appeared
          // in the local stream. Keep reading the same receipt.
          return { status: 'unknown' };
        }
        return {
          status: r?.status || 'unknown',
          attention: r?.attention?.kind,
          executionId: r?.executionId,
          activity: trace?.activity,
        };
      }
      ensure(write && (current.stamp === a.stamp || (op === 'send' && a.sendStamp)), outdated);
      if (op === 'move') {
        const to = await selectedProject();
        ensure(
          current.project !== a.project && !current.archived && current.status === 'idle',
          '只可移动已空闲且未归档的任务。',
        );
        const path = row.session.workspacePath;
        ensure(
          to.local.roots.some(root => root.rootPath === path),
          '目标项目未包含原工作目录。请在 ZCode 中核对项目目录。',
        );
        assertCurrent();
        await directory.moveTask({
          task: { workspacePath: path, workspaceIdentity: row.session.workspaceIdentity, taskId: sessionId },
          projectId: a.project,
        });
        const moved = (await api.readSession(ctx, { sessionId, view: 'summary' })).summary;
        ensure(
          local(moved.session) &&
            moved.session.sessionId === sessionId &&
            moved.session.project?.projectId === a.project,
          '未能核实任务归属，请刷新 ZCode 任务列表。',
        );
        return { applied: true, id: sessionId, origin: origin(moved.session) };
      }
      allowed(changes[op]);
      const args = { ...target, requestId };
      if (op === 'send') {
        ensure(!current.archived, '请先恢复已归档任务。');
        return receipt(
          await background(observer, row.session, signal, state => {
            if (a.sendStamp) ensure(sendStamp(current, state) === a.sendStamp, outdated);
            assertCurrent();
            return api.sendToSession(ctx, {
              ...args,
              prompt: text(a.prompt, 6000, '补充内容'),
              model: a.model || undefined,
            });
          }),
        );
      }
      if (op === 'fork') {
        const out = await api.forkSession(ctx, { ...args, atMessage: text(a.atMessage, 400, '分支起点') });
        const reason = reasonCode(out.reason);
        ensure(
          out.status === 'created' && local(out.session),
          out.reason === 'guard.appControlForkPermissionUnsafe'
            ? 'ZCode 拒绝继承该任务的授权模式。请在原任务中核对权限，或另建普通模式的任务。'
            : out.status === 'rejected'
              ? 'ZCode 拒绝了分支请求' + reason + '，请检查消息是否已完成。'
              : '分支尚未确认创建' + reason + '，请查看原任务，避免重复操作。',
        );
        return { id: out.session.sessionId, origin: origin(out.session) };
      }
      let changed;
      if (op === 'interrupt') {
        ensure(
          a.executionId && a.executionId === current.executionId,
          '执行已变化，请重新选择要停止的任务。',
        );
        changed = await api.interruptSession(ctx, { ...args, expectedExecutionId: a.executionId });
      } else if (op === 'rename')
        changed = await api.renameSession(ctx, { ...args, title: text(a.title, 100, '任务名称') });
      else if (op === 'pin') changed = await api.setSessionPinned(ctx, { ...args, pinned: !current.pinned });
      else if (op === 'archive')
        changed = await api.setSessionArchived(ctx, { ...args, archived: !current.archived });
      ensure(
        changed?.status === 'applied',
        op === 'interrupt'
          ? '原执行已变化，未确认停止。请核对最新状态。'
          : '没有收到 ZCode 的变更确认，请刷新后核对。',
      );
      return { applied: true };
    } catch (e) {
      if (e instanceof InputError || signal.aborted) throw e;
      if (/model selection|model id|model is/i.test(e.message))
        throw new InputError('ZCode 还没有可执行的模型。请在 ZCode 设置中连接模型，或重新选取。');
      if (e.code === 'forbidden' || e.code === 'conflict') throw new InputError(outdated);
      if (e.code === 'invalid_input') throw new InputError('该任务或位置已失效，请刷新列表后重试。');
      throw new InputError(
        write
          ? 'ZCode 未返回可靠的回执。请先核对原任务，没有自动重发。'
          : '暂时无法读取本机 ZCode 任务，请稍后刷新。',
      );
    }
  };
}
