import { follow } from '../desktop/host/follow.mjs';
// End-to-end, billable acceptance. Real OpenAI Responses + child ZCode CLI.
// Reads only public documentation from this checkout; no interactive user configuration.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, readFile, writeFile, readdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { Luna } from '../desktop/host/luna.mjs';
import { Worker } from '../desktop/host/zcode.mjs';
import { Assistant } from '../desktop/host/assistant.mjs';
import { verifiedFile } from '../desktop/host/files.mjs';

if (!process.argv.includes('--live')) {
  console.log('Supply --live to use a metered OpenAI key.');
  process.exit(0);
}
const key = process.env.OPENAI_API_KEY;
const runtime = process.env.GALAMA_TEST_RUNTIME,
  exe = join(runtime, process.env.GALAMA_TEST_EXE || 'ZCode-Win7.exe');
assert.ok(key && runtime);
const root = await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'real-'));
const source = join(root, 'source');
await mkdir(source);
await copyFile('README.md', join(source, 'README.md'));
await copyFile('LICENSE', join(source, 'LICENSE'));
const dir = join(root, 'local');
let tokens = 0,
  calls = 0;
const luna = new Luna(key, {
  onUsage: u => {
    calls++;
    tokens += u.tokens;
  },
});
const worker = new Worker({ key, exe, dir, resources: join(runtime, 'resources') });
const config = { dir, luna, worker, device: { pickFolder: async () => source } };
let app = new Assistant(config);
let passed = 0,
  failed = 0;
const deadline = 180000;
async function until(test, caption) {
  const t = Date.now();
  while (!test()) {
    if (Date.now() - t > deadline) throw Error('Exceeded ' + caption);
    await wait(130);
    app.kick();
  }
}
async function send(goal) {
  const id = await app.act({ action: 'send', goal });
  await until(() => ['failed', 'done', 'stopped'].includes(app.db.job(id).state), 'luna');
  const j = app.db.job(id);
  if (j.state !== 'done') throw Error(j.note);
  return app.db.get('SELECT body FROM messages WHERE job=?', id)?.body || j.payload.ack;
}
const check = async (name, fn) => {
  try {
    await fn();
    passed++;
    console.log('PASS', name);
  } catch (e) {
    failed++;
    console.log('FAIL', name, e.name, e.message.replaceAll(key, '***').slice(0, 230));
  }
};
const rowsOf = kind => app.db.jobs('kind=?', kind);
const finish = async kind =>
  until(() => rowsOf(kind).every(j => !['queued', 'running', 'routing', 'checking'].includes(j.state)), kind);
console.log('Independent profile', root);
try {
  await check('Chinese greeting with no work side effects', async () => {
    const reply = await send('你好呀，简单打个招呼，不用做任务。');
    assert.ok(reply.length && !reply.includes('"tasks"'));
    assert.equal(app.snapshot().jobs.length, 0);
  });
  await check('User-sourced persistent memory', async () => {
    await send('请记住，以后我的开发清单要按风险从高到低排列，叫我南星就好。');
    assert.ok(app.snapshot().memories.some(m => m.fact.includes('南星')));
  });
  await check('Recall after closing and restarting the database', async () => {
    await app.close();
    app = new Assistant(config);
    const reply = await send('我让你叫我什么？我的开发清单应该按什么顺序排？只回答这两项。');
    assert.ok(reply.includes('南星') && reply.includes('风险'), reply);
  });
  await check('Interprets ordinary spreadsheet request without requiring a project', async () => {
    const reply = await send('请把编号 008 的项目“文档复核”和 012 的项目“安装验收”整理成一个 Excel 文件。');
    await finish('document');
    const file = app.db.get('SELECT * FROM files ORDER BY ts DESC LIMIT 1');
    assert.ok(file, reply);
    const bytes = await verifiedFile(file);
    for (const part of ['008', '012', '文档复核', '安装验收']) assert.ok(bytes.includes(Buffer.from(part)));
  });
  await check('No browser on negated request', async () => {
    await send('先别帮我打开浏览器，我只想问你能做什么，用一句话回答。');
    assert.equal(rowsOf('launch').length, 0);
  });
  await check('Local browser request via real model, without opening a window', async () => {
    const r = await luna.plan({}, '帮我打开浏览器');
    assert.deepEqual(r.steps, [{ kind: 'launch', app: 'browser' }]);
  });
  await check('Live project follow-up, one event across restarts', async () => {
    await app.act({ action: 'connect' });
    assert.equal(app.db.context(app.db.pref('current'), Number.MAX_SAFE_INTEGER).projectConnected, true);
    await writeFile(join(source, 'build.log'), 'Preparing\n');
    const reply = await send(
      '盯着当前项目里的 build.log，下一次出现新的构建成功或者失败信息就告诉我，通知一次即可。',
    );
    await finish('watch');
    assert.equal(rowsOf('watch').at(-1)?.state, 'scheduled', reply);
    await app.close();
    app = new Assistant(config);
    await writeFile(join(source, 'build.log'), 'Preparing\nBuild succeeded\n');
    app.lastWatch = 0;
    await follow(app);
    await follow(app);
    assert.equal(rowsOf('watch').at(-1).state, 'done');
    assert.equal(
      app.snapshot().messages.filter(m => m.extra.related === rowsOf('watch').at(-1).id).length,
      1,
    );
  });
  await check('Project task initiated by natural language', async () => {
    const reply = await send(
      '请让 ZCode 读取当前项目 README.md，新增一个 发布核对.md，正文要包含 Windows 7 和 ZCode，整理文档里可确认的兼容性边界。只写这一个 Markdown 文件。不能把未核实的兼容性说成已验证。',
    );
    assert.ok(rowsOf('assignment').length === 1, reply);
    const item = rowsOf('assignment')[0];
    if (item.state === 'waiting') {
      assert.equal(item.payload.root, source);
      assert.ok(!item.payload.verify);
      await app.act({ action: 'approve', id: item.id, rev: item.rev });
      await until(() => ['running', 'checking'].includes(app.db.job(item.id).state), 'approved project');
    }
  });
  await check('Respond while worker runs', async () => {
    const running = rowsOf('assignment').some(j => ['running', 'checking'].includes(j.state));
    const reply = await send('现在只用一句话告诉我正在处理什么，不要重复派发。');
    assert.ok(running && rowsOf('assignment').length === 1, reply);
    assert.doesNotMatch(reply, /"tasks"/);
  });
  await check('Real CLI delivery and separate review', async () => {
    await finish('assignment');
    const job = rowsOf('assignment').at(-1);
    assert.ok(job, 'Missing assignment');
    console.log('ZCode usage', job.payload.use, job.payload.review, job.note.slice(0, 210));
    const f = app.db.get('SELECT * FROM files WHERE job=?', job.id);
    assert.ok(f && f.path.endsWith('发布核对.md'), job.note);
    assert.equal(job.state, 'done', job.note);
    assert.ok(job.payload.use.calls > 0);
    assert.ok(job.payload.review.pass);
    assert.ok(!(await readdir(source)).includes('发布核对.md'));
    const bytes = await verifiedFile(f);
    assert.ok(bytes.includes(Buffer.from('Windows 7')));
    await app.act({ action: 'apply', id: f.id, confirm: true });
    assert.deepEqual(await readFile(join(source, '发布核对.md')), bytes);
  });
  await check('Private memory removal after restart', async () => {
    for (const m of app.snapshot().memories) await app.act({ action: 'forget', id: m.id });
    await app.close();
    app = new Assistant(config);
    const reply = await send('你知道我之前让你怎么称呼我吗？不知道就直说。');
    assert.doesNotMatch(reply, /南星/);
  });
  console.log({ passed, failed, calls, tokens });
  if (failed) process.exitCode = 1;
} finally {
  await app.close();
}
