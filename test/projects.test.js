import { approvedPlan } from '../desktop/host/build.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { realpath, mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname, basename } from 'node:path';
import { EventEmitter } from 'node:events';
import { projectServices } from '../desktop/window/project-services.mjs';
import { windowServices } from '../desktop/host/window-services.mjs';
import { portChannel } from '../desktop/shared/channel.mjs';
import { readSnapshot, watchStamp, verifyBuildTrigger } from '../desktop/host/files.mjs';
import { sameProject } from '../desktop/host/queue.mjs';
import { Assistant } from '../desktop/host/assistant.mjs';

async function scope(t) {
  const parent = await realpath(tmpdir());
  const temp = await mkdtemp(join(parent, 'galama-ports-'));
  const handles = [];
  t.after(async () => {
    for (const item of handles) await item.close();
    assert.ok(dirname(await realpath(temp)) === parent && basename(temp).startsWith('galama-ports-'));
    await rm(temp, { recursive: true, force: true, maxRetries: 3 });
  });
  const record = {
    id: 'project',
    name: 'Specs',
    hostId: 'server-one',
    roots: [{ rootPath: '/opt/code', isPrimary: true }],
  };
  const records = [record];
  const hosts = [{ id: record.hostId, connectionStatus: 'online' }];
  const reads = [];
  const data = {
    '/opt/code/readme.md': '今日版本 2.4',
    '/opt/code/docs/build.log': 'Building\n',
    '/opt/code/private.txt': 'private',
    '/opt/code/info.md': 'token: example',
    '/opt/code/link.md': 'link',
    '/opt/code/unknown.md': 'binary',
  };
  const files = {
    resolvePath: async ({ path }) => path,
    async readdir({ path }) {
      const names = Object.keys(data)
        .filter(key => key.startsWith(path + '/') && !key.slice(path.length + 1).includes('/'))
        .map(key => key.slice(path.length + 1));
      const rows = names.map(name => ({
        type: 'file',
        name,
        path: path + '/' + name,
        isSymbolicLink: name === 'link.md',
      }));
      if (path === '/opt/code')
        rows.push(
          { type: 'directory', name: 'docs', path: path + '/docs', isSymbolicLink: false },
          { type: 'file', name: '../x', path: '/opt/x', isSymbolicLink: false },
        );
      return rows;
    },
    async readTextFile({ path }) {
      reads.push(path);
      const content = data[path],
        count = Buffer.byteLength(content);
      return {
        path,
        content,
        bytesRead: count,
        totalBytes: count,
        offset: 0,
        truncated: path.endsWith('unknown.md'),
      };
    },
  };
  const services = projectServices({
    projects: {
      async readProjects(options) {
        if (options?.hostId) {
          assert.equal(options.hostId, 'server-one');
          return records;
        }
        return [
          { id: '1', hostId: 'local', name: 'Docs', roots: [{ rootPath: temp, isPrimary: true }] },
          { ...record, deleted: true },
        ];
      },
    },
    directory: {
      async readDirectory() {
        return { hosts, entries: [{ ...record, id: 'remote-cache', projectId: 'project' }] };
      },
    },
    files: host => (host === 'server-one' ? files : undefined),
  });
  const [local, remote] = await services.catalog();
  return { services, handles, temp, hosts, local, remote, root: remote.root, data, reads, records, files };
}
function pair(windows, id, services) {
  const a = new EventEmitter(),
    b = new EventEmitter();
  a.start = b.start = () => {};
  a.postMessage = data => queueMicrotask(() => b.emit('message', { data: structuredClone(data) }));
  b.postMessage = data => queueMicrotask(() => a.emit('message', { data: structuredClone(data) }));
  a.close = b.close = () => {
    a.emit('close');
    b.emit('close');
  };
  const c = portChannel(a, services);
  windows.attach(id, b);
  return c;
}
test('one coordinator sees each window catalogue through its own port, reconnects and revalidates selections', async t => {
  const { services, handles, temp, hosts, local, remote, root, records } = await scope(t);
  const windows = windowServices();
  const first = pair(windows, 2, services);
  const other = pair(windows, 3, { catalog: async () => [] });
  t.after(() => windows.close());
  assert.equal((await windows.catalog(2)).length, 2);
  assert.deepEqual(await windows.catalog(3), []);
  const app = new Assistant({ luna: {}, dir: join(temp, 'data'), device: { catalog: windows.catalog } });
  handles.push(app);
  app.kick = () => {};
  const choose = id => app.act({ action: 'linkProject', windowId: 2, id });
  assert.equal(local.root, temp);
  await assert.rejects(() => choose('C:\\Windows'), /重新选择/);
  await choose(remote.id);
  assert.equal(app.snapshot().projects[0].remote, true);
  assert.deepEqual(
    (await app.act({ action: 'catalog', windowId: 2 })).map(p => p.id),
    [local.id],
  );
  first.dispose();
  await assert.rejects(() => windows.catalog(2), /未就绪/);
  pair(windows, 2, services);
  other.dispose();
  await assert.rejects(() => windows.snapshot(root + '/x'), /不在线/);
  hosts[0].connectionStatus = 'offline';
  await assert.rejects(() => choose(remote.id), /重新选择/);
  await assert.rejects(() => windows.snapshot(root), /不在线/);
  hosts[0].connectionStatus = 'online';
  records.length = 0;
  await assert.rejects(() => windows.snapshot(root), /连接/);
  assert.equal(sameProject({ payload: { root } }, { payload: { root } }), true);
  assert.equal(sameProject({ payload: { root } }, { payload: { root: temp } }), false);
});
test('host shutdown cancels a watch during catalogue lookup without consuming its next event', async t => {
  const { root, temp, handles } = await scope(t);
  const windows = windowServices();
  const started = Promise.withResolvers();
  const gate = Promise.withResolvers();
  pair(windows, 1, {
    catalog(_data, signal) {
      started.resolve(signal);
      return gate.promise;
    },
  });
  t.after(() => windows.close());
  const dir = join(temp, 'watch');
  const app = new Assistant({ luna: {}, dir, device: { remoteSnapshot: windows.snapshot } });
  const space = app.db.pref('current');
  app.setProject(app.db.thread(space), root);
  const job = app.db.create(space, 'watch', '等待更新', 'scheduled', {
    root,
    file: 'readme.md',
    stamp: { signature: '-' },
  });
  app.kick();
  const signal = await started.promise;
  const closing = app.close();
  try {
    await new Promise(resolve => setImmediate(resolve));
    assert.ok(signal.aborted);
  } finally {
    gate.resolve([]);
    await closing;
  }
  assert.equal(app.warning, undefined);
  const reopened = new Assistant({ luna: {}, dir });
  handles.push(reopened);
  assert.equal(reopened.db.job(job.id).state, 'scheduled');
  assert.equal(reopened.db.job(job.id).rev, job.rev);
});
test('a remote project is a bounded local UTF-8 copy, rejects traversal, links, secrets and truncated reads', async t => {
  const { services, root, temp, reads, files } = await scope(t);
  const snapshot = (root, signal, only) => services.snapshot({ root, only }, signal);
  const result = await readSnapshot(root, temp, snapshot);
  assert.deepEqual([...result.files.keys()], ['readme.md', 'docs/build.log']);
  assert.equal(await readFile(join(temp, 'readme.md'), 'utf8'), '今日版本 2.4');
  assert.ok(result.skipped >= 5);
  assert.ok(!reads.some(path => /link|private|\/opt\/x/.test(path)));
  await assert.rejects(() => snapshot(root, undefined, '../x.md'), /普通文本/);
  await assert.rejects(() => snapshot(root, undefined, 'info.md'), /不适合/);
  await assert.rejects(() => snapshot(root, undefined, 'link.md'), /链接/);
  await assert.rejects(() => snapshot(root, AbortSignal.abort()), /abort/i);
  await assert.rejects(
    () => readSnapshot(root, temp, async () => ({ files: [['../del.txt', 'data']] })),
    /范围/,
  );
  files.resolvePath = async () => '/foreign';
  await assert.rejects(() => snapshot(root), /真实项目目录/);
});
test('approved remote watches use only the requested path and detect rewrites, split records and cancellation', async t => {
  const { services, root, reads, data } = await scope(t);
  const file = 'docs/build.log';
  const check = since =>
    watchStamp(root, file, since, true, true, (root, signal, only) =>
      services.snapshot({ root, only }, signal),
    );
  const first = await check();
  data['/opt/code/' + file] += 'BUILD FA';
  const next = await check(first);
  data['/opt/code/' + file] += 'ILED\n';
  const last = await check(next);
  assert.equal(last.build, 'failure');
  const captured = Buffer.from(data['/opt/code/' + file]);
  verifyBuildTrigger(last, captured);
  verifyBuildTrigger(last, Buffer.concat([captured, Buffer.from('More details\n')]));
  assert.throws(() => verifyBuildTrigger(last, Buffer.from('Updated log\n')), /更新/);
  assert.throws(
    () => verifyBuildTrigger(last, Buffer.concat([captured, Buffer.from('Build succeeded\n')])),
    /更新/,
  );
  assert.throws(() => verifyBuildTrigger(last, Buffer.from('changed'.padEnd(captured.length))), /更新/);
  data['/opt/code/' + file] = 'New log\nBuild succeeded\n';
  const done = await check(last);
  assert.equal(done.build, 'success');
  assert.ok(reads.every(path => path === '/opt/code/' + file));
  delete data['/opt/code/' + file];
  assert.equal((await check(done)).signature, '-');
});

test('a selected remote project allows only staged rework and syntax checks, never original tests or a build', async t => {
  const { root } = await scope(t);
  const p = { mode: 'produce', root, approved: true, needsApproval: true, repairLimit: 1 };
  assert.equal(approvedPlan(p).limit, 1);
  assert.equal(approvedPlan({ ...p, verify: 'node-check' }).id, 'node-check');
  for (const verify of ['node-test', 'csharp-build'])
    assert.throws(() => approvedPlan({ ...p, verify }), /远程/);
  assert.throws(() => approvedPlan({ ...p, approved: false }), /确认/);
});
