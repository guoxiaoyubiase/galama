// The source evidence exists only in the local test conversation. Run explicitly
// with --live to exercise real stateless Responses tool calls and the full router.
import assert from 'node:assert/strict';
import { mkdtemp, readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { retain } from '../desktop/host/assets.mjs';
import { Store } from '../desktop/host/store.mjs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as wait } from 'node:timers/promises';
import { Assistant } from '../desktop/host/assistant.mjs';
import { Luna } from '../desktop/host/luna.mjs';

if (!process.argv.includes('--live')) process.exit(0);
const dir = await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'history-'));
const usage = [],
  calls = [];
class Metered extends Luna {
  async request(...args) {
    const data = await super.request(...args);
    for (const c of data.calls || []) {
      const a = JSON.parse(c.arguments);
      calls.push({ name: c.name, offset: a.offset, page: !!a.cursor });
    }
    return data;
  }
}
const luna = new Metered(process.env.OPENAI_API_KEY, { onUsage: u => usage.push(u) });
assert.ok(luna.ready);
const includeArt = process.argv.includes('--assets') && !process.argv.includes('--text-assets');
const assets = includeArt || process.argv.includes('--text-assets');
let paper, photo;
if (assets) {
  const previous = new Store(dir);
  const id = previous.pref('current');
  previous.pref('settings', { retainAttachments: true });
  function attach(file) {
    const n = previous.say(id, 'user', '这是资料。', null, { filename: file.name });
    retain(previous, id, n, randomUUID(), file);
    return n;
  }
  attach({ name: '盘点.txt', content: '旧版标志为山桃 217' });
  paper = attach({ name: '盘点.txt', content: '今日清点。'.repeat(1650) + '本次末尾标志为云铃 3957' });
  if (includeArt)
    photo = attach({
      name: '读图.png',
      image: 'data:image/png;base64,' + (await readFile('desktop/art/study.png', 'base64')),
    });
  previous.close();
}
const app = new Assistant({ dir, luna });
const { db } = app,
  space = db.pref('current');
async function ask(goal) {
  calls.length = 0;
  const id = await app.act({ action: 'send', goal });
  for (let i = 0; i < 2300; i++) {
    const j = db.job(id);
    if (['failed', 'interrupted'].includes(j.state)) throw Error(j.note);
    if (j.state === 'done') {
      assert.equal(db.jobs("kind!='turn'").length, 0);
      const row = db.get('SELECT * FROM messages WHERE job=?', id);
      const refs = JSON.parse(row.extra).history || [];
      console.log(
        'History answer',
        row.body.slice(0, 130),
        'source ids',
        refs.map(r => r.message),
        'calls',
        calls,
      );
      return { body: row.body, refs };
    }
    await wait(100);
  }
  assert.fail('Conversation search timeout');
}
try {
  if (assets) {
    const a = await ask(
      '请核对我上传的最后一份同名附件「盘点.txt」。请读到末尾，只回答这份附件里写的末尾标志，给出原文引用。',
    );
    assert.match(a.body, /云铃\s*3957/);
    assert.doesNotMatch(a.body, /山桃/);
    assert.ok(calls.some(c => c.name === 'read' && c.offset > 0) && a.refs.some(r => r.message === paper));
    console.log('PASS original text and offset from retained files after reopening', usage);
    if (includeArt) {
      const picture = await ask(
        '请重新打开我之前上传的图片附件「读图.png」看原图，图中角色手里是什么物品？只描述物品并附上该消息引用。',
      );
      assert.ok(calls.some(c => c.name === 'read') && picture.refs.some(r => r.message === photo));
      assert.match(picture.body, /书|册|本/);
      console.log('PASS image read from retained files after reopening', usage);
    }
  } else {
    const key = db.say(
      space,
      'user',
      '资料名称 青笺归档。以下是书架盘点原始清单。' +
        '书籍均已归位。'.repeat(742) +
        '最后标记为「竹纹·4937」。',
    );
    const labels = ['茶白', '月灰', '橙黄', '藤紫', '桃红', '竹青', '绀色', '黛青', '松绿', '湖蓝', '藏蓝'];
    const ids = labels.map((name, i) =>
      db.say(space, 'user', '陶轮采样批签 ' + name + '。', null, {}, Date.now() - 3600000 * (15 - i)),
    );
    db.say(space, 'user', '青笺归档的标记是橘子。', null, { private: true });
    db.say(db.space('隔离对话'), 'user', '陶轮采样批签 白银。');
    db.run('UPDATE spaces SET cursor=? WHERE id=?', db.last(space), space);
    for (let i = 0; i < 18; i++) db.say(space, 'user', '轻松闲谈 ' + i);
    const result = await ask(
      '请回查我曾发的长清单「青笺归档」，一直读到最末尾，准确抄出最后的标记并引用原消息。只查聊天，不做别的事。',
    );
    assert.match(result.body, /竹纹.{0,2}4937/);
    assert.ok(result.refs.some(r => r.message === key));
    assert.ok(calls.some(c => c.offset > 0));
    const list = await ask(
      '查这段聊天中我写过的每一条「陶轮采样批签」，请按时间从早到晚列出全部颜色，不漏第二页。仅核对旧消息，不联网或安排任务。请附最早那条原文的引用。',
    );
    assert.ok(calls.some(c => c.page));
    assert.ok(list.refs.some(r => r.message === ids[0]));
    let prev = -1;
    for (const name of labels) {
      assert.ok(list.body.indexOf(name) > prev, name);
      prev = list.body.indexOf(name);
    }
    assert.doesNotMatch(list.body, /白银/);
    console.log('PASS long read, second page and evidence', usage);
  }
} finally {
  await app.close();
}
