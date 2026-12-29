import test from 'node:test';
import assert from 'node:assert/strict';
import { readbackPlan, remaining, windowScope } from '../desktop/host/control-policy.mjs';
import { windowRoute } from '../desktop/host/window-route.mjs';
import { operationRecord, operationStatus } from '../desktop/host/operation.mjs';
import { validatePlan } from '../desktop/host/luna.mjs';
import { toolChoice, turnTools, selectTools, resetTools } from '../desktop/host/tools.mjs';
const goal = '先在窗口「计划」中填写「早晨」，然后到窗口「进度」点击「预览」，回到窗口「计划」点击「预览」。';
const target = 'window';
const request = { target, goal, ...windowScope(goal) };
const plan = readbackPlan(request);
test('desktop mode is explicit and local, and a quoted value cannot select a screen', () => {
  assert.deepEqual(windowScope('在窗口「工作」的备注框填写「跨应用和整屏预览」。'), { windowTitle: '工作' });
  assert.deepEqual(windowScope('不要整屏实况，只操作此窗口。', true), {});
  assert.deepEqual(windowScope('在这个窗口点击「预览」。', true), { desktop: true });
  assert.deepEqual(windowScope('使用整个桌面，看窗口状态。'), { desktop: true });
  assert.deepEqual(windowScope('在「统计」窗口点击预览。'), { windowTitle: '统计' });
  assert.deepEqual(windowScope('把「窗口一」填入标题框，不要切到窗口「二」。'), {});
  assert.throws(() => windowScope('不要整屏实况，' + goal));
  assert.throws(() => windowScope('打开窗口「A」再到窗口「B」点击「预览」'), /控件名称/);
  assert.throws(() =>
    windowScope(
      '在窗口「A」点击预览，窗口「B」点击预览，窗口「C」点击预览，窗口「D」点击预览，窗口「E」点击预览',
    ),
  );
  const state = new Map([['current', 'x']]);
  const db = {
    pref(key, value) {
      if (arguments.length > 1) state.set(key, value);
      return state.get(key);
    },
    tx: fn => fn(),
  };
  selectTools(db, 'x', { mode: 'computer-use', mobile: false, desktop: true, byDefault: false });
  assert.ok(turnTools(db, 'x', '@browser-use 查一下').desktop);
  assert.ok(!toolChoice(db, 'y').desktop);
  resetTools(db, 'x');
  assert.ok(!turnTools(db, 'x', '操作电脑'));
});
test('routes follow the approved literal order, including identical controls in two apps and a visit back to A', () => {
  assert.equal(request.desktop, true);
  assert.deepEqual(
    request.windows.map(w => w.title),
    ['计划', '进度'],
  );
  assert.deepEqual(
    plan.named.map(s => s.surface),
    [0, 1, 0],
  );
  const prefix = [{ kind: 'fill', label: '标题', value: '早晨', surface: 0 }];
  const last = { kind: 'click', label: '预览', surface: 0 };
  assert.equal(remaining(plan, [...prefix, last]).named.length, 2);
  assert.equal(remaining(plan, [...prefix, { ...last, surface: 1 }, last]).named.length, 0);
  const log = operationRecord(request, ['one'], prefix, { binding: 'a'.repeat(64) });
  assert.equal(operationStatus({ operation: log }), 'review');
  assert.equal(log.window, undefined);
  const byOrder = '先在第一个窗口点击「预览」，然后在第二个窗口勾选「自动换行」。';
  assert.deepEqual(
    windowScope(byOrder).windows.map(w => w.title),
    [null, null],
  );
  const routed = validatePlan(
    JSON.stringify({
      reply: '开始',
      remember: [],
      steps: [
        { kind: 'computer', target },
        { kind: 'computer', target },
      ],
    }),
    byOrder,
  );
  assert.equal(routed.steps.length, 1);
  assert.equal(routed.steps[0].goal, byOrder);
});
test('custom field and combo grant carry exact user labels and keep field values out of discovery', async () => {
  const text = '窗口「活动」的「活动代号」文本框中填写「春天」，下拉框「组别」里选择「红队」。';
  const scope = windowScope(text);
  const requirements = readbackPlan({ target, goal: text });
  assert.deepEqual(requirements.named, [
    { kind: 'fill', field: '活动代号', label: '春天' },
    { kind: 'combo', label: '组别 → 红队' },
  ]);
  const route = windowRoute({ target, goal: text, ...scope }, { native: {}, duplex: {} });
  assert.deepEqual(route.controls(requirements), [
    { kind: 'fill', label: '活动代号' },
    { kind: 'combo', label: '组别 → 红队' },
  ]);
});
test('preflight rejects duplicate bindings without invoking actions and releases every process', async () => {
  const released = [];
  const native = {
    session: async (_, signal, progress, opts) => ({
      binding: 'a',
      dispose: () => released.push(opts.title),
    }),
  };
  const route = windowRoute(request, {
    native,
    signal: new AbortController().signal,
    progress: () => {},
    duplex: { revision: 0 },
    prefix: [],
  });
  await assert.rejects(route.select(plan, plan.named[0]), /同一个窗口/);
  await route.close();
  assert.deepEqual(released, ['计划', '进度']);
  assert.throws(
    () => windowRoute({ ...request, windows: [...request.windows].reverse() }, { native }),
    /跨应用/,
  );
  assert.throws(() => windowRoute({ ...request, desktop: false }, { native }), /跨应用/);
});

test('cross-window status transfer is opt-in, local, exact and isolated from other actions', () => {
  const goal = '把第一个窗口中以「进度」开头的状态文字复制到第二个窗口的「备注」输入框。';
  const scope = windowScope(goal);
  assert.equal(scope.readText, undefined);
  assert.deepEqual(scope.transfer, { prefix: '进度', field: '备注' });
  assert.equal(scope.windows.length, 2);
  const job = { goal, target, ...scope };
  const context = { prefix: [] };
  assert.throws(() => windowRoute({ ...job, transfer: undefined }, context));
  assert.throws(() => windowRoute({ ...job, transfer: { prefix: '计划', field: '备注' } }, context));
  assert.throws(() => windowRoute({ ...job, operation: { receipts: [], pending: true } }, context));
  assert.throws(() => windowRoute({ ...job, grantId: 'remote' }, context));
  assert.throws(() => windowRoute({ ...job, readText: true }, context));
  for (const altered of [
    goal.replace('第二个', '第五个'),
    goal.replace('进度', '验证码'),
    goal.replace('备注', 'Password'),
    goal.replace('状态文字', '账号信息'),
    goal.replace('第二个', '第一个'),
    goal + '再点预览。',
    '不要' + goal,
    '在窗口「打卡」点击「预览」，不要在窗口「记录」填写「明天」，然后点击「下一页」。',
  ])
    assert.throws(() => windowScope(altered), undefined, altered);
  assert.deepEqual(windowScope('在窗口「计划」点击「预览」，不要切到窗口「记录」。'), {
    windowTitle: '计划',
  });
  assert.deepEqual(windowScope('在窗口「计划」的标题框填写「第五个窗口，打开全屏」。'), {
    windowTitle: '计划',
  });
});
test('reject sensitive, ambiguous or altered static labels before reviewing or writing', async () => {
  const goal = '请把窗口「汇总」中以「统计」开头的状态文字复制到窗口「笔记」的「备注」输入框。';
  const job = { goal, target, ...windowScope(goal) };
  const options = { choices: [{ kind: 'fill', label: '备注' }] };
  for (const body of [
    undefined,
    '统计 1\n统计 2',
    '统计秘钥',
    '统计：123-456',
    '统计\u202e数',
    '统计 https://a.test',
    '价格',
    '统计' + 'a'.repeat(159),
  ]) {
    let reviewed = false;
    const native = {
      session: async (_, signal, p, params) => ({
        binding: params.title,
        observe: async () => (params.matchLabel ? { choices: [], body } : options),
        dispose() {},
      }),
    };
    const route = windowRoute(job, {
      native,
      prefix: [],
      signal: new AbortController().signal,
      duplex: {
        revision: 0,
        confirmWindow: async () => {
          reviewed = true;
        },
      },
    });
    await assert.rejects(route.select(readbackPlan(job)), /状态文字/);
    assert.equal(reviewed, false);
    await route.close();
  }
});
