import { ensure, InputError } from './spec.js';

export function projectKey(project) {
  return JSON.stringify([project.sourceServerId ?? 'local', project.projectId]);
}

export async function projectsFor(sessions) {
  const { projects } = await sessions.listProjects({});
  return projects.filter(row => row.project.kind === 'app' &&
    (!row.project.sourceServerId || row.project.sourceServerId === 'local')).map(row => ({
      key: projectKey(row.project), title: row.title, ref: row.project,
    }));
}

// Only bind a result to the exact command returned by ZCode. Another user
// or extension can speak in this session before our next polling tick.
export async function answerFor(sessions, operation) {
  let beforeRowId;
  let epoch;
  const tails = new Map();
  for (let page = 0; page < 8; ++page) {
    const packet = await sessions.readRows({
      sessionId: operation.sessionId, limit: 100, ...(page ? { beforeRowId } : {}),
    });
    if (page && packet.logEpoch !== epoch) return null;
    epoch = packet.logEpoch;
    for (const row of packet.rows.slice().reverse()) {
      if (row.kind === 'assistantText' && row.state === 'complete' &&
          row.text.trim() && !tails.has(row.turnId)) {
        tails.set(row.turnId, row.text.slice(0, 64_001));
      }
      if (row.kind === 'turnHeader' && row.sourceCommandId === operation.commandId) {
        return row.state === 'completedSuccess' ? tails.get(row.turnId) ?? null : null;
      }
    }
    if (!packet.hasMore || !packet.rows.length) break;
    beforeRowId = packet.rows[0].rowId;
  }
  return null;
}

// A cold session can be in the project tree while absent from the command
// inbox. Jarvis subscribes to rows first. Wait for the initial snapshot and
// keep it subscribed until the owner has admitted the next input.
export function resume(sessions, sessionId, timeout = 15000) {
  return new Promise((resolve, reject) => {
    let subscription, settled = false;
    function finish(ok) {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (ok) resolve(subscription);
      else {
        subscription?.dispose();
        reject(Object.assign(new InputError('原会话没有加载完成，请先在 ZCode 里核对。'), { code: 'resume-failed' }));
      }
    }
    const timer = setTimeout(() => finish(false), timeout);
    try {
      subscription = sessions.onDidChangeRows({ sessionId }, event => {
        if (event.kind === 'reset' || event.kind === 'stale') queueMicrotask(() => finish(true));
      }, () => queueMicrotask(() => finish(false)));
    } catch { finish(false); }
  });
}

export async function send(sessions, job, prompt) {
  const common = { requestId: job.requestId, prompt, ...(job.model ? { model: job.model } : {}) };
  const existing = job.session?.sessionId;
  if (existing) {
    const lease = await resume(sessions, existing);
    let receipt;
    try { receipt = await sessions.sendToSession({ sessionId: existing, ...common }); }
    finally { lease.dispose(); }
    ensure(receipt.session?.sessionId === existing, '会话回执不匹配，请核对 ZCode。');
    return { ...receipt, accepted: receipt.admission };
  }
  // ZCode 4.0 forbids even an explicit "build" mode on a user's project.
  // Omitting it uses the host's confirm-before-changes default (§17.12).
  const receipt = await sessions.createSession({
    ...common, ...(job.project ? { project: job.project } : { mode: 'build' }),
  });
  return {
    ...receipt,
    accepted: receipt.creation === 'created' ? receipt.firstInput : receipt.creation,
  };
}

export async function observe(sessions, operation) {
  const result = await sessions.waitSessions({ operations: [operation], mode: 'any', timeoutMs: 0 });
  return result.operations.find(entry => entry.operation.commandId === operation.commandId &&
    entry.operation.sessionId === operation.sessionId);
}
