import test from 'node:test';
import assert from 'node:assert/strict';
import {
  operationRecord,
  operationStatus,
  resumePrefix,
  resumeOperation,
  resumeInfo,
} from '../desktop/host/operation.mjs';
import { readbackPlan, remaining, needsVisibleText } from '../desktop/host/control-policy.mjs';
import { runComputer } from '../desktop/host/computer.mjs';
import { digest } from '../desktop/shared/content.mjs';

const origin = 'https://docs.python.org/3.13/library/';
const binding = digest('one window only');
const typed = { kind: 'fill', label: '标题', value: '海滨' };
const windowJob = {
  kind: 'computer',
  target: 'window',
  goal: '在标题框中填写「海滨」，点击「预览」，等待状态栏出现「预览完成」，再点击「下一页」。',
  needsApproval: true,
  approved: true,
  readText: true,
};
const interrupted = (p, operation) => ({
  kind: 'computer',
  state: 'interrupted',
  id: 'source',
  payload: { ...p, operation },
});
const log = operationRecord(windowJob, ['已填写「标题」，回读一致。'], [typed], { binding });

test('reconstruct only matched steps, carry cost and no form values or old approval', () => {
  assert.equal(log.next, 1);
  assert.ok(!JSON.stringify(log).includes('海滨'));
  const next = resumeOperation(interrupted(windowJob, log));
  assert.equal(next.approved, undefined);
  assert.equal(next.needsApproval, true);
  assert.match(next.approval, /已核实 1 步。下一步点击「预览」/);
  assert.equal(resumeInfo(next).steps[0], '点击「预览」');
  assert.equal(resumeInfo(next).budget, 11);
  assert.equal(resumeInfo(next).visible, '控件名和操作结果');
  assert.deepEqual(
    remaining(readbackPlan(next), resumePrefix(next)).named.map(x => x.kind),
    ['click', 'wait', 'click'],
  );
  for (const problem of [
    { pending: true },
    { next: 4 },
    { next: 2 },
    { window: 'wrong' },
    { page: origin },
    { receipts: [] },
  ]) {
    assert.throws(() => resumeOperation(interrupted(windowJob, { ...log, ...problem })));
  }
  for (const history of [
    [typed, { kind: 'click', label: '无关按钮' }],
    [{ kind: 'fill', label: '内容', value: '海滨' }],
  ]) {
    assert.equal(
      operationStatus({ operation: operationRecord(windowJob, ['回读一致'], history, { binding }) }),
      'review',
    );
  }
  assert.equal(
    operationStatus({ operation: operationRecord(windowJob, Array(12).fill('回读'), [typed], { binding }) }),
    'review',
  );
});
test('status waits come from affirmative requests only and require a complete visible line', () => {
  assert.ok(needsVisibleText(windowJob.goal));
  for (const goal of [
    '不要等待出现「完成」',
    '在标题填写「等到显示完成」',
    '窗口「等待显示」',
    '等到显示「密码」',
  ]) {
    assert.equal(needsVisibleText(goal), false);
    assert.ok(!readbackPlan({ target: 'window', goal }).named.some(i => i.kind === 'wait'));
  }
});
test('a restarted browser must reopen the verified same-origin landing page with fresh consent', () => {
  const p = {
    target: 'browser',
    kind: 'computer',
    url: origin,
    goal: '点击「数学」，再点击「floor」',
    approved: true,
  };
  const records = [{ kind: 'follow', label: '数学' }],
    receipts = ['已打开数学'];
  const landing = origin + 'math.html';
  const record = (page, overrides = {}) =>
    operationRecord({ ...p, ...overrides }, receipts, records, { links: [{ url: page }] });
  const next = resumeOperation(interrupted(p, record(landing)));
  assert.equal(next.url, landing);
  assert.deepEqual(next.pages, [landing]);
  assert.equal(next.approved, undefined);
  assert.deepEqual(remaining(readbackPlan(p), resumePrefix(next)).named, [{ kind: 'click', label: 'floor' }]);
  for (const bad of [origin + 'secret?q=hello', 'https://example.org/', origin + 'download/']) {
    assert.equal(record(bad).page, undefined);
    assert.throws(() => resumeOperation(interrupted(p, { ...record(landing), page: bad })));
  }
  assert.equal(record(landing, { pages: [origin, landing] }).page, undefined);
  assert.equal(record(landing, { goal: p.goal + '，再返回上一页' }).page, undefined);
});
test('a resumed window must match the original instance before a model or operator can act', async () => {
  let closed = false;
  const payload = { ...resumeOperation(interrupted(windowJob, log)), approved: true };
  const result = await runComputer({
    engine: {
      luna: { request: assert.fail },
      device: {
        native: {
          session: async () => ({
            binding: digest('twin'),
            observe: assert.fail,
            dispose() {
              closed = true;
            },
          }),
        },
      },
    },
    job: { payload },
    signal: new AbortController().signal,
    progress() {},
  });
  assert.ok(closed && result.attention);
  assert.match(result.summary, /原窗口/);
});
test('a status can appear late. An unrelated substring cannot release a click, or reach the operator', async () => {
  let reads = 0,
    clicks = 0,
    turns = 0;
  const button = { kind: 'click', label: '下一页' };
  const surface = {
    live: true,
    binding,
    observe(_goal, refresh) {
      if (refresh) reads++;
      return { body: reads ? '预览完成' : '尚未预览完成', choices: clicks ? [] : [button] };
    },
    perform(item) {
      assert.equal(reads, 1);
      assert.equal(item, button);
      clicks++;
      return '已点击「下一页」。';
    },
    dispose() {},
  };
  const engine = {
    device: { native: { session: async () => surface } },
    luna: {
      request: async ({ input }) => {
        const data = JSON.parse(input);
        assert.equal(data.body, undefined);
        assert.equal(data.history[0].kind, 'wait');
        turns++;
        return {
          output: JSON.stringify(clicks ? { action: 'done' } : { action: 'use', option: 1, value: '' }),
        };
      },
    },
  };
  const result = await runComputer({
    engine,
    job: { payload: { ...windowJob, goal: '等到显示「预览完成」，再点击「下一页」。' } },
    signal: new AbortController().signal,
    progress() {},
  });
  assert.equal(result.attention, undefined, result.summary);
  assert.equal(result.receipts.length, 2);
  assert.deepEqual([clicks, turns, reads], [1, 2, 1]);
});

test('empty new journals allow initial planning but an unresolved first action cannot restart', () => {
  const entry = operation => ({ ...windowJob, operation });
  assert.deepEqual(resumePrefix(entry({ receipts: [] })), []);
  assert.throws(() => resumePrefix(entry({ receipts: [], pending: true })));
  assert.throws(() => resumePrefix(entry({ receipts: [], window: binding })));
  assert.throws(() => resumePrefix(entry({ receipts: [], next: 1 })));
});
