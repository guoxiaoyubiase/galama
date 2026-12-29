// The ZCode Window Host owns frame assembly, subscription lifetimes and
// restart handling. Only extract the approved turn from a complete snapshot.
import { interaction } from './interactions.mjs';
import { ensure } from '../shared/spec.mjs';
import { affirmative, sensitive, unquoted } from '../shared/content.mjs';

export async function background(observer, session, signal, fn) {
  const { workspacePath, workspaceIdentity, sessionId } = session;
  const state = await observer(
    { workspacePath, workspaceIdentity, sessionId },
    frame => {
      const view = frame.payload?.kind === 'snapshot' && frame.payload.snapshot;
      if (
        view &&
        view.sessionId === sessionId &&
        frame.topic === 'conversation/' + sessionId &&
        frame.toSeq === view.seq
      )
        return view;
    },
    signal,
  );
  signal.throwIfAborted();
  ensure(state?.sessionId === sessionId, 'ZCode 尚未载入原任务，请先在左侧打开后重试。');
  return fn(state);
}
export const currentCommand = (state, id) => {
  const works = state?.control?.activeWorks || [];
  const live = works.filter(w => w.foregroundExecutionId === id && w.sourceCommandId);
  return id && live.length === 1 ? live[0].sourceCommandId : undefined;
};
// When Desktop omits an execution ID on a blocked task, only an explicit
// local follow can bind to a uniquely identified, still pending form.
export function waitingCommand(state) {
  const candidates = (state.rows?.window || []).filter(
    r => r.kind === 'turnHeader' && r.state === 'running' && r.sourceCommandId,
  );
  if (candidates.length !== 1 || !interaction(state, candidates[0].sourceCommandId)) return;
  return candidates[0].sourceCommandId;
}
// An assistant's text cannot serve as tool evidence. Match the native
// successful tool row to the very same command, never a neighbouring turn.
export function traceTools(state, command, server) {
  const rows = state?.rows?.window || [];
  const headers = rows.filter(r => r.kind === 'turnHeader' && r.sourceCommandId === command);
  const head = headers.length === 1 && headers[0];
  if (!head?.turnId || !command) return {};
  const calls = rows.filter(
    r =>
      r.kind === 'toolCall' &&
      r.turnId === head.turnId &&
      /^[\p{L}\d_.:/-]{1,190}$/u.test(r.toolName) &&
      !sensitive(r.toolName),
  );
  const activity = calls
    .filter(r => r.status === 'running' || r.status === 'pendingApproval')
    .at(-1)?.toolName;
  const prefix = server && 'mcp__' + server + '__';
  const tool =
    prefix && head.state === 'completedSuccess'
      ? calls.find(
          r => r.status === 'success' && r.toolName.startsWith(prefix) && r.toolName.length > prefix.length,
        )?.toolName
      : undefined;
  return { activity, tool };
}
function fullAnswer(state, command) {
  const rows = state?.rows?.window || [];
  const headers = rows.filter(
    r => r.kind === 'turnHeader' && r.sourceCommandId === command && r.state === 'completedSuccess',
  );
  const turn = headers.length === 1 && headers[0].turnId;
  if (!turn) return;
  const answer = rows
    .filter(r => r.kind === 'assistantText' && r.turnId === turn && r.state === 'complete' && r.text?.trim())
    .at(-1);
  if (!answer || sensitive(answer.text)) return;
  return answer.text.trim();
}
const excerpt = s =>
  s?.length > 3200 ? s.slice(0, 2280) + '\n⋯ 中间部分请在原任务查看 ⋯\n' + s.slice(-800) : s;
export const delivered = (state, command) => excerpt(fullAnswer(state, command));

// Check exact, quoted reply constraints inside the native window, before
// shortening the response. Never export user text from a watched task.
export function replyCheck(request, answer) {
  if (!request || !answer) return;
  const mask = unquoted(request);
  const pattern =
    /(最后(?:一行)?(?:单独)?(?:写出?|输出|回复)|(?:回复|回答|输出)(?:中)?必须包含|只(?:回答|回复|输出))\s*[：:]?\s*[「“"]([^」”"\n]{1,200})[」”"]/gu;
  for (const m of request.matchAll(pattern)) {
    if (!affirmative(mask, m.index)) continue;
    const exact = m[2].trim();
    if (!exact) continue;
    if (m[1].startsWith('最后')) {
      if (!answer.endsWith(exact)) return '末尾没有指定的原文';
    } else if (m[1].startsWith('只')) {
      if (answer !== exact) return '回复与要求的原文不完全一致';
    } else if (!answer.includes(exact)) return '回复缺少指定的原文';
  }
}

export function observedTurn(state, command, server) {
  if (!command) return;
  const rows = state?.rows?.window || [];
  const matches = rows.filter(r => r.kind === 'turnHeader' && r.sourceCommandId === command);
  if (matches.length !== 1 || !matches[0].turnId) return;
  const head = matches[0];
  const trace = traceTools(state, command, server);
  if (head.state === 'completedSuccess') {
    const inputs = rows.filter(
      r => r.turnId === head.turnId && r.kind === 'userInput' && (!r.origin || r.origin === 'realUser'),
    );
    const input = inputs.length === 1 && inputs[0];
    const answer = fullAnswer(state, command);
    const issue = input ? replyCheck(input.text?.slice(0, input.epilogueStart), answer) : undefined;
    const changes = head.fileChanges;
    const files =
      changes?.state === 'active' && Number.isSafeInteger(changes.files) && changes.files > 0
        ? changes.files
        : undefined;
    return { ...trace, status: 'completed', body: excerpt(answer), issue, files };
  }
  if (head.state === 'failed') return { status: 'failed' };
  if (head.state === 'completedInterrupted') return { status: 'interrupted' };
  if (head.state !== 'running') return;
  const turn = rows.filter(x => x.turnId === head.turnId);
  const waiting = state.pendingInteractions?.find(
    x => x.anchorRowId != null && turn.some(r => r.rowId === x.anchorRowId),
  );
  const request = turn.some(r => r.kind === 'toolCall' && r.status === 'pendingApproval');
  const prompt = interaction(state, command);
  if (waiting || request || prompt) {
    return {
      ...trace,
      status: 'needs_attention',
      attention: (prompt?.type || waiting?.kind) === 'userInput' ? 'question' : 'approval',
      ...(prompt ? { promptStamp: prompt.stamp, promptKind: prompt.details.kind } : {}),
    };
  }
  return { ...trace, status: 'running' };
}
