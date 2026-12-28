// This is an offline implementation of the ZCode 1.4 ports, not runtime code.
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { randomUUID } from 'node:crypto';
import { Manager } from '../plugins/galama/lib/manager.js';

export async function fakeHost(base) {
  const dataPath = base || await mkdtemp(join(tmpdir(), 'galama-test-'));
  const projects = ['云杉文档', 'Atlas 桌面端', '北极星'].map((title, index) => ({
    title, project: { kind: 'app', projectId: 'p' + index, sourceServerId: 'local' },
  }));
  for (const { project } of projects) {
    await mkdir(join(dataPath, project.projectId), { recursive: true });
  }
  const calls = [];
  const ops = new Map();
  const sessions = new Map();
  const rows = new Map();
  const notifications = [];
  const badges = [];
  const opened = [];
  const changes = [];

  function issue(input, session, create) {
    const { sessionId } = session;
    const commandId = 'cmd-' + randomUUID();
    const operation = { session, sessionId, commandId };
    calls.push({ ...input, operation, create });
    ops.set(commandId, { operation, status: 'running', epoch: 'one', revision: 0, executionId: randomUUID() });
    const status = create ? { creation: 'created', firstInput: 'accepted' } : { admission: 'accepted' };
    return { requestId: input.requestId, session, operation, ...status, delivery: 'start_now' };
  }

  function finish(index, response, options = {}) {
    const { operation } = calls.at(index);
    const status = ops.get(operation.commandId);
    status.status = 'completed';
    delete status.executionId;
    const turnId = randomUUID();
    const list = rows.get(operation.sessionId);
    const add = (row) => list.push({ rowId: list.length + 1, turnId, ...row });
    add({ kind: 'turnHeader', state: 'completedSuccess', sourceCommandId: operation.commandId });
    for (let i = 0; i < (options.tools || 0); ++i) add({ kind: 'toolCall' });
    if (response) add({ kind: 'assistantText', state: 'complete',
      text: typeof response === 'string' ? response : JSON.stringify(response) });
    if (options.later) {
      add({ kind: 'turnHeader', turnId: 'other', sourceCommandId: 'another', state: 'completedSuccess' });
      add({ kind: 'assistantText', turnId: 'other', state: 'complete', text: options.later });
    }
  }

  const ctx = {
    extension: { dataPath },
    log: { warn() {}, info() {}, error() {} },
    models: { list: async () => [{ id: 'dev/model', providerName: 'Dev', label: 'model' }] },
    grants: { request: async () => ({ granted: ['sessions.write', 'notifications'] }) },
    slots: { update: (id, value) => badges.push([id, value]) },
    notifications: { show: async event => { notifications.push(event); return { shown: true }; } },
    views: { register(id, def) { ctx.view = def; return { dispose() { delete ctx.view; } }; } },
    sessions: {
      listProjects: async () => ({ projects }),
      onDidChangeRows({ sessionId }, next) {
        next({ kind: 'reset', rows: rows.get(sessionId) || [] });
        return { dispose() {} };
      },
      async createSession(input) {
        if (input.project && Object.hasOwn(input, 'mode')) {
          throw Object.assign(new Error('Only plugin-owned sessions may specify a mode'), { code: 'forbidden' });
        }
        const session = {
          kind: 'app', sourceServerId: 'local', sessionId: 'sess_' + randomUUID(),
          workspacePath: join(dataPath, input.project?.projectId || 'workspace'), project: input.project,
        };
        sessions.set(session.sessionId, session);
        rows.set(session.sessionId, []);
        return issue(input, session, true);
      },
      async sendToSession(input) { return issue(input, sessions.get(input.sessionId), false); },
      async waitSessions(input) {
        return { status: 'timed_out', operations: input.operations.map(op => ops.get(op.commandId)) };
      },
      async readRows(input) {
        const all = rows.get(input.sessionId).filter(row => !input.beforeRowId || row.rowId < input.beforeRowId);
        return { rows: all.slice(-input.limit), hasMore: all.length > input.limit, revision: 1, logEpoch: 'one' };
      },
      async openSession(input) { opened.push(input); return { status: 'opened' }; },
      async interruptSession(input) { changes.push(input); return { status: 'applied', requestId: input.requestId }; },
    },
  };
  return { ctx, projects, ops, rows, calls, finish, opened, changes, badges, notifications, dataPath,
    dispose: () => rm(dataPath, { recursive: true, force: true }) };
}

export async function fixture(t) {
  const host = await fakeHost();
  t.after(() => host.dispose());
  const m = new Manager(host.ctx);
  await m.init();
  await m.refresh();
  const topic = m.state.topics[0].id;
  const action = (action, args = {}) => m.serial(() => m.change({ action, topic, ...args }));
  const draft = async (data = {}) => {
    const result = await action('draft', { title: '编写指南', prompt: '完成用户文档', ...data });
    return m.job(result.id);
  };
  function dispatch(jobs, projects) {
    return action('dispatch', { items: jobs.map((job, i) => {
      const project = m.projects[projects?.[i] || 0];
      return { id: job.id, version: job.version, projectKey: project.key, projectTitle: project.title };
    }) });
  }
  return { ...host, m, action, topic, draft, dispatch };
}
