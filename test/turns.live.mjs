import { follow } from '../desktop/host/follow.mjs';
// Real, metered dialogues. Uses a temporary profile and a clock controlled by the test.
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { Assistant } from '../desktop/host/assistant.mjs';
import { Luna } from '../desktop/host/luna.mjs';
if (!process.argv.includes('--live')) process.exit(0);
const dir = await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'turns-'));
let now = new Date(2026, 10, 12, 20, 3, 0).getTime(),
  tokens = 0,
  calls = 0;
const luna = new Luna(process.env.OPENAI_API_KEY, {
  onUsage: u => {
    calls++;
    tokens += u.tokens;
  },
});
assert.ok(luna.ready);
let app = new Assistant({ luna, dir, now: () => now });
const current = kind => app.db.jobs('kind=?', kind).at(-1);
const send = async goal => {
  const id = await app.act({ action: 'send', goal });
  for (let i = 0; i < 950; i++) {
    const j = app.db.job(id);
    app.kick();
    if (j.state === 'failed') throw Error(j.note);
    if (j.state === 'done' && !app.db.jobs("state IN ('running','queued','routing')").length) return;
    await wait(110);
  }
  assert.fail('Timeout');
};
const confirm = async j => {
  assert.equal(j?.state, 'waiting');
  await app.act({ action: 'approve', id: j.id, rev: j.rev });
};
try {
  await send('记住我喜欢茉莉花茶。每天早上九点提醒我浇花。');
  assert.equal(current('reminder')?.state, 'scheduled');
  assert.equal(app.snapshot().memories.length, 1);
  console.log('PASS remember + schedule');
  await send('刚才那个浇花提醒，改到每天早上十点半。');
  assert.equal(current('manage')?.payload.action, 'reschedule');
  await confirm(current('manage'));
  const at = current('reminder').payload.at;
  assert.equal(new Date(at).getHours(), 10);
  assert.equal(new Date(at).getMinutes(), 30);
  assert.equal(app.db.jobs("kind='reminder'").length, 1);
  console.log('PASS reschedule existing reminder');
  await send('先暂停浇花提醒，之后我再让你恢复。');
  await confirm(current('manage'));
  assert.equal(current('reminder').state, 'paused');
  console.log('PASS pause');
  await send('现在可以恢复刚才那个提醒了。');
  await confirm(current('manage'));
  assert.equal(current('reminder').state, 'scheduled');
  console.log('PASS resume');
  now = at + 1000;
  await follow(app);
  await follow(app);
  assert.equal(app.snapshot().messages.filter(m => m.extra.alarm).length, 1);
  await send('取消浇花提醒，明天开始不用提醒了。');
  await confirm(current('manage'));
  assert.equal(current('reminder').state, 'stopped');
  console.log('PASS real notification event once, cancel next');
  await send('请忘记我喜欢喝什么茶。');
  await confirm(current('forget'));
  assert.equal(app.snapshot().memories.length, 0);
  assert.doesNotMatch(JSON.stringify(app.db.context(app.snapshot().space.id)), /茉莉/);
  console.log('PASS conversational forget');
  await send('每天早上九点帮我查询 Python 官方最新正式版本并汇报。');
  assert.equal(current('schedule')?.state, 'waiting');
  assert.equal(current('schedule').payload.repeat, 'daily');
  assert.equal(current('research'), undefined);
  console.log('PASS scheduled research waits for approval');
  await send('请查一下 Python 官方文档，告诉我 pathlib 是做什么的，附出处，不要打开网页。');
  assert.equal(current('research')?.state, 'done');
  const m = app.snapshot().messages.find(m => m.job === current('research').id);
  assert.ok(m.extra.links.some(l => new URL(l.url).hostname === 'docs.python.org'));
  console.log('PASS web search with official citations');
} finally {
  console.log({ dir, calls, tokens });
  await app.close();
}
