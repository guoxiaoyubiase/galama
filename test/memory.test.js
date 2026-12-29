import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, unlinkSync, rmdirSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { namedDelivery } from '../desktop/host/recall.mjs';
import { Store } from '../desktop/host/store.mjs';
import { createSearchTokenizer } from '../desktop/vendor/minimax/recall-core.js';
import { renderWorkingStateHeader } from '../desktop/vendor/minimax/memory-ledger.js';

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(), 'galama-memory-'));
  let now = new Date(2026, 11, 28, 11, 0, 0).getTime();
  const start = () => new Store(dir, { now: () => now });
  let db = start();
  const space = db.pref('current');
  t.after(() => {
    db.close();
    for (const file of ['galama.db', 'galama.db-wal', 'galama.db-shm']) {
      const target = join(dir, file);
      if (existsSync(target)) unlinkSync(target);
    }
    rmdirSync(dir);
  });
  return {
    db,
    space,
    advance: ms => (now += ms),
    reopen() {
      db.close();
      db = start();
      return db;
    },
    pad(count = 24) {
      db.tx(() => {
        for (let i = 0; i < count; i++) db.say(space, 'user', '另一个问题 ' + i);
      });
    },
    ask(text, line, meta = {}) {
      const n = db.say(space, 'user', text, null, meta);
      return db.context(space, n, [], line);
    },
    save(text, proposal, line, meta = {}) {
      const n = db.say(space, 'user', text, null, meta);
      return db.remember(
        space,
        n,
        [{ scope: 'space', kind: 'fact', quote: text, fact: text, ...proposal }],
        db.pref('epoch'),
        line,
      );
    },
  };
}

test('the original tokenizer works without ICU and preserves UTF-16 offsets', () => {
  const t = createSearchTokenizer(() => undefined);
  assert.equal(t.segmentsWords, false);
  assert.deepEqual(
    t.chars('🙂小狐狸  Win7').map(w => [w.text, w.start]),
    [
      ['小', 2],
      ['狐', 3],
      ['狸', 4],
      ['win7', 7],
    ],
  );
});

test('an explicitly answered pending question closes only the cited question', t => {
  const h = fixture(t),
    { db, space } = h;
  const question = '待定问题，默认格式是 PDF 还是 Word？';
  h.save(question, { kind: 'open_question' });
  const id = db.memories(space)[0].id;
  h.save('另一个问题，是否打印？', { kind: 'open_question' });
  assert.equal(h.save('已决定默认采用 PDF。', { kind: 'context_gap', replaces: question }), 1);
  assert.equal(db.get('SELECT reason FROM memory_retired WHERE id=?', id).reason, 'answered');
  assert.deepEqual(db.taskMemory(space), ['已决定默认采用 PDF。']);
  assert.equal(db.memories(space).filter(m => m.kind === 'open_question').length, 1);
  assert.doesNotMatch(JSON.stringify(h.ask('默认格式确定了吗？')), /Word/);
});

test('off-record instructions and their assistant replies stay out of recall and the active transcript', t => {
  const h = fixture(t),
    { db, space } = h;
  const n = db.say(space, 'user', '不要记住 Gamma-922 的代号蓝山。');
  const j = db.create(space, 'turn', '对话', 'done', { n });
  db.say(space, 'assistant', '好，这次不记 Gamma-922 蓝山。', j.id);
  assert.doesNotMatch(JSON.stringify(h.ask('上次 Gamma-922 的代号是？')), /蓝山/);
  h.pad();
  assert.doesNotMatch(JSON.stringify(h.ask('上次 Gamma-922 的代号是？')), /蓝山/);
});

test('Bunny recall finds an old user quote, its answer and attachment after restart; no duplicate front-context or private entries', t => {
  const h = fixture(t),
    { db, space } = h;
  db.say(space, 'user', '老版核对单 Crane-384 的渠道是竹影。', null, { filename: 'bamboo_notes.txt' });
  db.say(space, 'assistant', '收到，标识青岚');
  db.say(space, 'assistant', 'Crane-384 私人记录', null, { private: true });
  db.say(space, 'assistant', 'Crane-384 密码为无效演示');
  db.say(db.space('elsewhere'), 'user', 'Crane-384 另一个对话的原因');
  assert.deepEqual(h.ask('Crane-384').recall, []);
  h.pad();
  h.reopen();
  const answer = h.ask('上次 Crane-384 的渠道叫什么？').recall;
  assert.match(JSON.stringify(answer), /竹影/);
  assert.match(JSON.stringify(answer), /青岚/);
  assert.doesNotMatch(JSON.stringify(answer), /私人记录|密码|另一个对话/);
  assert.equal(answer.find(m => m.match)?.who, 'user');
  assert.match(JSON.stringify(h.ask('bamboo_notes.txt').recall), /竹影/);
});

test('cold start, old compacted messages, common terms and explicit reference exclusion', t => {
  const h = fixture(t),
    { db, space } = h;
  db.say(space, 'user', '老项目为鹊桥，交付地是高原。');
  db.say(space, 'user', '负责人是金印');
  h.pad(81);
  db.run("UPDATE spaces SET cursor=?,summary='old' WHERE id=?", db.last(space), space);
  assert.match(JSON.stringify(h.ask('之前鹊桥的负责人是谁').recall), /金印/);
  assert.deepEqual(h.ask('另一个问题').recall, []);
  assert.deepEqual(
    h.ask('之前鹊桥的负责人是谁', null, { reference: { file: 'explicit-revision' } }).recall,
    [],
  );
  db.boundary(space);
  assert.deepEqual(h.ask('之前鹊桥的负责人是谁').recall, []);
});

test('active workline prioritizes its own quotes and rules; repeated title in another line stays out', t => {
  const h = fixture(t),
    { db, space } = h;
  for (const [id, title, text] of [
    ['one', '春季阅读', '春卷'],
    ['two', '秋季阅读', '秋卷'],
  ]) {
    db.run('INSERT INTO worklines(id,space,name) VALUES(?,?,?)', id, space, title);
    const m = db.say(space, 'user', 'report-2026.md 的书名是 ' + text);
    db.run('INSERT INTO line_messages VALUES(?,?)', m, id);
    assert.equal(h.save('这项工作优先整理' + text, { kind: 'constraint' }, id), 1);
  }
  h.pad();
  for (const q of [
    h.ask('之前 report-2026.md 的书名是什么', 'one'),
    h.ask('春季阅读之前 report-2026.md 的书名是什么'),
  ]) {
    assert.equal(q.memoryLine, 'one');
    assert.match(JSON.stringify(q.recall), /春卷/);
    assert.match(q.workingState, /春卷/);
    assert.doesNotMatch(JSON.stringify(q), /秋卷/);
  }
});

test('quoted corrections supersede an exact memory; unrelated chats and stale summaries do not overwrite it', t => {
  const h = fixture(t),
    { db, space } = h;
  assert.equal(h.save('请记住项目颜色是柠檬黄', { fact: '项目颜色是柠檬黄' }), 1);
  const old = db.memories(space)[0];
  db.run("UPDATE spaces SET summary='柠檬黄' WHERE id=?", space);
  assert.equal(
    h.save('更正，颜色改为薄荷青', { kind: 'correction', replaces: old.fact, fact: '颜色改为薄荷青' }),
    1,
  );
  assert.equal(db.memories(space).length, 1);
  assert.equal(db.memories(space)[0].supersedes, old.id);
  assert.equal(db.get('SELECT reason FROM memory_retired WHERE id=?', old.id).reason, 'superseded');
  const q = h.ask('之前项目颜色是什么');
  assert.match(q.workingState, /纠正.*薄荷青/);
  assert.doesNotMatch(JSON.stringify(q), /柠檬黄/);
  assert.equal(h.save('颜色不错', { fact: old.fact }), 0);
  assert.equal(db.memories(db.space('other')).length, 0);
});

test('expired work rules stop applying on read even before the idle timer and after restart', t => {
  const h = fixture(t),
    { db, space } = h;
  assert.equal(h.save('今天 11:30 前按红色标记', { kind: 'constraint', until: '2026-12-28T11:30' }), 1);
  assert.equal(h.save('暂时按黄色标记', { kind: 'constraint', until: '2026-02-30T11:15' }), 0);
  const q = h.ask('当前约定');
  assert.match(q.workingState, /红色.*2026-12-28 11:30/);
  h.advance(31 * 60_000);
  assert.deepEqual(db.memories(space), []);
  h.reopen();
  assert.doesNotMatch(JSON.stringify(h.ask('当前约定')), /红色/);
});

test('a forgotten statement cannot re-enter via old message IDs, compacted summaries, later replies or off-period messages', t => {
  const h = fixture(t),
    { db, space } = h;
  const proposal = { fact: '绿洲总部', quote: '绿洲总部', scope: 'space' };
  const old = db.say(space, 'user', '记住绿洲总部');
  assert.equal(db.remember(space, old, [proposal], db.pref('epoch')), 1);
  const epoch = db.pref('epoch');
  db.updateMemory(db.memories(space)[0].id);
  assert.equal(db.remember(space, old, [proposal], epoch), 0);
  assert.equal(db.remember(space, old, [proposal], db.pref('epoch')), 0);
  assert.equal(h.save('上次是绿洲总部吗', proposal), 0);
  db.boundary('');
  db.pref('settings', { memory: false });
  assert.equal(h.save('记住 moonbeam.md 限制'), 0);
  assert.deepEqual(h.ask('之前 moonbeam.md 的限制是什么').recall, []);
  db.pref('settings', { memory: true });
  assert.equal(h.save('只在旧版的记录', {}, null, { imported: true }), 0);
  h.pad();
  assert.deepEqual(h.ask('之前 moonbeam.md 的限制是什么').recall, []);
  assert.equal(h.save('请重新记住绿洲总部', proposal), 1);
});

test('idle sweep retires constraints locally, keeps decisions and pending questions and refuses replayed sources', t => {
  const h = fixture(t),
    { db, space } = h;
  assert.equal(h.save('提醒，临时标签在11点15分过期', { kind: 'constraint', until: '2026-12-28T11:15' }), 1);
  assert.equal(h.save('请记下待定问题，是否保留 PDF？', { kind: 'open_question' }), 1);
  assert.equal(h.save('决定最终输出中文', { kind: 'context_gap' }), 1);
  h.advance(20 * 60_000);
  assert.equal(db.tidyMemory(), 1);
  assert.equal(db.tidyMemory(), 0);
  assert.equal(db.memories(space).length, 2);
  assert.match(h.ask('回顾上次决定').workingState, /待答问题.*\n.*PDF.*\n.*已定事项.*\n.*中文/);
});

test('upstream ledger truncation gives new corrections priority over old questions', () => {
  const entries = Array.from({ length: 15 }, (_, i) => ({
    kind: i === 14 ? 'correction' : 'open_question',
    id: String(i),
    scope: 'global',
    createdAtMs: i,
    text: '留存'.repeat(20),
    status: 'active',
  }));
  const header = renderWorkingStateHeader(entries, { nowMs: 100, budgetTokens: 150 });
  assert.ok(header.truncated > 0);
  assert.ok(header.entryIds.includes('14'));
  assert.ok(!header.entryIds.includes('0'));
});

test('explicit calendar queries resolve duplicate names across yesterday, last week and last month', t => {
  const h = fixture(t),
    { db, space } = h;
  const at = (month, day, body) =>
    db.say(space, 'user', 'Atlas-203 的版本是' + body, null, {}, new Date(2026, month, day, 20).getTime());
  at(10, 21, '冬青');
  at(11, 23, '芳草');
  at(11, 27, '石榴');
  at(11, 28, '秋梨');
  h.pad();
  const q = value => JSON.stringify(h.ask(value + '说的 Atlas-203 版本是哪个？').recall);
  assert.match(q('上个月'), /冬青/);
  assert.doesNotMatch(q('上个月'), /秋梨|石榴|芳草/);
  assert.match(q('上周'), /芳草/);
  assert.match(q('昨天'), /石榴/);
  assert.doesNotMatch(q('昨天'), /秋梨|芳草|冬青/);
  assert.match(q('2026年12月23日'), /芳草/);
});

test('task context respects a pinned line, new corrections and disabled memory; pending questions are not instructions', t => {
  const h = fixture(t),
    { db, space } = h;
  for (const id of ['line1', 'line2'])
    db.run('INSERT INTO worklines(id,space,name) VALUES(?,?,?)', id, space, id);
  h.save('本次默认使用蓝色', { kind: 'constraint' }, 'line1');
  h.save('本次默认使用紫色', { kind: 'constraint' }, 'line2');
  h.save('记下待办问题，明天公布吗？', { kind: 'open_question' }, 'line2');
  h.save('本次颜色更正为红色', { kind: 'correction', replaces: '本次默认使用蓝色' }, 'line1');
  assert.deepEqual(db.taskMemory(space, 'line1'), ['本次颜色更正为红色']);
  assert.deepEqual(db.taskMemory(space, 'line2'), ['本次默认使用紫色']);
  assert.deepEqual(db.taskMemory(space), []);
  db.pref('settings', { memory: false });
  assert.deepEqual(db.taskMemory(space, 'line1'), []);
});

test('memory budget preserves newest-first forget positions, upgrading old evidence keeps the original visible quote', t => {
  const h = fixture(t),
    { db, space } = h;
  const n = db.say(space, 'user', '原文记着雪松');
  db.run('INSERT INTO memory VALUES(?,?,?,?,?)', 'legacy-source', space, '雪松', n, db.now());
  db.tidyMemory();
  assert.equal(db.memories(space)[0].quote, '原文记着雪松');
  db.tx(() => {
    for (let i = 0; i < 40; i++) db.memorize(space, String(i) + '冬'.repeat(260));
  });
  const visible = db.context(space).memory;
  assert.ok(visible.length > 0 && visible.length < 40);
  assert.deepEqual(
    visible,
    db
      .memories(space)
      .slice(0, visible.length)
      .map(m => m.fact),
  );
  assert.equal(db.memories(space).length, 41);
});

test('named file lookup never opens paths, private, uncommitted, cross-line or pre-reset work', t => {
  const { db, space, advance } = fixture(t);
  const line = n =>
    db.run(
      'INSERT INTO worklines(id,space,name,objective,context,projects,createdAtMs,updatedAtMs) VALUES(?,?,?,?,?,?,?,?)',
      n,
      space,
      n,
      '',
      '',
      '[]',
      db.now(),
      db.now(),
    );
  line('北区');
  line('南区');
  const put = (name, scope, owner = space, meta = {}, state = 'done') => {
    advance(1500);
    const j = db.create(owner, 'document', name, state, { line: scope });
    db.say(owner, 'assistant', '文件已就绪', j.id, meta);
    return db.file(j, name, 'not-read', 10, 'digest', {});
  };
  const a = put('计划.txt', '北区');
  const b = put('计划.txt', '南区');
  put('计划.txt', '北区', space, { noMemory: true });
  put('计划.txt', '北区', space, { private: true });
  put('计划.txt', '北区', space, {}, 'attention');
  put('计划.txt', null, db.space('别的对话'));
  const q = (s, p = {}) => namedDelivery(db, db.thread(space), { n: 500, ...p }, s);
  const goal = '找出上次交付的计划.txt，告诉我写了什么。';
  assert.deepEqual(
    q(goal).choices.map(f => f.file),
    [b, a],
  );
  assert.equal(q(goal, { pin: '北区' }).reference.file, a);
  assert.equal(q('读取之前北区的计划.txt。').reference.file, a);
  assert.equal(q('读取之前最新一份计划.txt。').reference.file, b);
  assert.equal(q('读取最早的计划.txt。').reference.file, a);
  assert.equal(q('读取上次的 D:\\计划.txt。'), undefined);
  put('A.md', '北区');
  assert.equal(q('查看之前的 BA.md。'), undefined);
  assert.equal(q(goal, { provider: 'feishu' }), undefined);
  assert.equal(q(goal, { attachment: true }), undefined);
  assert.equal(q(goal, { reference: { job: 'other' } }), undefined);
  db.run('UPDATE spaces SET since=100 WHERE id=?', space);
  assert.equal(q(goal), undefined);
});
