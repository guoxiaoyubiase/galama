// Subscribe to one live turn. Persist only its interaction digest. Ordinary
// choice questions and one-shot decisions have a compact presentation. For
// wider grants and other forms the Desktop renders ZCode's own controls.
import { galamaPending } from './pending.mjs';
import { digest, sensitive } from '../shared/content.mjs';
import { ensure } from '../shared/spec.mjs';

const clean = (s, n) =>
  typeof s === 'string' &&
  s.trim() &&
  s.length <= n &&
  !sensitive(s) &&
  !/[\u0000-\u0008\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(s);
const optional = (s, n) => !s || clean(s, n);
const privateField =
  /验证码|私钥|密码|授权码|支付|口令|登录凭据|password|api[_ -]?key|\botp\b|passcode|access[_ -]?token/i;
const changed = '原请求已变化，请重新核对。';

function question(p) {
  if (
    p.sensitive ||
    p.schema?.interaction ||
    p.input?.interaction ||
    p.input?.plan ||
    p.toolName !== 'AskUserQuestion' ||
    Object.values(p.answerDrafts || {}).some(values => values?.length)
  )
    return;
  const questions = p.questions;
  if (!Array.isArray(questions) || !questions.length || questions.length > 6) return;
  const list = [],
    seen = new Set();
  for (const q of questions) {
    if (
      !clean(q.question, 1500) ||
      seen.has(q.question) ||
      !optional(q.header, 120) ||
      !Array.isArray(q.options) ||
      !q.options.length ||
      q.options.length > 12
    )
      return;
    seen.add(q.question);
    const options = [];
    for (const o of q.options) {
      if (
        !clean(o.label, 250) ||
        !clean(o.value, 250) ||
        o.value !== o.label ||
        !optional(o.description, 900) ||
        o.preview ||
        options.some(x => x.label === o.label)
      )
        return;
      options.push({ label: o.label, description: o.description });
    }
    list.push({ question: q.question, header: q.header, options, multi: !!q.multiSelect });
  }
  const shown = JSON.stringify(list);
  if (shown.length > 16000 || privateField.test(shown) || privateField.test(p.prompt || '')) return;
  return { kind: 'question', questions: list };
}

// A local shortcut must correspond exactly to ZCode's advertised single-use
// option and the same unmodified pending call. Never approximate scope from
// translated labels or accept arbitrary option IDs or permission updates.
function permission(item, row) {
  const p = item.payload;
  if (
    row.kind !== 'toolCall' ||
    row.status !== 'pendingApproval' ||
    row.approvalInteractionId !== item.interactionId ||
    !p.toolCallId ||
    row.toolCallId !== p.toolCallId ||
    row.toolName !== p.toolName ||
    !/^[\p{L}\d_.:/-]{1,190}$/u.test(p.toolName) ||
    p.origin ||
    p.modeSwitch === 'fullAccessOnly' ||
    p.sensitive ||
    !Array.isArray(p.options)
  )
    return;
  for (const kind of ['allowOnce', 'deny']) {
    const found = p.options.filter(o => o.optionId === kind || o.kind === kind);
    const o = found[0],
      r = o?.response;
    if (
      found.length !== 1 ||
      o.optionId !== kind ||
      o.kind !== kind ||
      r?.decision !== (kind === 'deny' ? 'deny' : 'allow') ||
      Object.keys(r).some(key => key !== 'decision' && key !== 'reason')
    )
      return;
  }
  const body = JSON.stringify(p.detail);
  if (
    !body ||
    !p.detail ||
    typeof p.detail !== 'object' ||
    body.length > 24000 ||
    (!Object.keys(p.detail).length && !p.toolName.startsWith('mcp__')) ||
    body !== JSON.stringify(row.input) ||
    (row.inputText && body !== row.inputText)
  )
    return;
  const full = [p.toolName, p.summary, body].join('\n');
  if (
    !clean(full, 26000) ||
    privateField.test(full) ||
    /(?:password|token|cookie|authorization|private[_-]?key|secret|api[_-]?key)["']?\s*[:=]|\\u(?:202[a-e]|206[6-9])|[\u200b-\u200f\ufeff]/iu.test(
      full,
    )
  )
    return;
  return { kind: 'permission', tool: p.toolName, detail: p.detail };
}

export function interaction(state, command) {
  const match = galamaPending(state, command);
  if (!match) return;
  const { item, row, turnId } = match;
  const p = item.payload;
  const simple =
    item.anchorRowId != null &&
    !item.autoResolution &&
    (p.kind === 'permission' ? permission(item, row) : p.kind === 'userInput' && question(p));
  const stamp = digest(
    JSON.stringify([
      state.sessionId,
      command,
      turnId,
      state.config?.mode,
      item.interactionId,
      item.createdAt,
      item.anchorRowId,
      row?.rowId,
      p,
      simple?.kind,
    ]),
  );
  return {
    stamp,
    id: item.interactionId,
    turnId,
    anchor: item.anchorRowId,
    ...(p.kind === 'workspaceHookReview' ? { workspace: p.workspaceIdentity } : {}),
    type: item.kind,
    details: simple || { kind: 'native' },
  };
}

function response(current, input) {
  if (current.kind === 'permission') {
    ensure(
      (input.decision === 'allowOnce' || input.decision === 'deny') && input.answers === undefined,
      changed,
    );
    return { optionId: input.decision };
  }
  ensure(current.kind === 'question' && input.decision === undefined, changed);
  const { answers } = input;
  ensure(Array.isArray(answers) && answers.length === current.questions.length, '请逐项回答。');
  const content = {},
    entries = [];
  current.questions.forEach(({ options, question, multi }, index) => {
    const selected = answers[index];
    ensure(
      Array.isArray(selected) &&
        selected.length &&
        (multi || selected.length === 1) &&
        selected.length <= options.length &&
        new Set(selected).size === selected.length &&
        selected.every(n => Number.isSafeInteger(n) && n >= 0 && n < options.length),
      '请重新核对选项。',
    );
    const values = selected.map(n => options[n].label);
    entries.push([question, values.join(', ')]);
    content['answer_' + index] = multi ? values : values[0];
  });
  content.answers = Object.fromEntries(entries);
  if (answers.length === 1) content.answer = content.answer_0;
  return { action: 'accept', content };
}

export async function handleInteraction(state, session, input, agent, signal) {
  const current = interaction(state, input.command);
  ensure(current && current.stamp === input.promptStamp && state.sessionId === session.sessionId, changed);
  if (current.workspace)
    ensure(current.workspace === (session.workspaceIdentity?.trim() || session.workspacePath), changed);
  if (input.op === 'prompt') return { stamp: current.stamp, ...current.details };
  if (input.op === 'nativeReview') {
    // Consumed by the trusted top-level preload, never the sandbox or model.
    return {
      sessionId: session.sessionId,
      workspacePath: session.workspacePath,
      workspaceIdentity: session.workspaceIdentity,
      projectId: session.project?.projectId,
      command: input.command,
      turn: current.turnId,
      anchor: current.anchor,
      id: current.id,
      type: current.type,
    };
  }
  ensure(
    input.op === 'answer' && input.approved === true && input.confirm === true && input.requestId,
    changed,
  );
  const answer = response(current.details, input);
  signal.throwIfAborted();
  const result = await agent().sendConversationCommandV4({
    workspaceIdentity: session.workspaceIdentity,
    workspacePath: session.workspacePath,
    envelope: {
      type: 'resolveInteraction',
      sessionId: session.sessionId,
      commandId: input.requestId,
      clientId: 'galama',
      issuedAt: Date.now(),
      payload: { interactionId: current.id, answer },
    },
  });
  const by = result?.result?.resolvedBy;
  ensure(
    result?.status === 'accepted' &&
      (!by ||
        (by.clientId === 'galama' && (answer.optionId === undefined || by.optionId === answer.optionId))),
    '未能确认处理结果。请查看原任务，没有自动重发。',
  );
  return { accepted: true };
}
