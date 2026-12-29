import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Luna, plannerInput } from '../desktop/host/luna.mjs';
import { newProfile, onboarding } from '../desktop/host/onboarding.mjs';
import { Store } from '../desktop/host/store.mjs';
import { diagnostics } from '../desktop/host/feedback.mjs';

test('feedback only counts fixed labels for this conversation and retains unfinished work older than 7 days', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'galama-report-'));
  let clock = 1;
  const db = new Store(dir, { now: () => clock });
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const sid = db.pref('current');
  db.say(sid, 'user', '本机私有对话');
  db.create(sid, 'turn', '旧消息', 'failed');
  db.create(sid, 'assignment', '机密标题', 'waiting', { goal: '私密目标' });
  clock += 9 * 86400000;
  db.create(sid, 'turn', '只应统计', 'done');
  db.create(sid, 'sensitive-name', '机密标题', 'attention');
  db.create(sid, 'session', '机密名称', 'interrupted');
  db.create(db.space('其他对话'), 'session', '别的任务', 'interrupted');
  const s = diagnostics(db, sid, '0.6.1');
  assert.match(s, /近 7 天 1 轮/);
  assert.match(s, /或等待处理 1 项/);
  assert.match(s, /ZCode 任务 · 已中断 × 1/);
  assert.match(s, /其他 · 请查看 × 1/);
  assert.doesNotMatch(s, /sensitive-name|本机私有|私密|机密|旧消息|未完成|别的任务|其他对话/);
  assert.doesNotMatch(diagnostics(db, sid, '异常版本'), /异常版本/);
});

test('first-use sections follow real messages, delegation, matters and a cited delivery', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'galama-first-'));
  const db = new Store(dir);
  t.after(async () => {
    db.close();
    await rm(dir, { recursive: true, force: true });
  });
  const sid = db.pref('current');
  assert.ok(newProfile(db));
  const n = db.say(sid, 'user', '第一条私密测试内容');
  const first = onboarding(db, { n }).instructions;
  assert.ok(!newProfile(db));
  assert.match(first, /<first_message>/);
  assert.match(first, /<card_brief>/);
  assert.match(first, /<first_dispatch>/);
  assert.match(first, /<first_item>/);
  assert.doesNotMatch(first, /私密测试内容|first_report/);
  assert.ok(!onboarding(db, { n, provider: 'other' }).instructions);
  assert.ok(!onboarding(db, { n, native: true }).instructions);
  const req = plannerInput({}, 'test', Date.now(), first);
  assert.ok(req.instructions.includes(first));
  assert.equal(JSON.parse(req.input).currentUserMessage, 'test');
  const delivery = db.create(sid, 'assignment', '真实事项', 'done');
  db.run(
    'INSERT INTO worklines(id,space,name,objective,context,projects,createdAtMs,updatedAtMs) VALUES(?,?,?,?,?,?,?,?)',
    'a',
    sid,
    '事项',
    '',
    '',
    '[]',
    0,
    0,
  );
  const next = db.say(sid, 'user', '第二条');
  assert.equal(onboarding(db, { n: next }).instructions, '');
  const turn = { n: next, reference: { job: delivery.id } };
  const guide = onboarding(db, turn);
  assert.ok(guide.report);
  assert.match(guide.instructions, /<first_report>/);
  assert.doesNotMatch(guide.instructions, /first_message|first_dispatch|first_item/);
  db.pref('introducedReport', true);
  assert.equal(onboarding(db, turn).instructions, '');
});

async function historyRun(rounds) {
  const luna = new Luna('test-only');
  const seen = [],
    calls = [];
  luna.request = async req => {
    const i = seen.length;
    seen.push(structuredClone(req));
    if (!rounds[i])
      return {
        output: JSON.stringify({ reply: '已核实', steps: [], remember: [], intentOnly: false, sources: [5] }),
      };
    const items = rounds[i].map((key, k) => ({
      type: 'function_call',
      name: 'conversation_read',
      call_id: 'r' + i + '_' + k,
      arguments: JSON.stringify({ message_id: String(key), around: 0, offset: 0 }),
    }));
    return { items, calls: items };
  };
  const plan = await luna.plan({}, '回顾旧话', undefined, Date.now(), {
    used: true,
    sources: ids => ids,
    call: (name, args) => {
      assert.equal(name, 'conversation_read');
      calls.push(args.message_id);
      return { text: '记录' + args.message_id };
    },
  });
  assert.deepEqual(plan.history, [5]);
  return { seen, calls };
}

test('parallel reads count as one Bunny round and the sixth round is answer-only', async () => {
  const { seen, calls } = await historyRun([[1, 2], [3], [4], [5], [6]]);
  assert.deepEqual(calls, ['1', '2', '3', '4', '5', '6']);
  assert.equal(seen.length, 6);
  assert.doesNotMatch(seen[2].instructions, /已用 .*轮检索/);
  assert.match(seen[3].instructions, /已用 3 轮检索/);
  assert.equal(seen[4].tool_choice, 'auto');
  assert.equal(seen[5].tool_choice, 'none');
  assert.deepEqual(
    seen[5].input.filter(v => v.type === 'function_call_output').map(v => v.call_id),
    ['r0_0', 'r0_1', 'r1_0', 'r2_0', 'r3_0', 'r4_0'],
  );
});

test('duplicate reads never reopen a source or leave an unanswered tool call', async () => {
  const { seen, calls } = await historyRun([[1, 2], [2]]);
  assert.deepEqual(calls, ['1', '2']);
  assert.equal(seen[2].tool_choice, 'none');
  assert.match(seen[2].input.at(-1).output, /重复/);
});
