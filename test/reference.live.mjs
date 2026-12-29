// Two independent replies with identically named deliveries. Billing is opt-in.
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Assistant } from '../desktop/host/assistant.mjs';
import { Luna } from '../desktop/host/luna.mjs';
import { verifiedFile } from '../desktop/host/files.mjs';

if (!process.argv.includes('--live')) process.exit(0);
const dir = await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'cite-'));
const usage = [];
const luna = new Luna(process.env.OPENAI_API_KEY, { onUsage: u => usage.push(u) });
assert.ok(luna.ready);
let app = new Assistant({ dir, luna });
async function send(goal) {
  const id = await app.act({ action: 'send', goal, reference: app.snapshot().reference });
  for (let i = 0; i < 900; i++) {
    if (!app.db.jobs("state IN ('routing','running','queued','checking')").length) {
      const job = app.db.job(id);
      assert.equal(job.state, 'done', job.note);
      return app.snapshot().messages.at(-1);
    }
    await wait(100);
  }
  assert.fail('Reply timeout');
}
try {
  for (const name of ['青竹书店', '石桥书局']) {
    await send('请单独新建一份纯文本笔记，文件名必须是“书目.txt”，正文只写“' + name + '”。保留所有旧文件。');
  }
  const files = app.db.all('SELECT * FROM files ORDER BY ts,rowid');
  assert.equal(files.length, 2);
  assert.ok(files.every(f => f.title === '书目.txt'));
  assert.notEqual(files[0].path, files[1].path);
  assert.match((await verifiedFile(files[0])).toString(), /青竹书店/);
  assert.match((await verifiedFile(files[1])).toString(), /石桥书局/);
  console.log('PASS two actual same-name documents with different verified contents');
  await app.close();
  app = new Assistant({ dir, luna });
  await app.act({ action: 'reference', job: files[0].job });
  const response = await send('请只读我刚才明确引用的那一份，告诉我里面写的是哪一家店，只回复店名。');
  assert.equal(response.extra.reference.job, files[0].job);
  assert.match(response.body, /青竹书店/);
  assert.doesNotMatch(response.body, /石桥/);
  assert.equal(app.snapshot().reference, undefined);
  assert.equal(app.db.jobs("kind!='turn'").length, 2);
  console.log('PASS explicit earlier reference after restart:', response.body);
  const beforehand = usage.length;
  const choices = await send('请查找之前交付的“书目.txt”，告诉我写的是哪家书店。');
  assert.equal(choices.extra.choices.length, 2);
  assert.equal(
    usage.length,
    beforehand,
    'selecting among duplicate names must not send their bodies to a model',
  );
  const old = await send('请读取之前交付的最早一版“书目.txt”，告诉我其中的店名。只回答店名。');
  const recent = await send('请只看你之前交付的最新一版“书目.txt”，告诉我其中的店名。只回答店名。');
  assert.equal(old.extra.reference.file, files[0].id);
  assert.equal(recent.extra.reference.file, files[1].id);
  assert.match(old.body, /青竹书店/);
  assert.doesNotMatch(old.body, /石桥/);
  assert.match(recent.body, /石桥书局/);
  assert.doesNotMatch(recent.body, /青竹/);
  console.log(
    'PASS disambiguation without billing and correct oldest and newest originals by name after reboot',
    usage,
  );
} finally {
  await app.close();
}
