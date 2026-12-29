// The helper must discover and recheck the explicitly named non-default
// controls without exposing the values or other items in the drop-down.
import assert from 'node:assert/strict';
import { probe } from './probe.mjs';
import { Native } from '../../desktop/host/native.mjs';
import { readbackPlan } from '../../desktop/host/control-policy.mjs';
const goal =
  '在「活动代号」文本框里填写「常青」，下拉框「分组」中选择「按周」，勾选「显示标尺」，点击「生成预览」。';
const target = 'window';
const { named } = readbackPlan({ target, goal });
assert.equal(named.length, 4);
const grants = named.map(({ kind, field, label }) => ({ kind, label: field || label }));
const native = new Native();
const abort = new AbortController();
const host = await probe();
let session;
try {
  await host.paint('CUSTOM');
  session = await native.session(target, abort.signal, () => {}, {
    title: host.name,
    confirm: async info => assert.equal(info.title, host.name),
  });
  const options = (await session.observe('')).choices;
  assert.ok(grants.every(g => !options.some(c => c.label === g.label)));
  for (const step of grants) {
    const view = await session.observe(goal, true, grants);
    assert.ok(!JSON.stringify(view).includes('按日'));
    const action = view.choices.find(c => c.label === step.label && c.kind === step.kind);
    assert.ok(action, JSON.stringify([step, view.choices]));
    console.log(await session.perform(action, action.kind === 'fill' ? '常青' : ''));
  }
  assert.deepEqual(await host.more(), ['常青', 1, 1, 1]);
  await assert.rejects(session.observe('', true, [{ kind: 'check', label: '同步数据' }]));
  console.log(
    'PASS a real named field, combo selection, checkbox, preview, no unrequested options or side effects',
  );
} finally {
  await session?.dispose();
  await native.dispose();
  await host.close();
}
