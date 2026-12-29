import test from 'node:test';
import assert from 'node:assert/strict';
import { interaction, handleInteraction } from '../desktop/window/interactions.mjs';
import { observedTurn, waitingCommand } from '../desktop/window/session-stream.mjs';

function fixture() {
  const session = {
    sessionId: 's',
    workspaceIdentity: 'desk',
    workspacePath: 'atlas',
    project: { projectId: 'abc' },
  };
  const detail = { title: '查看页码', code: 'await page.domSnapshot()', timeout_ms: 30000 };
  const tool = { toolCallId: 'tc', toolName: 'mcp__node_repl__js' };
  const row = {
    ...tool,
    rowId: 9,
    kind: 'toolCall',
    turnId: 't',
    status: 'pendingApproval',
    input: detail,
    inputText: JSON.stringify(detail),
    approvalInteractionId: 'p',
  };
  const once = {
    kind: 'allowOnce',
    optionId: 'allowOnce',
    response: { decision: 'allow', reason: 'single' },
  };
  const payload = {
    ...tool,
    kind: 'permission',
    detail,
    summary: '执行浏览器操作',
    freeText: true,
    modeSwitch: 'choose',
    fullAccessOption: { kind: 'custom', optionId: 'fullAccess', response: { decision: 'deny' } },
    options: [
      once,
      {
        kind: 'allowAlways',
        optionId: 'allowAlways',
        response: { decision: 'allow', permissionUpdates: [{ type: 'addRules' }] },
      },
      { kind: 'deny', optionId: 'deny', response: { decision: 'deny' } },
    ],
  };
  const item = { kind: 'permission', payload, interactionId: 'p', createdAt: 11, anchorRowId: 9 };
  const state = {
    sessionId: 's',
    config: { mode: 'build' },
    rows: {
      window: [{ rowId: 7, kind: 'turnHeader', turnId: 't', sourceCommandId: 'c', state: 'running' }, row],
    },
    pendingInteractions: [item],
  };
  const stamp = interaction(state, 'c').stamp;
  const sent = [];
  const controller = new AbortController();
  const send = async args => {
    sent.push(args);
    return {
      status: 'accepted',
      result: { resolvedBy: { clientId: 'galama', optionId: args.envelope.payload.answer.optionId } },
    };
  };
  const act = (more, sendCommand = send) =>
    handleInteraction(
      state,
      session,
      {
        command: 'c',
        promptStamp: stamp,
        requestId: 'unit',
        approved: true,
        confirm: true,
        op: 'answer',
        decision: 'allowOnce',
        ...more,
      },
      () => ({ sendConversationCommandV4: sendCommand }),
      controller.signal,
    );
  return { row, state, once, item, payload, act, sent, session, controller, stamp };
}
test('approval preview stays out of the progress report, full controls use the native local session', async () => {
  const { state, stamp, act, sent, session } = fixture();
  const r = observedTurn(state, 'c');
  assert.equal(r.status, 'needs_attention');
  assert.equal(r.promptKind, 'permission');
  assert.equal(r.promptStamp, stamp);
  assert.doesNotMatch(JSON.stringify(r), /查看页码|domSnapshot|allowAlways|fullAccess/);
  const preview = await act({ op: 'prompt' });
  assert.equal(preview.tool, 'mcp__node_repl__js');
  assert.equal(preview.detail.code, 'await page.domSnapshot()');
  assert.doesNotMatch(JSON.stringify(preview), /allowAlways|fullAccess|permissionUpdates/);
  const native = await act({ op: 'nativeReview', workspacePath: 'other', sessionId: 'other', id: 'other' });
  assert.deepEqual(native, {
    command: 'c',
    id: 'p',
    sessionId: 's',
    anchor: 9,
    turn: 't',
    type: 'permission',
    workspacePath: session.workspacePath,
    workspaceIdentity: 'desk',
    projectId: 'abc',
  });
  assert.equal(sent.length, 0);
});
test('the only local shortcuts resolve a single exact interaction, never grant project access or change mode', async () => {
  for (const decision of ['allowOnce', 'deny']) {
    const { act, sent } = fixture();
    await act({
      decision,
      optionId: 'allowAlways',
      interactionId: 'another',
      mode: 'yolo',
      freeText: 'never',
      content: {},
    });
    assert.equal(sent.length, 1);
    const envelope = sent[0].envelope;
    assert.equal(envelope.type, 'resolveInteraction');
    assert.equal(envelope.sessionId, 's');
    assert.deepEqual(envelope.payload, { interactionId: 'p', answer: { optionId: decision } });
  }
  const { act, sent } = fixture();
  for (const data of [
    { decision: 'allowAlways' },
    { decision: 'fullAccess' },
    { decision: 'allowSession' },
    { decision: null },
    { answers: [[0]] },
    { approved: false },
    { confirm: false },
    { promptStamp: 'stale' },
    { command: 'stale' },
    { requestId: '' },
  ])
    await assert.rejects(act(data));
  assert.equal(sent.length, 0);
});
test('a broader, different, hidden or sensitive tool input can only use native review', async () => {
  for (const alter of [
    f => (f.once.response.permissionUpdates = []),
    f => (f.once.response.modifiedInput = {}),
    f => (f.once.kind = 'custom'),
    f => (f.once.optionId = 'allowAlways'),
    f => f.payload.options.push(f.once),
    f => f.payload.options.pop(),
    f => (f.payload.modeSwitch = 'fullAccessOnly'),
    f => (f.payload.origin = { kind: 'subagent' }),
    f => (f.payload.detail = { code: 'other' }),
    f => (f.row.inputText = '{}'),
    f => (f.row.approvalInteractionId = 'other'),
    f => (f.row.toolCallId = 'next'),
    f => (f.row.status = 'running'),
    f => (f.payload.summary = '请提供密码'),
    f => (f.item.autoResolution = { state: 'visibleCountdown' }),
    f => (f.payload.detail.code = 'a'.repeat(30000)),
    f => (f.payload.detail.code = 'look \u202echange'),
  ]) {
    const f = fixture();
    alter(f);
    if (f.row.input === f.payload.detail && f.row.inputText !== '{}')
      f.row.inputText = JSON.stringify(f.row.input);
    const current = interaction(f.state, 'c');
    assert.deepEqual(current.details, { kind: 'native' });
    await assert.rejects(f.act({}));
    await assert.rejects(f.act({ promptStamp: current.stamp }));
    assert.equal(f.sent.length, 0);
  }
});
test('duplicate ids, stale scopes, cancellation, late and foreign receipts cannot authorize a second tool', async () => {
  for (const alter of [
    f => f.state.pendingInteractions.push(f.item),
    f => (f.state.rows.window[0].state = 'completedSuccess'),
    f => (f.item.anchorRowId = 2),
    f => (f.row.turnId = 'other'),
    f => (f.session.sessionId = 'x'),
    f => (f.state.config.mode = 'auto'),
    f => (f.payload.summary = 'renewed'),
    f => f.controller.abort(),
  ]) {
    const f = fixture();
    alter(f);
    await assert.rejects(f.act({}));
    assert.equal(f.sent.length, 0);
  }
  for (const status of ['noop', 'duplicate', 'rejected', 'stale'])
    await assert.rejects(fixture().act({}, async () => ({ status })));
  for (const by of [
    { clientId: 'other', optionId: 'allowOnce' },
    { clientId: 'galama', optionId: 'deny' },
  ]) {
    await assert.rejects(fixture().act({}, async () => ({ status: 'accepted', result: { resolvedBy: by } })));
  }
});

test('an original task with a unique pending form can be followed without an execution ID', () => {
  const { state, row, item } = fixture();
  assert.equal(waitingCommand(state), 'c');
  assert.equal(interaction(state, 'c').details.kind, 'permission');
  state.rows.window.push({ ...state.rows.window[0], rowId: 0, sourceCommandId: 'other', turnId: 'wait' });
  assert.equal(waitingCommand(state), undefined);
  state.rows.window.pop();
  state.pendingInteractions = [{ ...item, interactionId: 'other', anchorRowId: 5 }, item];
  assert.equal(interaction(state, 'c'), undefined);
  state.pendingInteractions = [item];
  state.remoteSessionId = 'remote';
  assert.equal(interaction(state, 'c'), undefined);
  delete state.remoteSessionId;
  row.turnId = 'old';
  assert.equal(waitingCommand(state), undefined);
});
test('a missing anchor requires a single exact tool match and ZCode controls', async () => {
  for (const kind of ['permission', 'userInput', 'pluginInstall']) {
    const { state, item, payload, row, act, sent } = fixture();
    item.anchorRowId = null;
    item.kind = payload.kind = kind;
    assert.equal(observedTurn(state, 'c').promptKind, 'native');
    const promptStamp = interaction(state, 'c').stamp;
    const args = await act({ op: 'nativeReview', promptStamp });
    assert.equal(args.type, kind);
    assert.equal(args.anchor, null);
    await assert.rejects(act({ promptStamp }));
    assert.equal(sent.length, 0);
    state.rows.window.push({ ...row, rowId: 12, turnId: 'duplicate' });
    assert.equal(interaction(state, 'c'), undefined);
    state.rows.window.pop();
    payload.toolCallId = 'missing';
    assert.equal(interaction(state, 'c'), undefined);
  }
});
test('hook trust remains with ZCode and requires the same workspace, live run and bundle', async () => {
  const { state, act, sent, item } = fixture();
  item.anchorRowId = null;
  item.kind = 'workspaceHookReview';
  const p = (item.payload = {
    kind: item.kind,
    interactionId: item.interactionId,
    sessionId: state.sessionId,
    runId: 'run',
    reviewFlowId: 'flow',
    warningCode: 'workspace_hooks_execute_code',
    bundleDigest: 'example',
    workspaceIdentity: 'desk',
    deadlineAt: Date.now() + 60000,
  });
  assert.equal(interaction(state, 'c'), undefined);
  state.control = { activeWorks: [{ sourceCommandId: 'c', foregroundExecutionId: 'run' }] };
  const promptStamp = interaction(state, 'c').stamp;
  assert.equal(observedTurn(state, 'c').promptKind, 'native');
  assert.equal((await act({ op: 'nativeReview', promptStamp })).type, item.kind);
  await assert.rejects(act({ promptStamp }));
  p.workspaceIdentity = 'other';
  await assert.rejects(act({ op: 'nativeReview', promptStamp: interaction(state, 'c').stamp }));
  p.workspaceIdentity = 'desk';
  state.workspaceHookAdmission = { bundleDigest: 'other' };
  assert.equal(interaction(state, 'c'), undefined);
  state.workspaceHookAdmission = { bundleDigest: 'example' };
  p.remoteSessionId = 'remote';
  assert.equal(interaction(state, 'c'), undefined);
  delete p.remoteSessionId;
  p.deadlineAt = Date.now() - 1;
  assert.equal(interaction(state, 'c'), undefined);
  assert.equal(sent.length, 0);
});
