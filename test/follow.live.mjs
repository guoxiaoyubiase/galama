import assert from 'node:assert/strict';
import { mkdtemp, writeFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Assistant } from '../desktop/host/assistant.mjs';
import { Luna } from '../desktop/host/luna.mjs';
if (!process.argv.includes('--live')) process.exit(0);
const test = await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'follow-'));
const dir = join(test, 'local'),
  project = join(test, 'source'),
  file = join(project, '进度.md');
await mkdir(project);
await writeFile(file, '# 图书展\n布展截止时间为周二 15:00。\n原定日期为本周五。\n');
let now = Date.now(),
  calls = 0,
  alerts = 0;
const luna = new Luna(process.env.OPENAI_API_KEY, { onUsage: () => calls++ });
const create = () =>
  new Assistant({
    dir,
    luna,
    now: () => now,
    device: { pickFolder: async () => project },
    notify: () => alerts++,
  });
let app = create();
async function drain() {
  for (let i = 0; i < 1200; i++) {
    await app.tick();
    if (!app.db.jobs("state IN ('queued','running','routing')").length) return;
    await wait(100);
  }
  assert.fail('timeout');
}
try {
  await app.act({ action: 'connect' });
  await app.act({
    action: 'send',
    goal: '请持续盯着这个项目的 进度.md，每次文件更新，都主动对比新旧内容并告诉我改了什么、有什么影响。',
  });
  await drain();
  const job = app.db.jobs("kind='watch'")[0];
  assert.equal(job?.state, 'waiting', app.snapshot().messages.at(-1)?.body);
  assert.equal(job.payload.ongoing, true);
  assert.equal(job.payload.explain, true);
  await app.act({ action: 'approve', id: job.id, rev: job.rev });
  await drain();
  assert.equal(app.db.job(job.id).state, 'scheduled');
  console.log('PASS continuous watch with explicit approval');
  const interval = () => (now += 20000);
  for (let i = 0; i < 4; i++) {
    interval();
    await drain();
  }
  assert.equal(calls, 1);
  await app.close();
  app = create();
  await writeFile(file, '# 图书展\n布展截止时间为周三 10:30。\n原定日期为本周五。\n');
  interval();
  await drain();
  const msg = app.snapshot().messages.at(-1);
  console.log(msg.body, msg.extra.quote);
  assert.match(msg.body, /周三|10:30/);
  assert.ok(msg.extra.quote && msg.extra.private);
  assert.equal(calls, 2);
  assert.equal(app.db.job(job.id).state, 'scheduled');
  console.log('PASS restart, real content comparison and matching source');
  await writeFile(file, '# 图书展\n布展截止时间为周四 14:30。\n原定日期为本周五。\n');
  interval();
  await drain();
  assert.equal(calls, 2);
  await writeFile(file, '# 图书展\n布展截止时间为周四 15:30。\n原定日期为本周五。\n');
  now += 125000;
  await drain();
  assert.equal(calls, 3);
  assert.match(app.snapshot().messages.at(-1).body, /15:30|三点半/);
  await app.act({ action: 'disconnect' });
  assert.equal(app.db.job(job.id).state, 'stopped');
  console.log('PASS coalesced updates, no API calls on idle, disconnect stops continuous watch');
} finally {
  console.log({ test, alerts, calls });
  await app.close();
}
