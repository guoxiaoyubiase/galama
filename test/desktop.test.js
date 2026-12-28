import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { Manager } from '../plugins/galama/lib/manager.js';
import { command, writerPrompt, writerReply } from '../plugins/galama/lib/computer.js';
import { createDocument, encode, newFile, table, verifyDocument } from '../plugins/galama/lib/documents.js';
import { fixture } from './fixture.js';

const tick = () => new Promise(resolve => setImmediate(resolve));
async function deskFixture(t) {
  const f = await fixture(t);
  const { m, action } = f;
  let now = Date.now(), target = { kind: 'fill', name: '标题', title: '样例', app: 'sample', replacing: true };
  const events = [];
  const native = {
    available: true,
    async pick(signal, onCountdown) {
      onCountdown(5000);
      return { target, async perform(...args) { assert.equal(signal.aborted, false); events.push(args); }, dispose() {} };
    },
    async open(...args) { events.push(args); },
    async dispose() {},
  };
  m.computer.native = native;
  m.computer.now = () => now;
  const version = () => m.snapshot().computer.version;
  const act = (name, extra) => action(name, { version: version(), ...extra });
  const approve = extra => act('approveComputer', { confirm: true, ...extra });
  const preview = goal => act('preview', { goal });
  return { ...f, events, native, act, version, approve, preview, set: value => { target = value; }, advance: ms => { now += ms; } };
}

test('bounded, local Chinese grammar and exact target matching', () => {
  for (const [value, kind, body] of [
    ['请帮我用记事本写下：签名\r\n核验', 'note', '签名\n核验'],
    ['在Word里输入：发布说明', 'word', '发布说明'],
    ['请用 Excel 表格：序号|事项\n01|核验', 'sheet', '序号|事项\n01|核验'],
    ['搜索 Windows 7 测试', 'search', 'Windows 7 测试'],
    ['打开 https://example.org/hello', 'web', 'https://example.org/hello'],
    ['把标题改成「安装说明」', 'fill', '安装说明'],
    ['点击「预览」按钮', 'click', '预览'],
  ]) assert.deepEqual(command(value, { kind, name: '预览' }), { kind, body });
  for (const request of ['执行程序', '打开文件 C:/a.exe', '点击发送', '写入：A', '网页：请求', '输入：\x00']) {
    assert.throws(() => command(request));
  }
  assert.throws(() => command('点击下一页', { kind: 'click', name: '预览' }));
  assert.throws(() => command('填写：123', { kind: 'click', name: '预览' }));
});

test('only canonical named HTTPS URLs, no ambiguous protocols, whitespace, accounts or local addresses', () => {
  for (const address of ['http://example.org/', 'file:///desktop.txt', 'javascript:void(0)', 'data:text/plain,foo',
    'https://example@site.org/', 'https://example.org:42', 'https://example.org/x y', 'https://localhost',
    'https://host.internal', 'https://172.16.1.1/', 'https://[::1]/', 'https://a.b/""', 'https://example.org/%0a',
    'https://example.org/' + 'a'.repeat(2048), 'https://a.org/foo\\bar', 'https://example.org/\u202eabc']) {
    assert.throws(() => command('打开 ' + address), address);
  }
  assert.equal(command('用浏览器打开 https://EXAMPLE.org').body, 'https://example.org/');
});

test('sheet delimiters, literal data and safe XML are preserved', () => {
  assert.deepEqual(table('任务|状态\n核验|完成'), [['任务', '状态'], ['核验', '完成']]);
  assert.deepEqual(table('序号\t数据\n01\t甲,乙|丙'), [['序号', '数据'], ['01', '甲,乙|丙']]);
  assert.throws(() => table('a,b\n1'));
  assert.throws(() => table('x\n'.repeat(101)));
  assert.throws(() => table('1,'.repeat(16) + '1'));
  for (const input of ['\x00', 'a\u202Eb', '\ud800', 'a'.repeat(12001)]) assert.throws(() => encode('word', input));
  const bytes = encode('sheet', '列名|值\n001|=1+1\n002|<a>&\n003|_x000D_');
  const xml = bytes.toString();
  assert.match(xml, /inlineStr/);
  assert.match(xml, /&lt;a&gt;&amp;/);
  assert.match(xml, /_x005F_x000D_/);
  assert.doesNotMatch(xml, /<f>|vbaProject|TargetMode="External"/);
  assert.equal(encode('note', '测试\n🙂').toString(), '\ufeff测试\r\n🙂');
  assert.match(encode('word', '标题\n\t正文 & <内容>').toString(), /<w:tab\/>.*正文 &amp; &lt;内容&gt;/);
});

test('direct document creation is exclusive, checked and confined to the output directory', async t => {
  const { dataPath } = await fixture(t);
  const file = newFile(dataPath, 'word');
  const record = await createDocument(dataPath, file, '文档\n正文');
  assert.equal(await verifyDocument(dataPath, record), file.path);
  await assert.rejects(createDocument(dataPath, file, '改写'), { code: 'EEXIST' });
  await assert.rejects(verifyDocument(dataPath, { ...record, name: '../example.docx' }));
  await writeFile(file.path, '手动修改');
  await assert.rejects(verifyDocument(dataPath, record), /改变/);
  const alt = join(dataPath, 'other');
  await mkdir(alt);
  await symlink(join(dataPath, 'documents'), join(alt, 'documents'), 'junction');
  await assert.rejects(createDocument(alt, newFile(alt, 'word'), '内容'), /改变/);
});

test('offline file previews require one matching approval, a stale view and a double click cannot overwrite', async t => {
  const { m, dataPath, preview, approve, act, version, events, calls } = await deskFixture(t);
  m.access = 'denied';
  await preview('记事本写下：草稿');
  const old = version();
  await assert.rejects(readdir(join(dataPath, 'documents')), { code: 'ENOENT' });
  await act('preview', { edit: true, body: '已经确认的标题\n中文与表情符号 🦊' });
  const file = m.computer.proposal.file;
  await assert.rejects(approve({ version: old }), /操作已变化/);
  await assert.rejects(approve({ confirm: false }), /核对/);
  const result = await Promise.allSettled([approve({ body: '不能替换预览' }), approve()]);
  assert.deepEqual(result.map(r => r.status), ['fulfilled', 'rejected']);
  assert.equal(await readFile(file.path, 'utf8'), '\ufeff已经确认的标题\r\n中文与表情符号 🦊');
  assert.equal(m.state.documents.length, 1);
  assert.equal(m.snapshot().topic.messages.at(-1).role, 'document');
  assert.doesNotMatch(await readFile(m.ledger.file, 'utf8'), /已经确认的标题|草稿/);
  await act('openDocument', { name: file.name });
  assert.deepEqual(events, [['document', file.path]]);
  await writeFile(file.path, '手动修改');
  await assert.rejects(act('openDocument', { name: file.name }), /移动或改变/);
  assert.equal(events.length, 1);
  assert.equal(calls.length, 0);
});

test('time limits, user cancellation and restart all invalidate proposals', async t => {
  const { m, ctx, preview, version, approve, advance, act, events } = await deskFixture(t);
  await preview('打开 https://example.org/');
  const initial = version();
  const fresh = new Manager(ctx);
  await fresh.init();
  assert.equal(fresh.snapshot().computer.proposal, null);
  await assert.rejects(fresh.change({ action: 'approveComputer', topic: fresh.state.topics[0].id, version: initial, confirm: true }));
  advance(600001);
  await assert.rejects(approve());
  await preview('搜索：中文资料 & 费用');
  const expected = m.snapshot().computer.proposal.url;
  assert.equal(new URL(expected).searchParams.get('q'), '中文资料 & 费用');
  await act('clearComputer');
  await assert.rejects(approve());
  assert.deepEqual(events, []);
  await preview('搜索：中文资料 & 费用');
  await approve();
  assert.deepEqual(events, [['web', expected]]);
});

test('controlled input and button leases are single-use and never persisted to disk', async t => {
  const { m, act, preview, approve, advance, events, set, calls } = await deskFixture(t);
  await act('pick');
  await tick();
  await preview('把标题改成「本地专用内容」');
  assert.equal(m.snapshot().computer.proposal.target.replacing, true);
  await approve();
  await assert.rejects(approve());
  assert.deepEqual(events, [['fill', '本地专用内容']]);
  await act('pick');
  await tick();
  await preview('填入：不能迟到');
  advance(120001);
  await assert.rejects(approve());
  set({ kind: 'click', name: '预览', app: 'sample', title: '测试' });
  await act('pick');
  await tick();
  await assert.rejects(preview('点击下一页'));
  await preview('点击预览');
  await approve();
  assert.deepEqual(events[1], ['click', '预览']);
  assert.equal(events.length, 2);
  assert.doesNotMatch(await readFile(m.ledger.file, 'utf8'), /本地专用内容|不能迟到|sample/);
  assert.equal(calls.length, 0);
});

test('late pointer sample after cancellation cannot replace the current preview', async t => {
  const { m, act, native, preview } = await deskFixture(t);
  let finish, disposed = false;
  native.pick = () => new Promise(resolve => { finish = resolve; });
  await act('pick');
  await act('clearComputer');
  await preview('记事本：新要求');
  finish({ target: { kind: 'fill' }, dispose() { disposed = true; } });
  await tick();
  assert.ok(disposed);
  assert.equal(m.computer.proposal.body, '新要求');
  assert.equal(m.computer.pick, null);
});

test('failure after confirmation consumes the ticket and cannot auto-replay', async t => {
  const { m, preview, native, approve } = await deskFixture(t);
  let count = 0;
  native.open = async () => { ++count; throw new Error('private diagnostic'); };
  await preview('打开 https://example.org/');
  await approve();
  await m.tick();
  assert.doesNotMatch(m.computer.message, /private/);
  assert.match(m.computer.message, /不会自动重试/);
  await assert.rejects(approve());
  assert.equal(count, 1);
});

test('writer is separate from the planner, ignores later messages, requires confirmation, and accepts only data', async t => {
  const { m, act, calls, action, finish, approve, events, dataPath } = await deskFixture(t);
  await action('topic', { title: '私密话题', memory: '不应传送的备忘', id: m.state.topics[0].id });
  await action('plan', { goal: '话题范围' });
  finish(0, { tasks: [], reply: '好' });
  await m.tick();
  const request = { kind: 'sheet', model: '', goal: '整理进度' };
  await act('writeDocument', request);
  assert.equal(calls[1].create, true);
  assert.notEqual(m.state.writer.session.sessionId, m.state.brain.session.sessionId);
  assert.doesNotMatch(calls[1].prompt, /私密话题|不应传送|话题范围/);
  await assert.rejects(act('pick'), /起草/);
  finish(1, { text: '任务\t状态\n01\t通过' }, { later: '{"text":"错误结果"}' });
  await m.tick();
  assert.deepEqual(m.computer.proposal.rows[1], ['01', '通过']);
  assert.equal(m.snapshot().feed.active[0].reason, 'computer');
  assert.equal(m.computer.proposal.file.kind, 'sheet');
  await assert.rejects(readdir(join(dataPath, 'documents')), { code: 'ENOENT' });
  await approve();
  assert.equal(m.state.documents.length, 1);
  await act('writeDocument', request);
  finish(2, { text: '内容', action: 'open', url: 'https://example.org' });
  await m.tick();
  assert.equal(m.state.writer.status, 'failed');
  assert.equal(m.computer.proposal, null);
  assert.equal(events.length, 0);
  await act('writeDocument', request);
  finish(3, { question: '请提供两列材料。' });
  await m.tick();
  assert.equal(m.snapshot().writer.note, '请提供两列材料。');
  assert.match(m.snapshot().feed.active[0].label, /补充材料/);
  assert.equal(m.computer.proposal, null);
});

test('model results cannot define computer actions or switch to a web target', () => {
  assert.throws(() => writerPrompt('click', '预览'));
  for (const answer of ['invalid', '{}', '{"url":"https://example.org/"}', '{"text":"A","path":"a.txt"}',
    '{"question":"Q","text":"A"}', '{"kind":"click","body":"下一页"}']) assert.throws(() => writerReply(answer));
  assert.deepEqual(writerReply('{"text":"打开 https://example.org/"}'), { body: '打开 https://example.org/' });
});

test('multi-step plans stop between confirmations, preserve edits, and cancel the tail', async t => {
  const { preview, act, m, version, approve, events, dataPath } = await deskFixture(t);
  await preview('分步：\n记事本：第一份\n---\nWord：第二份\n---\n打开 https://example.org/');
  assert.deepEqual(m.snapshot().computer.sequence, ['note', 'word', 'web']);
  const first = version();
  await approve();
  assert.equal(m.snapshot().computer.hold, true);
  await assert.rejects(approve({ version: first }));
  await assert.rejects(approve());
  assert.equal((await readdir(join(dataPath, 'documents'))).length, 1);
  await act('nextStep');
  await act('preview', { edit: true, body: '修改后' });
  assert.equal(m.computer.proposal.body, '修改后');
  await approve();
  assert.equal(m.state.documents.length, 2);
  assert.equal(m.snapshot().computer.position, 2);
  await act('clearComputer');
  assert.deepEqual(m.snapshot().computer.sequence, []);
  await assert.rejects(act('nextStep'));
  assert.equal(events.length, 0);
});

test('one invalid step rejects the entire plan and failed opening discards downstream work', async t => {
  const { m, preview, native, approve, act } = await deskFixture(t);
  await assert.rejects(preview('分步：笔记：先不写\n---\nExcel：a,b\nc'));
  assert.equal(m.computer.proposal, null);
  await preview('分步：打开 https://example.org/\n---\n笔记：完成');
  native.open = async () => { throw new Error('internal'); };
  await approve();
  assert.match(m.snapshot().computer.message, /后续步骤已取消/);
  assert.deepEqual(m.snapshot().computer.sequence, []);
  assert.equal(m.state.documents.length, 0);
  await assert.rejects(act('nextStep'));
});

test('workflow model may only repeat a literal user link and never supplies an approval or arbitrary action', async t => {
  const source = '打开 https://example.org/help ，再整理笔记。';
  const valid = [{ kind: 'web', text: 'https://example.org/help' }, { kind: 'note', text: '提醒' }];
  const parse = (steps, goal = source) => writerReply(JSON.stringify({ steps }), 'workflow', goal);
  assert.equal(parse(valid).steps.length, 2);
  for (const bad of [
    { kind: 'web', text: 'https://example.org/' }, { kind: 'web', text: 'https://other.org/help' },
    { kind: 'note', text: '文字', confirm: true }, { kind: 'click', text: '预览' },
    { kind: 'fill', text: '未选择控件' }, { kind: 'search', text: '任意内容' },
  ]) assert.throws(() => parse([valid[1], bad]));
  assert.throws(() => parse(valid, '没有指定链接'));
  assert.throws(() => parse([...valid, ...valid, valid[1]]));
  const { m, act, finish, approve, events } = await deskFixture(t);
  await act('writeDocument', { kind: 'workflow', model: '', goal: source });
  finish(0, { steps: valid });
  await m.tick();
  assert.deepEqual(events, []);
  assert.deepEqual(m.snapshot().computer.sequence, ['web', 'note']);
  await approve();
  assert.deepEqual(events, [['web', 'https://example.org/help']]);
  assert.equal(m.computer.hold, true);
  await act('nextStep');
  await approve();
  assert.equal(m.state.documents.length, 1);
});
