import { strict as assert } from 'node:assert';
import test from 'node:test';
import { commands, inventory, verifyMcp, changeExtension } from '../desktop/window/extensions.mjs';
import { traceTools, observedTurn, replyCheck } from '../desktop/window/session-stream.mjs';
import { listSkills, skillName } from '../desktop/shared/skills.mjs';

test('command selection sends a single enabled Markdown prompt for a single scope and drops paths', async () => {
  const current = {
    name: '/team/run',
    id: 'one',
    enabled: true,
    source: 'user',
    scope: 'project',
    prompt: '仅使用 $ARGUMENTS',
    filePath: 'not-to-forward',
  };
  const get = () => ({
    list: async ({ workspacePath }) => ({
      commands: [
        { ...current, id: workspacePath },
        { ...current, name: '/inactive', enabled: false },
        { ...current, name: '/hidden', source: 'plugin', pluginEnabled: false },
        { ...current, name: '/new-galama' },
        { ...current, name: '/empty', prompt: '' },
        { ...current, name: '/internal', source: 'internal' },
      ],
    }),
  });
  assert.equal(skillName('/team/run demo'), current.name);
  assert.equal(skillName('见 /team/run'), undefined);
  const device = { skills: (_, a) => commands(get, a.roots, a.name) };
  const list = await commands(get, ['root']);
  assert.deepEqual(
    list.map(x => x.name),
    [current.name],
  );
  assert.doesNotMatch(JSON.stringify(list), /not-to-forward|ARGUMENTS/);
  const value = await listSkills(device, 1, ['root'], current.name);
  assert.equal(value.body, current.prompt);
  assert.equal(value.command, true);
  assert.doesNotMatch(JSON.stringify(value), /not-to-forward/);
  await assert.rejects(listSkills(device, 1, ['a', 'b'], current.name), /同名/);
  await assert.rejects(listSkills(device, 1, [], '/empty'), /未找到/);
});

test('native MCP inventory is status-only, omits private material and revalidates scope and readiness', async () => {
  const project = root => ({ local: { roots: [{ rootPath: root }] } });
  const info = {
    status: 'connected',
    toolCount: 1,
    transport: 'stdio',
    workspaceTrust: { trusted: true, declarationDigest: 'r1' },
  };
  const access = {
    agent: () => ({
      listMcpServerStatuses: async a => {
        assert.equal(a.mode, 'status');
        assert.equal(a.mcpServers, undefined);
        return {
          statuses: {
            sample: { ...info, authorization: { authorizationUrl: 'do-not-copy' } },
            unsafe: { ...info, workspaceTrust: { trusted: false } },
            off: { ...info, status: 'disabled' },
          },
        };
      },
    }),
    plugins: () => ({
      listPlugins: async () => ({
        plugins: [
          { name: 'tester', enabled: true, dataPath: 'do-not-copy', userConfig: { value: 'do-not-copy' } },
        ],
      }),
    }),
  };
  const state = await inventory(access, project('a'));
  assert.equal(state.plugins.length, 1);
  assert.doesNotMatch(JSON.stringify(state), /do-not-copy/);
  assert.deepEqual(
    state.servers.filter(x => x.ready).map(x => x.name),
    ['sample'],
  );
  const selected = state.servers[0];
  await verifyMcp(access, project('a'), selected);
  await assert.rejects(verifyMcp(access, project('b'), selected), /变化/);
  info.workspaceTrust.declarationDigest = 'r2';
  await assert.rejects(verifyMcp(access, project('a'), selected), /变化/);
  info.status = 'failed';
  await assert.rejects(verifyMcp(access, project('a'), selected), /变化/);
});

test('MCP verification requires a successful native tool row on the exact completed turn', () => {
  const call = { kind: 'toolCall', turnId: 't1', toolName: 'mcp__lab__probe', status: 'success' };
  const head = { kind: 'turnHeader', sourceCommandId: 'ok', turnId: 't1', state: 'completedSuccess' };
  const proof = (extra, header = head) =>
    traceTools({ rows: { window: [header, { ...call, ...extra }] } }, 'ok', 'lab');
  assert.equal(proof({}).tool, call.toolName);
  assert.equal(proof({ status: 'running' }).activity, call.toolName);
  for (const x of [
    { kind: 'assistantText' },
    { status: 'error' },
    { turnId: 't0' },
    { toolName: 'mcp__lab2__probe' },
    { status: 'cancelled' },
  ])
    assert.equal(proof(x).tool, undefined);
  assert.equal(proof({}, { ...head, state: 'failed' }).tool, undefined);
});
test('an approval is attached to its own native turn and remains there until ZCode resolves it', () => {
  const head = { kind: 'turnHeader', turnId: 'a', state: 'running', sourceCommandId: 'abc' };
  const tool = { kind: 'toolCall', turnId: 'a', rowId: 5, toolName: 'mcp__lab__probe', status: 'running' };
  const state = {
    rows: { window: [head, tool] },
    pendingInteractions: [{ kind: 'permission', anchorRowId: 6 }],
  };
  assert.equal(observedTurn(state, 'xyz'), undefined);
  assert.equal(observedTurn(state, 'abc').status, 'running');
  state.pendingInteractions[0].anchorRowId = 5;
  assert.equal(observedTurn(state, 'abc').attention, 'approval');
  state.pendingInteractions = [];
  tool.status = 'pendingApproval';
  assert.equal(observedTurn(state, 'abc').status, 'needs_attention');
  head.state = 'completedInterrupted';
  assert.equal(observedTurn(state, 'abc').status, 'interrupted');
  state.rows.window.push({ ...head });
  assert.equal(observedTurn(state, 'abc'), undefined);
});
test('native success cannot excuse a missing explicit reply constraint or a failed turn', () => {
  const head = {
    kind: 'turnHeader',
    turnId: '1',
    sourceCommandId: 'c',
    state: 'completedSuccess',
    fileChanges: { state: 'active', files: 3 },
  };
  const input = { kind: 'userInput', turnId: '1', text: '请输出表格。最后单独写「校验完成」。' };
  const answer = { kind: 'assistantText', turnId: '1', state: 'complete', text: '只有前半部分' };
  const state = { rows: { window: [head, input, answer] } };
  assert.match(observedTurn(state, 'c').issue, /末尾/);
  answer.text = '1'.repeat(2500) + '中心关键字' + '2'.repeat(2000) + '\n校验完成';
  input.text += '回复必须包含「中心关键字」';
  const result = observedTurn(state, 'c');
  assert.equal(result.issue, undefined);
  assert.equal(result.files, 3);
  assert.equal(result.body.includes('中心关键字'), false);
  assert.equal(replyCheck('不要只回答「你好」', '大家好'), undefined);
  assert.equal(replyCheck('请解释「只回答“确认”」这个要求', '解释'), undefined);
  assert.ok(replyCheck('只回答“确认”', '拒绝'));
  head.state = 'failed';
  assert.equal(observedTurn(state, 'c').status, 'failed');
});

test('plugin switches bind to one installed and trusted version, with workspace-only scope and readback', async () => {
  const plugin = {
    id: 'probe@official',
    name: 'probe',
    marketplace: 'official',
    enabled: false,
    version: '1',
    rootPath: 'local-scope',
    workspaceTrust: { state: 'trusted', declarationDigest: 'a' },
  };
  const place = { local: { roots: [{ rootPath: 'test' }] } };
  const writes = [];
  let apply = false;
  const get = {
    plugins: () => ({
      listPlugins: async () => ({ plugins: [{ ...plugin }] }),
      setPluginEnabled: async input => {
        writes.push(input);
        if (apply) plugin.enabled = input.enabled;
        return { enabled: input.enabled, plugin };
      },
    }),
    agent: () => ({ listMcpServerStatuses: async () => ({ statuses: {} }) }),
  };
  const details = async () => (await inventory(get, place)).plugins[0];
  const { toggle } = await details();
  const toggleOn = changes =>
    changeExtension(
      get,
      place,
      { toggle, approved: true, requestId: 'temporary', enabled: true, ...changes },
      new AbortController().signal,
    );
  assert.ok(toggle);
  assert.doesNotMatch(JSON.stringify(await details()), /local-scope/);
  await assert.rejects(toggleOn({ approved: false }));
  plugin.workspaceTrust.state = 'pending';
  assert.equal((await details()).toggle, undefined);
  await assert.rejects(toggleOn());
  plugin.workspaceTrust.state = 'trusted';
  plugin.version = '2';
  await assert.rejects(toggleOn());
  plugin.version = '1';
  assert.equal(writes.length, 0);
  await assert.rejects(toggleOn(), /尚未确认/);
  apply = true;
  assert.deepEqual(await toggleOn(), { enabled: true });
  await assert.rejects(toggleOn());
  assert.equal(writes.length, 2);
  assert.deepEqual(writes[0], {
    workspacePath: 'test',
    scope: 'workspace',
    pluginId: 'probe@official',
    enabled: true,
    operationId: 'temporary',
  });
});
