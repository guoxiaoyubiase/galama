// ZCode's singleton Galama host. Local session requests go through the Window Host.
// This is the only owner of the assistant database, models, workers and timers.
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { refreshPending } from './sessions.mjs';
import { channel } from '../shared/channel.mjs';
import { windowServices } from './window-services.mjs';
import { privateReplies } from './remote.mjs';
import { webClient } from './web-client.mjs';
import { Assistant } from './assistant.mjs';
import { diagnostics } from './feedback.mjs';
import { Luna } from './luna.mjs';
import { Worker } from './zcode.mjs';
import { Native } from './native.mjs';
import { browse } from './browser.mjs';
import { launch } from './actions.mjs';
import { canOpen, selectedText } from './files.mjs';
import { ensure, text } from '../shared/spec.mjs';

const port = process.parentPort;
if (!port) throw Error('ZCode host port is required');
let agent, native, lease, pickController, pickTimer;
const attachments = new Map();
const liveTabs = new Map();
function browserVisibility({ id, show }) {
  if (!agent || agent.closed) return;
  const old = liveTabs.get(id);
  if (!show) {
    if (old) {
      old();
      liveTabs.delete(id);
      refresh();
    }
    return;
  }
  if (old) return;
  const job = agent.db.job(id);
  if (job.kind !== 'session' || job.state !== 'scheduled' || !job.payload.browser || !job.payload.command)
    return;
  const stop = agent.previews.open(job, new AbortController().signal, () =>
    rpc.call('nativeBrowser', { op: 'frame', id }),
  );
  if (stop) {
    liveTabs.set(id, stop);
    refresh();
  }
}
const windows = windowServices(privateReplies(() => agent));
const browserContext = webClient((...args) => rpc.call(...args));
function refresh() {
  if (!agent || agent.closed) return;
  const db = agent.db;
  const busy = !!db.get("SELECT 1 FROM jobs WHERE state IN ('routing','checking','running') LIMIT 1");
  const waiting = !!db.get(
    "SELECT 1 FROM jobs WHERE kind!='turn' AND (state IN ('waiting','attention','interrupted') OR (kind='session' AND state='scheduled' AND json_extract(payload,'$.blocked')=1)) LIMIT 1",
  );
  const unread = !!db.get('SELECT 1 FROM unread LIMIT 1');
  const { mini, desktopPet } = db.settings();
  const operation = agent.control?.snapshot();
  rpc.event('update', {
    busy,
    unread: unread || waiting,
    mini,
    desktopPet,
    petPosition: desktopPet ? db.pref('pet.position') : undefined,
    operator: operation && { token: operation.token, desktop: operation.desktop === true },
  });
}
function inform(space, id) {
  const { db } = agent;
  if (agent.runtime.reading() && db.pref('current') === space) return;
  const job = id && db.get('SELECT kind,state FROM jobs WHERE id=? AND space=?', id, space);
  let type, detail;
  if (job?.kind === 'turn') {
    const row = db.get(
      "SELECT n FROM messages WHERE job=? AND space=? AND role='assistant' ORDER BY n DESC LIMIT 1",
      id,
      space,
    );
    if (row) detail = { space, message: row.n };
    type = 'reply';
  } else if (job) {
    detail = id;
    type = ['waiting', 'attention', 'interrupted'].includes(job.state)
      ? 'decision'
      : job.kind === 'reminder' && job.state === 'done'
        ? 'reminder'
        : 'result';
  }
  rpc.event('notify', { space, detail, type });
}
function cancelPick() {
  clearTimeout(pickTimer);
  pickController?.abort();
  pickController = null;
  lease?.dispose();
  lease = null;
}

async function start({ dir, legacy, resources, exe }) {
  ensure(!agent, '小狐娘已经启动。');
  native = new Native();
  const key = process.env.OPENAI_API_KEY?.trim();
  const luna = new Luna(key, {
      onUsage: usage => {
        if (agent && !agent.closed) agent.db.usage('assistant', usage);
      },
    }),
    worker = new Worker({ dir, key, resources, exe, remoteSnapshot: windows.snapshot });
  const device = {
    native,
    browserContext,
    nativeBrowser(op, id, params) {
      if (op === 'close') browserVisibility({ id, show: false });
      return rpc.call('nativeBrowser', { op, id, ...params });
    },
    catalog: windows.catalog,
    sessions: windows.sessions,
    skills: windows.skills,
    remoteSnapshot: windows.snapshot,
    browse: (...args) => browse(browserContext, ...args),
    pickFolder: startAt => rpc.call('pickFolder', startAt),
    take(id, space) {
      const item = attachments.get(id);
      if (item?.space === space) {
        attachments.delete(id);
        return item.file;
      }
    },
    openWeb: url => rpc.call('openWeb', url),
    launch: (name, signal) => launch(join(resources, 'native', 'launch.exe'), name, signal),
    openFile(path) {
      ensure(canOpen(path), '请另存或预览此文件。');
      return rpc.call('openFile', path);
    },
    reveal: path => rpc.call('reveal', path),
    exportFile: (file, bytes) =>
      rpc.call('exportFile', { file: { path: file.path, title: file.title }, bytes }),
  };
  agent = new Assistant({ dir, legacy, luna, worker, device, update: refresh, notify: inform });
  await agent.runtime.open();
  agent.start();
  refresh();
  return { runtime: 'galama', version: 1 };
}
async function act(input) {
  const a = input.action;
  const { db } = agent;
  if (a === 'checkpoints' && ['reset', 'restore'].includes(input.op)) cancelPick();
  if (a === 'snapshot')
    return {
      ...agent.snapshot(input.space, input.count, input.mini, input.cursor, input.fileCount, input.pastCount),
      panelVisible: db.pref('panelVisible') !== false,
    };
  if (a === 'panel') {
    db.pref('panelVisible', !!input.visible);
    return;
  }
  if (a === 'diagnostics') return diagnostics(db, input.space, input.version);
  if (a === 'copy') {
    const message = db.get('SELECT body FROM messages WHERE space=? AND n=?', input.space, input.n);
    ensure(message, '找不到对应消息。');
    return message.body;
  }
  if (a === 'cancelPick') {
    cancelPick();
    return;
  }
  if (a === 'pick') {
    cancelPick();
    const controller = (pickController = new AbortController());
    const picked = await native.pick(controller.signal, delay => rpc.event('pick', delay));
    if (controller.signal.aborted) {
      picked.dispose();
      return;
    }
    lease = picked;
    lease.id = randomUUID();
    pickTimer = setTimeout(cancelPick, 120000);
    return { id: lease.id, ...lease.target };
  }
  if (a === 'perform') {
    ensure(lease && input.id === lease.id && input.confirm === true, '选取已过期，请重新选取。');
    const selected = lease;
    lease = null;
    clearTimeout(pickTimer);
    const kind = selected.target.kind;
    try {
      await selected.perform(
        kind,
        kind === 'fill' ? text(input.body, 2000, '待填文字') : selected.target.name,
      );
      agent.db.say(
        agent.db.pref('current'),
        'assistant',
        kind === 'fill' ? '已填写选中的文本框，回读一致。' : '已调用选中的按钮，请核对窗口里的结果。',
      );
      refresh();
    } finally {
      selected.dispose();
    }
    return;
  }
  return agent.act(input);
}

const rpc = channel(data => port.postMessage(data), {
  start,
  act,
  browserVisibility,
  petPosition({ x, y, id, u, v }) {
    ensure(
      [x, y].every(n => Number.isSafeInteger(n) && Math.abs(n) < 100000),
      '位置无效。',
    );
    const relative = Number.isSafeInteger(id) && [u, v].every(n => Number.isFinite(n) && n >= 0 && n <= 1);
    agent.db.pref('pet.position', { x, y, ...(relative ? { id, u, v } : {}) });
  },
  stopControl(token) {
    const active = agent.control?.snapshot();
    ensure(active && active.token === token, '这次操作已经结束。');
    const job = agent.db.job(active.id);
    ensure(job.kind === 'computer' && job.state === 'running', '这次操作已经结束。');
    agent.stop(job);
    agent.signal();
  },
  checkAutomation: () => native.check(),
  async send({ input, file }) {
    if (file) attachments.set(input.attachment, { space: input.space, file });
    try {
      const id = await agent.act(input);
      const n = agent.db.job(id).payload.n;
      return {
        id,
        n,
        saved: !!(file && agent.db.get('SELECT 1 FROM assets WHERE space=? AND n=?', input.space, n)),
      };
    } finally {
      attachments.delete(input.attachment);
    }
  },
  selected: path => selectedText(path, native),
  extract: ({ name, bytes }) => native.document(name, bytes),
  visibility(active) {
    const returned = active && !agent.runtime.reading();
    agent.runtime.visibility(!!active, agent.db.pref('current'));
    if (returned) refreshPending(agent);
    refresh();
  },
  async close() {
    cancelPick();
    windows.close();
    await Promise.allSettled([agent?.close(), native?.dispose()]);
  },
});
port.on('message', ({ data, ports }) => {
  if (data?.type === 'galama:window') windows.attach(data.id, ports[0]);
  else rpc.receive(data);
});
