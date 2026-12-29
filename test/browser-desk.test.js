import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { Previews } from '../desktop/host/previews.mjs';
import { BrowserDesk, refersToPage } from '../desktop/host/browser-desk.mjs';
import { readHtml } from '../desktop/main/local-page.mjs';

function fixture(t) {
  const views = new Previews(),
    changes = [];
  const desk = new BrowserDesk(views, () => changes.push('refresh'));
  t.after(() => desk.clear());
  const surfaces = [];
  async function keep(space, opts = {}) {
    const surface = {
      descriptor: () => ({ url: 'https://example.com/study?q=private#1', title: 'Example', ...opts.data }),
      async park(signal) {
        this.signal = signal;
      },
      async renew(goal, signal) {
        this.renewed = [goal, signal];
      },
      async frame() {
        return { sequence: 1, bytes: new Uint8Array([7]) };
      },
      async browse(op, value) {
        return op === 'quote' ? 'quoted' : value;
      },
      async dispose() {
        this.closed = true;
      },
      ...opts.surface,
    };
    surfaces.push(surface);
    return desk.keep(
      { id: 'x-' + space, space, kind: 'computer', payload: { approved: true, ...opts.payload } },
      surface,
    );
  }
  const click = (space, op, value) => desk.control({ space, turn: desk.view(space).turn, op, value });
  return { desk, views, keep, click, changes, surfaces };
}

test('only explicit references to a retained web page can continue an authorized tab', () => {
  for (const s of [
    '翻到本页页底',
    '继续浏览刚才的网页',
    '在当前网页查找「常用工具」',
    'switch to the current tab',
    '切回第二个标签页',
  ])
    assert.ok(refersToPage(s), s);
  for (const s of [
    '「当前网页」是什么意思',
    '把“当前网页”写到第一行',
    '不要查看当前网页',
    '明天提醒我看这个页面',
    'https://example.com/ 是当前网页吗',
    '把当前网页发给小林',
    '@computer-use 读取当前网页',
    '不要继续浏览这个页面',
    '当前网页打开的是哪个项目',
    '关闭网页',
  ])
    assert.ok(!refersToPage(s), s);
});
test('a parked isolated group needs fresh approval and a current turn with exact full addresses', async t => {
  const { desk, views, keep, click, surfaces } = fixture(t);
  const url = 'https://example.com/p/' + 'a'.repeat(321);
  assert.ok(await keep('a', { data: { url } }));
  const goal = '继续浏览刚才的网页';
  const turn = desk.intent('a', goal);
  assert.ok(turn);
  assert.equal(desk.intent('b', goal), undefined);
  const step = desk.plan('a', turn, goal).steps[0];
  assert.equal(step.tabList[0], url);
  const signal = new AbortController().signal;
  const take = (change, space = 'a') => desk.checkout({ space, payload: { ...step, ...change } }, signal);
  for (const input of [
    {},
    { approved: true, grantId: 'previous' },
    { approved: true, tabList: [] },
    { approved: true, url: url + 'extra' },
  ])
    await assert.rejects(take(input));
  await assert.rejects(take({ approved: true }, 'b'));
  await click('a', 'show');
  const ref = views.current('a');
  assert.ok(ref);
  await click('a', 'scroll', '下一屏');
  await assert.rejects(take({ approved: true }));
  assert.equal(await click('a', 'quote', [0.1, 0.1]), 'quoted');
  const surface = await take({ carry: desk.view('a').turn, approved: true });
  assert.equal(surface, surfaces[0]);
  assert.deepEqual(surface.renewed, [goal, signal]);
  assert.ok(!views.current('a') && !desk.view('a'));
  assert.deepEqual(await views.pull(ref, () => ref), { hidden: true });
  await surface.dispose();
});
test('only the last three used groups remain, private and unapproved operations cannot park', async t => {
  const { desk, views, keep, click, surfaces } = fixture(t);
  assert.ok(!(await keep('a', { payload: { approved: false } })));
  assert.ok(!(await keep('a', { payload: { grantId: 'private' } })));
  assert.ok(!(await keep('b', { data: { url: 'file:///not-a-page' } })));
  for (const key of ['1', '2', '3']) {
    assert.ok(await keep(key));
    assert.ok(!JSON.stringify(desk.view(key)).includes('private'));
  }
  await click('1', 'show');
  await keep('4');
  assert.ok(desk.view('1') && !desk.view('2') && desk.view('3') && desk.view('4'));
  assert.ok(surfaces.at(-3).closed && surfaces.at(-3).signal.aborted);
  const ref = views.current('1');
  await desk.clear();
  assert.deepEqual(await views.pull(ref, () => ref), { hidden: true });
  assert.ok(!desk.view('1'));
});
test('idle expiry resets after manual activity, then drops the surface and preview', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { desk, views, keep, click, surfaces, changes } = fixture(t);
  await keep('x');
  t.mock.timers.tick(14 * 60000);
  await click('x', 'show');
  t.mock.timers.tick(60001);
  assert.ok(views.current('x'));
  t.mock.timers.tick(14 * 60000);
  assert.ok(!desk.view('x') && !views.current('x'));
  assert.ok(surfaces[0].closed);
  assert.equal(changes.length, 1);
});
test('a cancelled picker or session reset never brings a local webpage into a different conversation', async t => {
  const { desk, views } = fixture(t);
  const local = {
    descriptor: () => ({ title: 'sample.htm' }),
    frame: async () => ({}),
    async dispose() {
      this.closed = true;
    },
  };
  let resolve;
  const open = desk.openLocal(
    'x',
    () => new Promise(done => (resolve = done)),
    () => true,
  );
  await assert.rejects(
    desk.openLocal(
      'x',
      async () => local,
      () => true,
    ),
  );
  await desk.clear();
  resolve(local);
  await assert.rejects(open);
  assert.ok(local.closed && !desk.view('x') && !views.current('x'));
  assert.ok(
    !(await desk.openLocal(
      'x',
      async () => undefined,
      () => true,
    )),
  );
  await assert.rejects(
    desk.openLocal(
      'x',
      async () => local,
      () => false,
    ),
  );
  assert.ok(!desk.view('x'));
});
test('the local file picker only admits bounded ordinary UTF-8 HTML with a safe filename', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'galama-filecheck-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, '排版.html');
  await writeFile(file, '<p>测试</p>');
  assert.deepEqual(await readHtml(file), { name: '排版.html', html: '<p>测试</p>' });
  for (const name of [dir, 'test.html', 'https://example.com/test.html', join(dir, 'file.mjs')])
    await assert.rejects(readHtml(name));
  for (const value of [Buffer.from([255]), 'abc\0', Buffer.alloc(1024 * 1024 + 1, 97), '']) {
    await writeFile(file, value);
    await assert.rejects(readHtml(file));
  }
});
