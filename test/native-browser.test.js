import { previewUrls } from '../desktop/shared/web-policy.mjs';
import assert from 'node:assert/strict';
import test from 'node:test';
import { EventEmitter } from 'node:events';
import { nativeBrowser } from '../desktop/main/native-browser.mjs';

async function fixture(t) {
  const changes = [];
  const browser = nativeBrowser((...args) => changes.push(args));
  t.after(() => browser.clear());
  const id = 'job';
  const req = (op, data) => browser.request({ op, id, ...data });
  const owner = {
    windowId: 2,
    sessionId: 'native',
    browserId: 'guest',
    browserGeneration: 1,
    controlScopeId: 'new',
  };
  let at = 'about:blank',
    rendered = 0;
  const guest = Object.assign(new EventEmitter(), {
    getURL: () => at,
    isDestroyed: () => false,
    capturePage: async () => {
      rendered++;
      return {
        isEmpty: () => false,
        getSize: () => ({ width: 800, height: 400 }),
        toJPEG: () => Buffer.of(9, 1),
      };
    },
  });
  const tab = { guest, origin: 'agent', owner: { ...owner }, lifecycle: 'active' };
  const load = url => {
    guest.emit('did-start-navigation', {}, url, false, true);
    at = url;
    guest.emit('did-finish-load');
  };
  await req('track', {
    windowId: owner.windowId,
    session: owner.sessionId,
    urls: previewUrls('访问 https://example.com/hello 及 http://127.0.0.1:8311/ 只核对结果。'),
  });
  return { req, owner, tab, guest, changes, load, open: browser.opened, count: () => rendered };
}

test('only this approved window and new task can expose exact requested pages', async t => {
  const f = await fixture(t);
  const { owner, tab, guest, req, load, open, changes } = f;
  open({ ...owner, sessionId: 'other' }, tab);
  open({ ...owner, windowId: 9 }, tab);
  open({ ...owner, remoteSessionId: 'remote' }, tab);
  open(owner, { ...tab, origin: 'user' });
  load('https://example.com/hello');
  assert.equal(guest.listenerCount('did-finish-load'), 0);
  assert.deepEqual(await req('frame'), { hidden: true });
  assert.deepEqual(await req('status'), { matched: 0, requested: 2, clicks: 0 });
  load('about:blank');
  open(owner, tab);
  for (const href of [
    'https://evil.invalid/',
    'https://example.com/hello?extra=1',
    'https://example.com/hello#/workspace/unspecified',
    'https://example.com/other',
    'https://example.com/login',
  ]) {
    load(href);
    assert.deepEqual(await req('frame'), { hidden: true });
  }
  assert.equal(f.count(), 0);
  load('https://example.com/hello#intro');
  assert.deepEqual(changes.at(-1), ['job', true]);
  guest.emit('before-mouse-event', {}, { x: 125, y: 32 });
  assert.deepEqual((await req('frame')).pointer, [125 / 800, 32 / 400]);
  assert.deepEqual(await req('status'), { matched: 1, requested: 2, clicks: 0 });
  load('http://127.0.0.1:8311/');
  assert.deepEqual(await req('status'), { matched: 2, requested: 2, clicks: 0 });
  assert.ok(!(await req('frame')).pointer);
  tab.owner.sessionId = 'different';
  assert.deepEqual(await req('frame'), { hidden: true });
  await req('close');
  assert.equal(guest.listenerCount('did-finish-load'), 0);
  assert.equal(await req('status'), undefined);
});

test('a navigation, transfer or end while a frame is in flight discards all pixels', async t => {
  for (const change of ['navigate', 'transfer', 'close']) {
    const { req, owner, tab, guest, load, open } = await fixture(t);
    open(owner, tab);
    load('https://example.com/hello');
    const frame = req('frame');
    if (change === 'navigate') load('https://example.com/settings');
    if (change === 'transfer') tab.lifecycle = 'handoff';
    if (change === 'close') await req('close');
    assert.deepEqual(await frame, { hidden: true });
    guest.emit('destroyed');
    assert.equal(guest.listenerCount('before-mouse-event'), 0);
  }
});

test('native video only binds unambiguous allowed pages including explicit SPA routes', () => {
  const page = 'https://example.com/home';
  assert.deepEqual(previewUrls('请查看「' + page + '#/docs」，不要访问 ' + page + '#/other'), [
    page + '#/docs',
  ]);
  assert.deepEqual(previewUrls('只打开 ' + page + ' 和 ' + page + '。'), [page]);
  assert.deepEqual(previewUrls('检查 http://localhost:3210/。'), ['http://localhost:3210/']);
  for (const request of [
    '不要打开 ' + page,
    'http://example.com/',
    page + '/login',
    page + '#/?token=x',
    page + '?secret=x',
    'https://user@example.com/',
    'file:///test',
    Array.from({ length: 7 }, (_, i) => page + '/' + i).join(' '),
  ])
    assert.throws(() => previewUrls(request), /完整 HTTPS/);
});

test('only paired left clicks in a matched document count, rendering is restored on exit', async t => {
  const { owner, tab, guest, req, load, open } = await fixture(t);
  guest.backgroundThrottling = true;
  const mouse = (type, x = 50, button = 'left') =>
    guest.emit('before-mouse-event', {}, { x, y: 40, type, button });
  open(owner, tab);
  assert.equal(guest.backgroundThrottling, true);
  load('https://example.com/hello');
  assert.equal(guest.backgroundThrottling, false);
  mouse('mouseMove');
  mouse('mouseUp');
  mouse('mouseDown', 50, 'right');
  mouse('mouseUp', 50, 'right');
  mouse('mouseDown');
  mouse('mouseUp', 72);
  mouse('mouseDown');
  load('https://example.com/private');
  assert.equal(guest.backgroundThrottling, true);
  load('https://example.com/hello');
  mouse('mouseUp');
  assert.equal((await req('status')).clicks, 0);
  mouse('mouseDown');
  mouse('mouseUp');
  assert.equal((await req('status')).clicks, 1);
  await req('close');
  assert.equal(guest.backgroundThrottling, true);
});

test('a never-presented native guest can paint later and clicks must stay on one approved page', async t => {
  const { guest, open, owner, tab, req, load } = await fixture(t);
  open(owner, tab);
  load('https://example.com/hello');
  const capture = guest.capturePage;
  guest.capturePage = async (...args) => {
    assert.ok(!args[1]?.stayHidden);
    return { isEmpty: () => true };
  };
  assert.deepEqual(await req('frame'), { waiting: true });
  guest.capturePage = capture;
  const emit = type => guest.emit('before-mouse-event', {}, { x: 6, y: 12, type, button: 'left' });
  emit('mouseDown');
  const previous = req('frame');
  load('http://127.0.0.1:8311/');
  emit('mouseUp');
  assert.equal((await req('status')).clicks, 0);
  assert.deepEqual(await previous, { hidden: true });
  assert.equal((await req('frame')).sequence, 1);
});

test('only the approved guest can present and release a native viewport, including cancellation', async t => {
  for (const change of ['none', 'navigate', 'change-id', 'transfer', 'invalidated', 'cancel', 'error']) {
    const { guest, open, owner, tab, req, load } = await fixture(t);
    const image = guest.capturePage;
    let visible = false,
      requests = 0,
      releases = 0;
    guest.capturePage = async () => (visible ? image() : { isEmpty: () => true });
    guest.id = 98;
    tab.tabId = 'temporary';
    owner.workspaceKey = 'test';
    open(
      owner,
      tab,
      async () => ({ width: 890, height: 610 }),
      async opt => {
        requests++;
        assert.equal(opt.webContentsId, guest.id);
        assert.equal(opt.tabId, tab.tabId);
        assert.equal(opt.sessionId, owner.sessionId);
        assert.equal(opt.surfaceScaleMode, 'unscaled');
        assert.equal(opt.viewport.width, 890);
        if (change === 'error') throw Error('busy');
        if (change === 'navigate') load('https://example.com/private');
        if (change === 'cancel') await req('close');
        if (change === 'transfer') tab.lifecycle = 'handoff';
        if (['navigate', 'cancel'].includes(change)) assert.equal(opt.signal.aborted, true);
        visible = true;
        return {
          webContentsId: change === 'change-id' ? 12 : 98,
          invalidated: { aborted: change === 'invalidated' },
          release() {
            visible = false;
            releases++;
          },
        };
      },
    );
    load('https://example.com/private');
    await req('frame');
    assert.equal(requests, 0);
    load('https://example.com/hello');
    const result = await req('frame');
    assert.equal(requests, 1);
    assert.equal(!!result.bytes, change === 'none');
    if (change === 'none') {
      assert.equal(releases, 0);
      assert.equal((await req('frame')).sequence, 2);
      assert.equal(requests, 1);
      load('https://example.com/private');
    }
    assert.equal(releases, change === 'error' ? 0 : 1);
    assert.equal(visible, false);
  }
});
