// Explicitly metered. Only the disposable, fictional records below are sent.
import { strict as assert } from 'node:assert';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { Assistant } from '../desktop/host/assistant.mjs';
import { Luna } from '../desktop/host/luna.mjs';

if (!process.argv.includes('--live')) process.exit(0);
const dir = await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'memory-live-'));
let calls = 0,
  tokens = 0;
const luna = new Luna(process.env.OPENAI_API_KEY, {
  onUsage(u) {
    assert.match(u.model, /^gpt-6-luna(?:-|$)/);
    calls++;
    tokens += u.tokens;
  },
});
assert.ok(luna.ready, 'This test requires a configured OpenAI key.');
let now = new Date(2026, 11, 28, 10, 0).getTime();
const config = { dir, luna, now: () => now };
let app = new Assistant(config);
const ask = async goal => {
  const id = await app.act({ action: 'send', goal });
  const deadline = Date.now() + 110000;
  while (Date.now() < deadline) {
    const j = app.db.job(id);
    if (j.state === 'done')
      return app.db.get('SELECT body FROM messages WHERE job=?', id)?.body || j.payload.ack || '';
    if (['failed', 'stopped'].includes(j.state)) throw Error(j.note);
    app.kick();
    await wait(120);
  }
  throw Error('No reply before deadline');
};
try {
  const space = app.snapshot().space.id;
  await ask('请记住，以后请叫我青桥。只保存这一条个人称呼。');
  const original = app.snapshot().memories.find(m => m.fact.includes('青桥'));
  assert.ok(original);
  await ask('更正一下，今后我的称呼改为晚枫。请用新称呼替换之前记住的个人称呼。');
  assert.ok(app.snapshot().memories.some(m => m.fact.includes('晚枫')));
  assert.ok(!app.snapshot().memories.some(m => m.id === original.id));
  console.log('PASS personal correction replaced the original rule');
  await app.close();
  app = new Assistant(config);
  assert.match(await ask('现在应该怎么称呼我？只回复现用称呼。'), /晚枫/);
  console.log('PASS corrected name after restart');

  const space2 = app.db.space('资料回读');
  await app.act({ action: 'switch', id: space2 });
  app.db.tx(() => {
    app.db.say(space2, 'user', '上周规格单 Cedar-839 的纸张颜色是云杉绿。');
    app.db.say(space, 'user', 'Cedar-839 是亮紫色。');
    app.db.say(space2, 'assistant', 'Cedar-839 的颜色是松石蓝。', null, { private: true });
    for (let i = 0; i < 21; i++) app.db.say(space2, 'user', '核对其他条目 ' + i);
  });
  await app.close();
  app = new Assistant(config);
  const answer = await ask('我之前说过 Cedar-839 的纸张颜色是什么？只答颜色。');
  assert.match(answer, /云杉绿/);
  assert.doesNotMatch(answer, /亮紫|松石/);
  console.log('PASS older exact wording beyond front context, excluding private and unrelated chats');
  await ask('帮我记下一条临时约束，今天上午十一点前这段对话的批次都标成银杏，十一点自动失效。无需提醒。');
  const tagged = app.snapshot().memories.find(m => m.fact.includes('银杏'));
  assert.equal(tagged?.expires, new Date(2026, 11, 28, 11, 0).getTime());
  now += 70 * 60000;
  app.db.tidyMemory();
  assert.ok(!app.snapshot().memories.some(m => m.fact.includes('银杏')));
  assert.doesNotMatch(JSON.stringify(app.db.context(space2)), /银杏/);
  assert.equal(app.db.jobs("kind!='turn'").length, 0);
  console.log('PASS model captured an expiring constraint; swept without a model call');
} finally {
  await app.close();
  console.log({ calls, tokens });
}
