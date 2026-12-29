// A real, separately hosted WinForms window. No selection by pointer,
// personal applications or profile data. Only synthetic labels go to Luna.
import assert from 'node:assert/strict';
import { mkdtemp, realpath } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { Assistant } from '../../desktop/host/assistant.mjs';
import { Luna } from '../../desktop/host/luna.mjs';
import { Native } from '../../desktop/host/native.mjs';
import { probe } from './probe.mjs';
if (!process.argv.includes('--live')) throw Error('Pass --live for metered OpenAI requests');
const dir = await realpath(await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'operate-')));
const calls = [];
const luna = new Luna(process.env.OPENAI_API_KEY, { onUsage: x => calls.push(x.model) });
delete process.env.OPENAI_API_KEY;
const win = await probe();
const native = new Native();
const config = { dir, luna, device: { native } };
let app = new Assistant(config);
let interrupted = false;
const request = luna.request.bind(luna);
luna.request = (fields, ...args) => {
  const input = fields.input;
  if (typeof input === 'string') {
    assert.ok(!input.includes('private old entry') && !input.includes('未批准的项目'));
    if (fields.text?.format?.name === 'choose_visible_action') {
      const { options, history } = JSON.parse(input);
      if (interrupted)
        assert.ok(
          options.every(x => x.kind !== 'fill'),
          'A verified field must not be repeated',
        );
      console.log(
        'options',
        options.map(x => x.label),
        'history',
        history.length,
      );
    }
  }
  return request(fields, ...args);
};
const current = id => app.db.job(id);
const control = () => app.control?.snapshot();
const jobs = () => app.db.jobs("kind='computer'");
async function until(check, label) {
  const end = Date.now() + 80000;
  while (!check()) {
    if (Date.now() > end) throw Error(label + ' ' + JSON.stringify(jobs().map(j => [j.state, j.note])));
    await app.tick();
    await sleep(40);
  }
}
async function send(goal, reference) {
  const id = await app.act({ action: 'send', goal, reference });
  await until(() => ['done', 'failed'].includes(current(id).state), 'send');
  assert.equal(current(id).state, 'done', current(id).note);
  return jobs().at(-1);
}
async function consent(job) {
  assert.equal(job.state, 'waiting');
  assert.equal(job.payload.windowTitle, win.name);
  assert.equal(job.payload.readText, true);
  assert.ok(!job.payload.approved);
  await app.act({ action: 'approve', id: job.id, rev: job.rev });
  await until(
    () => control()?.candidate || !['queued', 'running'].includes(current(job.id).state),
    'selection',
  );
  const lease = control();
  assert.equal(lease?.candidate?.title, win.name, current(job.id).note);
  assert.equal(lease.candidate.app, 'WindowProbe');
  assert.equal(lease.candidate.readText, true);
  await app.act({
    action: 'control',
    space: job.space,
    id: job.id,
    token: lease.token,
    revision: lease.revision,
    operation: 'allow',
    confirm: true,
  });
}
try {
  await win.paint('DELAY');
  const original = await send(
    '@computer-use 在窗口「' +
      win.name +
      '」的标题框中填写「六月小结」，点击「预览」，等待状态栏出现「预览完成」，再点击「下一页」，读取状态栏文字并告诉我现在是第几页。',
  );
  assert.ok(original);
  await consent(original);
  await until(() => control()?.count === 1 || current(original.id).state !== 'running', 'first receipt');
  assert.equal(control()?.count, 1, current(original.id).note);
  await app.close();
  interrupted = true;
  app = new Assistant(config);
  const old = current(original.id);
  assert.equal(old.state, 'interrupted');
  assert.equal(old.payload.operation.next, 1);
  assert.equal(app.detail(old.id).operation, 'resume');
  assert.equal(app.detail(old.id).receipts.length, 1);
  assert.ok(!JSON.stringify(old.payload.operation).includes('六月小结'));
  assert.equal(app.inflight.size, 0);
  console.log('PASS retained one verified receipt, stopped before preview, no automatic replay');
  const next = await send('请从下一步继续刚才中断的电脑操作，跳过已完成的步骤。', { job: old.id });
  assert.equal(next.payload.predecessor, old.id);
  assert.equal(current(old.id).state, 'archived');
  await assert.rejects(app.act({ action: 'retry', id: old.id, rev: old.rev }));
  assert.equal((await win.read())[0], '六月小结');
  await consent(next);
  await until(() => current(next.id).state !== 'running' || control()?.help, 'readback');
  const done = current(next.id);
  assert.equal(done.state, 'done', done.note);
  const detail = app.detail(done.id);
  assert.match(done.note, /第二页|第\s*2\s*页/);
  assert.equal(detail.receipts.length, 4);
  assert.match(
    detail.receipts.join('\n'),
    /已填写「标题」[\s\S]*已点击「预览」[\s\S]*看到「预览完成」[\s\S]*已点击「下一页」/,
  );
  assert.ok(detail.history.some(x => x.label.includes('正在等待「预览完成」')));
  const raw = await win.read();
  assert.equal(raw[0], '六月小结');
  assert.equal(raw[2], 2);
  assert.ok(calls.length >= 5 && calls.every(x => x === 'gpt-6-luna'));
  console.log(
    'PASS same window, explicit chat continuation, delayed status, two clicks total and verified second page',
    calls.length,
  );
} finally {
  if (!app.closed) await app.close();
  await native.dispose();
  await win.close();
}
