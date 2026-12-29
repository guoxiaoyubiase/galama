import test from 'node:test';
import assert from 'node:assert/strict';
import { interaction, handleInteraction } from '../desktop/window/interactions.mjs';
import { observedTurn } from '../desktop/window/session-stream.mjs';

function fixture() {
  const option = label => ({ label, value: label, description: '颜色 ' + label });
  const p = {
    kind: 'userInput',
    toolName: 'AskUserQuestion',
    questions: [
      { question: '清点用什么颜色？', header: '颜色', options: ['橙色', '蓝色'].map(option) },
      {
        question: '哪些组需要？',
        header: '分组',
        options: ['河流', '山地', '松树'].map(option),
        multiSelect: true,
      },
    ],
  };
  const item = { kind: 'userInput', anchorRowId: 4, interactionId: 'ask123', createdAt: 17502, payload: p };
  const state = {
    sessionId: 's',
    pendingInteractions: [item],
    rows: {
      window: [
        { rowId: 1, kind: 'turnHeader', sourceCommandId: 'earlier', turnId: 'prev', state: 'running' },
        { rowId: 3, kind: 'turnHeader', sourceCommandId: 'command', turnId: 'turn', state: 'running' },
        { rowId: 4, kind: 'toolCall', toolName: 'AskUserQuestion', turnId: 'turn', status: 'running' },
      ],
    },
  };
  const stamp = interaction(state, 'command').stamp;
  const sent = [];
  const agent = () => ({
    sendConversationCommandV4: async r => {
      sent.push(r);
      return { status: 'accepted' };
    },
  });
  const input = {
    op: 'answer',
    requestId: 'r',
    confirm: true,
    approved: true,
    answers: [[1], [0, 2]],
    command: 'command',
    promptStamp: stamp,
  };
  const run = changes =>
    handleInteraction(
      state,
      { sessionId: 's', workspaceIdentity: 'w', workspacePath: 'test' },
      { ...input, ...changes },
      agent,
      new AbortController().signal,
    );
  return { state, p, stamp, item, sent, input, run };
}
test('only a specific native question can be submitted, with explicit choices and no new conversation', async () => {
  const { state, stamp, run, sent } = fixture();
  assert.equal(interaction(state, 'earlier'), undefined);
  const progress = observedTurn(state, 'command');
  assert.equal(progress.status, 'needs_attention');
  assert.equal(progress.promptStamp, stamp);
  assert.doesNotMatch(JSON.stringify(progress), /颜色|山地|松树/);
  const { questions } = await run({ op: 'prompt' });
  assert.ok(questions[1].multi);
  assert.equal(sent.length, 0);
  for (const bad of [
    { confirm: false },
    { approved: false },
    { promptStamp: 'stale' },
    { command: 'earlier' },
    { answers: [[1, 0], [0]] },
    { answers: [[], [1]] },
    { answers: [[2], [0]] },
    { answers: [[0], [0, 0]] },
    { answers: [['1'], [1]] },
    { answers: [[0]] },
  ])
    await assert.rejects(run(bad));
  assert.equal(sent.length, 0);
  await run();
  assert.equal(sent.length, 1);
  const { type, payload, sessionId } = sent[0].envelope;
  assert.equal(type, 'resolveInteraction');
  assert.equal(sessionId, 's');
  assert.deepEqual(payload, {
    interactionId: 'ask123',
    answer: {
      action: 'accept',
      content: {
        answers: { '清点用什么颜色？': '蓝色', '哪些组需要？': '河流, 松树' },
        answer_0: '蓝色',
        answer_1: ['河流', '松树'],
      },
    },
  });
});
test('a live change of prompt, role, plan or native permission invalidates the question', async () => {
  for (const change of [
    ({ p }) => (p.sensitive = true),
    ({ p }) => (p.kind = 'permission'),
    ({ item }) => (item.kind = 'permission'),
    ({ item }) => (item.interactionId = 'changed'),
    ({ p }) => (p.toolName = 'ExitPlanMode'),
    ({ p }) => (p.schema = { interaction: 'plan_approval' }),
    ({ p }) => (p.answerDrafts = { 0: ['蓝色'] }),
    ({ p }) => (p.questions[0].question = '输入密码'),
    ({ p }) => p.questions[0].options.reverse(),
    ({ p }) => (p.questions[0].options[0].value = '另一份文本'),
    ({ state }) => (state.rows.window[1].state = 'completedSuccess'),
    ({ state }) => state.pendingInteractions.push(state.pendingInteractions[0]),
    ({ state }) => (state.sessionId = 'another'),
  ]) {
    const f = fixture();
    change(f);
    await assert.rejects(f.run(), /原请求/);
    assert.equal(f.sent.length, 0);
  }
});
