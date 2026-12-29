import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Assistant } from '../desktop/host/assistant.mjs';
import { Luna } from '../desktop/host/luna.mjs';

if (!process.argv.includes('--live')) process.exit(0);
const dir = await mkdtemp(join(process.env.GALAMA_TEST_DIR || tmpdir(), 'upkeep-'));
const usage = [];
const luna = new Luna(process.env.OPENAI_API_KEY, { onUsage: r => usage.push(r) });
assert.ok(luna.ready);
const app = new Assistant({ dir, luna });
const db = app.db,
  space = db.pref('current');
try {
  const lock =
    '## 最新进展\n已复核样品 83。\n\n## 推进建议\n先请负责人确认。\n\n## 约定\n每周仅核对一次。\n\n## 待定问题\n复核日期待定。';
  const pad = '已归档附件索引，阶段 A 无新增问题。\n'.repeat(680);
  const original = lock + '\n\n## 归档\n' + pad.trim();
  const id = await app.act({
    action: 'saveLine',
    name: '青铜门',
    context: original,
    goal: '定期检查',
    projects: [],
  });
  const n = db.say(space, 'user', '记住，以后交付青铜门的表格统一使用深蓝表头。');
  db.run('INSERT INTO line_messages VALUES (?,?)', n, id);
  db.say(space, 'user', '决定把今年的例会固定在每周三上午。');
  db.say(space, 'user', '请记住私密样本代号不应出现。', null, { noMemory: true });
  const result = await app.act({ action: 'collectNotes', confirm: true, windowId: 1, space });
  const recaps = await app.act({ action: 'recaps', space });
  const detail = await app.act({ action: 'lineDetail', id, space });
  console.log(
    'UPKEEP',
    result,
    usage,
    recaps.map(r => r.sources),
    detail.context.slice(0, 145),
  );
  assert.match(JSON.stringify(recaps), /深蓝表头/);
  assert.match(JSON.stringify(recaps), /每周三/);
  assert.doesNotMatch(JSON.stringify(recaps), /私密样本/);
  assert.ok(result.tidied === 1 && detail.context.length < 12000);
  for (const clause of lock.split('\n\n')) assert.ok(detail.context.includes(clause));
  const saved = await app.act({ action: 'briefVersion', id, space, version: detail.versions[0].rev });
  assert.equal(saved, original);
  await app.act({
    action: 'restoreBrief',
    id,
    space,
    version: detail.versions[0].rev,
    confirm: true,
    rev: app.snapshot().lines[0].rev,
  });
  assert.equal((await app.act({ action: 'lineDetail', id, space })).context, original);
  console.log(
    'PASS real daily source notes, protected Markdown, independent brief review, revision recovery',
  );
} finally {
  await app.close();
}
