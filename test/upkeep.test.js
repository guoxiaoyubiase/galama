import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Assistant } from '../desktop/host/assistant.mjs';
import { upkeep } from '../desktop/host/upkeep.mjs';

const minute = 60000;
async function fixture(t, extra = {}) {
  const root = await mkdtemp(join(await realpath(tmpdir()), 'galama-daily-'));
  let now = new Date(2026, 9, 10, 7).getTime(),
    app;
  const seen = [];
  const luna = {
    ready: true,
    async collectNotes(items) {
      seen.push(items);
      return items.map(r => ({ n: r.n, quote: r.text, kind: r.user ? 'rule' : 'result' }));
    },
    ...extra,
  };
  async function open() {
    await app?.close();
    app = new Assistant({ dir: root, luna, now: () => now });
    await app.runtime.open();
    return app;
  }
  await open();
  t.after(async () => {
    await app.close();
    await rm(root, { recursive: true, force: true });
  });
  const db = app.db,
    space = db.pref('current');
  const run = () => app.act({ action: 'collectNotes', space, confirm: true, windowId: 1 });
  const list = () => app.act({ action: 'recaps', space });
  return { db, space, app, advance: n => (now += minute * n), open, seen, run, list };
}
test('Idle lint gates persist over restart and catch an earlier queued result without double-counting', async t => {
  const { db, space, app, advance, open, seen, list } = await fixture(t);
  const a = db.say(space, 'user', '记住，工作日提供文字版本。');
  const j = db.create(space, 'assignment', '报告', 'waiting');
  db.say(space, 'assistant', '待核对', j.id);
  db.say(space, 'user', '用户的另一项约定');
  db.say(space, 'user', '私人数据', null, { private: true });
  advance(29);
  assert.equal(upkeep(app), undefined);
  app.settings({ daily: true });
  assert.equal(upkeep(app), undefined);
  advance(2);
  assert.equal((await upkeep(app)).saved, 1);
  assert.equal(seen[0].length, 2);
  assert.equal(db.memories(space)[0].origin, a);
  assert.equal((await list()).length, 1);
  assert.match(db.context(space).recaps[0].text, /文字版本/);
  db.finish(j, 'done', '报告完成');
  const reopened = await open();
  advance(18 * 60);
  assert.equal(upkeep(reopened), undefined);
  advance(5 * 60);
  assert.equal((await upkeep(reopened)).groups, 1);
  assert.equal(seen[1].length, 1);
  assert.equal(seen[1][0].text, '报告完成');
  assert.equal((await list()).length, 2);
  await reopened.act({ action: 'reset', space });
  assert.equal((await list()).length, 0);
  assert.deepEqual(reopened.db.context(space).recaps, []);
});
test('Only exact role-correct notes survive, and a changed memory boundary discards stale model results', async t => {
  let stale = false;
  const { db, space, run, list } = await fixture(t, {
    async collectNotes([{ n, text }]) {
      if (stale) db.boundary(space);
      return [
        { n, quote: '并不存在的承诺', kind: 'rule' },
        { n, quote: text, kind: 'result' },
        { n, quote: text, kind: 'decision' },
        { n, quote: text, kind: 'decision' },
      ];
    },
  });
  db.say(space, 'user', '这周决定采用表格。');
  await run();
  assert.equal((await list())[0].sources.length, 1);
  assert.equal(db.memories(space).length, 0);
  stale = true;
  db.say(space, 'user', '过期结果');
  await assert.rejects(run(), /记忆已更改/);
  assert.equal((await list()).length, 0);
});
test('Tidy excludes shorter and archived briefs, rejects lock changes and a stale or unreviewed rewrite', async t => {
  const lock = '## 约定\n不改变格式。\n\n## 记录\n';
  let mode = 'lock',
    reviews = 0;
  const { db, app, space, run } = await fixture(t, {
    async tidyBrief() {
      return (mode === 'lock' ? '' : lock) + '精简稿';
    },
    async checkBrief() {
      reviews++;
      if (mode === 'stale') db.run('UPDATE worklines SET rev=rev+1 WHERE id=?', id);
      return mode !== 'refuse';
    },
  });
  const full = lock + '记录原文。\n'.repeat(2400).trim();
  const id = await app.act({
    action: 'saveLine',
    goal: '保持格式',
    context: full,
    name: '初稿',
    projects: [],
  });
  for (mode of ['lock', 'refuse', 'stale']) {
    const r = await run();
    assert.equal(r.refused, 1);
    assert.equal(r.tidied, 0);
    assert.equal((await app.act({ action: 'lineDetail', id })).context, full);
  }
  mode = 'ok';
  assert.equal((await run()).tidied, 1);
  assert.equal(reviews, 3);
  const brief = await app.act({ action: 'lineDetail', space, id });
  assert.equal(brief.versions.length, 1);
  assert.equal(brief.context, lock + '精简稿');
  assert.equal((await run()).tidied, 0);
  const rev = app.snapshot().lines[0].rev;
  const restore = { action: 'restoreBrief', space, id, version: brief.versions[0].rev, rev, confirm: true };
  await app.act(restore);
  await assert.rejects(app.act(restore), /变化/);
  assert.equal((await app.act({ action: 'lineDetail', id })).context, full);
  await app.act({ action: 'archiveLine', space, id, rev: rev + 1, archived: true });
  assert.equal((await run()).tidied, 0);
  await assert.rejects(
    app.act({ action: 'saveLine', projects: [], name: '越界简报', goal: '', context: '甲'.repeat(32001) }),
    /32000/,
  );
});
test('Disabling memory cancels an idle model call without reusing its text', async t => {
  let done;
  const held = new Promise(resolve => (done = resolve));
  const { db, app, space, run, list } = await fixture(t, {
    async collectNotes() {
      return held;
    },
  });
  const n = db.say(space, 'user', '下周换到东楼。');
  const work = run();
  app.settings({ memory: false });
  done([{ n, kind: 'open', quote: '下周换到东楼。' }]);
  await assert.rejects(work, { name: 'AbortError' });
  assert.equal((await list()).length, 0);
});
