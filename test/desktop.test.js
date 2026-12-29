import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { basename } from 'node:path';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { transformSync } from 'esbuild';

// Exercise the actual desktop handlers without opening a window, loading a
// profile or talking to a model. Only the named dependencies are replaced.
function fixture(path, imports, globals) {
  const url = new URL('../desktop/' + path, import.meta.url);
  const require = createRequire(url);
  const { code } = transformSync(readFileSync(url, 'utf8'), {
    format: 'cjs',
    define: { 'import.meta.url': JSON.stringify(url.href) },
  });
  const module = { exports: {} };
  runInNewContext(code, {
    module,
    Buffer,
    clearTimeout,
    ...globals,
    require: name => imports[name] ?? require(name),
  });
  return module.exports;
}

test('missing portraits use the built-in icon and a late image cannot replace a newer pose', async () => {
  const delayed = Promise.withResolvers();
  const calls = [];
  const act = async (name, { key }) => {
    assert.equal(name, 'portrait');
    calls.push(key);
    if (key === 'study' && calls.length === 1) throw Error('unavailable');
    if (key === 'pet') return delayed.promise;
    return key;
  };
  const avatar = { src: 'sidebar', dataset: {} };
  const { showArt } = fixture(
    'ui/art.js',
    { './bridge.js': { act } },
    {
      document: { getElementById: () => avatar },
    },
  );
  assert.deepEqual(calls, []);
  await showArt(avatar, 'study');
  assert.equal(avatar.src, 'sidebar');
  await showArt(avatar, 'study');
  assert.equal(avatar.src, 'study');
  const first = showArt(avatar, 'pet');
  const second = { dataset: {} };
  const shared = showArt(second, 'pet');
  await showArt(avatar, 'wave');
  delayed.resolve('pet');
  await Promise.all([first, shared]);
  assert.equal(second.src, 'pet');
  assert.equal(avatar.src, 'wave');
  avatar.onerror();
  assert.equal(avatar.src, 'sidebar');
  assert.equal(avatar.onerror, null);
  await showArt(avatar, 'wave');
  assert.equal(avatar.src, 'wave');
  assert.deepEqual(calls, ['study', 'study', 'pet', 'wave', 'wave']);
});

function desktop(ready = Promise.resolve()) {
  const space = 'x'.repeat(36);
  const win = Object.assign(new EventEmitter(), {
    id: 1,
    isDestroyed: () => false,
    isFocused: () => false,
    webContents: { isDestroyed: () => false },
  });
  const event = { sender: win.webContents };
  event.senderFrame = event.sender.mainFrame = {
    url: new URL('../desktop/renderer/index.html', import.meta.url).href,
  };
  const handlers = {};
  const ipcMain = { on: (name, fn) => (handlers[name] = fn) };
  ipcMain.handle = ipcMain.on;
  const sent = Promise.withResolvers();
  const receipt = Promise.withResolvers();
  const host = {
    ready,
    async call(name, data) {
      if (name === 'selected') return { name: data, content: data };
      if (name === 'act') return { space: { id: space } };
      if (name === 'send') {
        sent.resolve(data.file);
        return receipt.promise;
      }
    },
  };
  const paths = ['A.txt', 'B.txt'];
  fixture(
    'main/index.mjs',
    {
      electron: {
        ipcMain,
        app: Object.assign(new EventEmitter(), { getAppPath: () => 'app' }),
        BrowserWindow: { fromWebContents: () => win },
        dialog: { showOpenDialog: async () => ({ filePaths: [paths.shift()] }) },
      },
      './host-client.mjs': { startHost: () => host },
      'node:fs/promises': {
        async readFile(name, encoding) {
          if (basename(name) !== 'wave.png') throw Error('missing portrait');
          return Buffer.from('wave.png').toString(encoding);
        },
      },
    },
    { process: { env: { LOCALAPPDATA: 'local' }, resourcesPath: 'assets', argv: [] } },
  );
  const started = handlers['galama:ready'](event);
  const act = async (action, options) => {
    const reply = await handlers['galama:action'](event, { action, space, ...options });
    assert.equal(reply.ok, true, reply.error);
    return reply.value;
  };
  return { started, act, sent, receipt };
}

test('artwork requests do not wait for the host and a missing pose does not block snapshots', async () => {
  const startup = Promise.withResolvers();
  const { started, act } = desktop(startup.promise);
  assert.equal(
    await act('portrait', { key: 'wave' }),
    'data:image/png;base64,' + Buffer.from('wave.png').toString('base64'),
  );
  await assert.rejects(act('portrait', { key: 'focus' }));
  startup.resolve();
  await started;
  assert.ok((await act('snapshot')).space.id);
});

test('the desktop stages B while A is sending and only acknowledges A', async () => {
  const { started, act, sent, receipt } = desktop();
  await started;
  const a = await act('attach');
  const sending = act('send', { goal: 'A', attachment: a.id });
  assert.equal((await sent.promise).content, 'A.txt');
  const b = await act('attach');
  receipt.resolve({ id: 'job-A', n: 1 });
  await sending;
  const snapshot = await act('snapshot');
  assert.equal(snapshot.attachment.id, b.id);
  assert.equal(snapshot.uploads[0].id, a.id);
  await act('send', { goal: 'B', attachment: b.id });
  assert.equal((await act('snapshot')).attachment, undefined);
});

test('native preview backs off while idle or paused and wakes on actions and resume', async () => {
  const node = () => ({
    dataset: {},
    style: { setProperty() {} },
    classList: { add() {}, remove() {}, toggle() {} },
    getContext: () => ({ drawImage() {} }),
    append() {},
    setAttribute() {},
    replaceChildren() {},
  });
  const box = node(),
    pointer = node();
  const timers = new Set(),
    requests = [];
  let sequence = 1;
  const { createViewer } = fixture(
    'ui/video.js',
    {
      './dom.js': {
        $: () => box,
        span: node,
        svg: node,
        icon: node,
        element: (_, cls) => (cls === 'videoPointer' ? pointer : node()),
      },
      './bridge.js': {
        act(_, { since }) {
          requests.push(since);
          if (since === sequence) return { same: true };
          return { sequence, bytes: Buffer.from('sample'), pointer: [sequence / 4, 0.3] };
        },
      },
    },
    {
      Blob,
      document: { addEventListener() {} },
      window: { addEventListener() {} },
      performance: { now: () => 0 },
      createImageBitmap: () => ({ width: 800, height: 600, close() {} }),
      setTimeout(fn, ms) {
        const timer = { fn, ms };
        timers.add(timer);
        return timer;
      },
      clearTimeout: timer => timers.delete(timer),
    },
  );
  const render = createViewer();
  const preview = { id: 1, token: 'live', target: 'window' };
  const update = async (revision, extra = {}) => {
    const before = requests.length;
    render({ preview, control: { revision, count: 0, ...extra }, jobs: [] });
    await new Promise(resolve => setImmediate(resolve));
    assert.equal(requests.length, before + 1, 'wake immediately without a duplicate timer');
  };
  async function next(ms) {
    assert.equal(timers.size, 1);
    const [timer] = timers;
    assert.equal(timer.ms, ms);
    timers.delete(timer);
    await timer.fn();
  }
  await update(0);
  for (let i = 0; i < 5; i++) await next(100);
  await next(500);
  assert.equal(pointer.style.left, '25%');
  assert.equal(box.dataset.frames, '1');
  sequence++;
  await next(500);
  assert.equal(pointer.style.left, '50%');
  assert.equal(box.dataset.frames, '2');
  await next(100);
  await update(0, { executing: true });
  await next(100);
  await update(1, { paused: true });
  await next(500);
  sequence++;
  await update(2);
  assert.equal(pointer.style.left, '75%');
  assert.equal(box.dataset.frames, '3');
  await next(100);
  render({ jobs: [] });
  assert.equal(timers.size, 0);
  assert.ok(pointer.hidden);
});
