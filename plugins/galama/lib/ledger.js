import { lstat, mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { randomInt, randomUUID } from 'node:crypto';
import { plannerRole, ensure } from './spec.js';
import { poses, Portraits } from './portraits.js';
import { activity, initActivity, reasons } from './activity.js';

export const busy = job => ['sending', 'running', 'attention', 'unknown', 'stopping'].includes(job.status);
export const reviewable = job => ['review', 'passed', 'changes'].includes(job.status);

export function newTopic(title) {
  return { id: randomUUID(), title, memory: '', messages: [], created: Date.now() };
}

export function emptyBrain() {
  return { id: 'brain', status: 'idle', updated: Date.now() };
}

export function emptyWriter() {
  return { ...emptyBrain(), id: 'writer' };
}

function fresh() {
  return {
    format: 1,
    settings: { parallel: 2, paused: false, model: '', monitor: false, notify: true, portrait: 'auto' },
    topics: [newTopic('收件箱')], tasks: [], brain: emptyBrain(),
  };
}

async function atomic(file, data) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  const stream = await open(tmp, 'wx', 0o600);
  try {
    try {
      await stream.writeFile(data, 'utf8');
      await stream.sync();
    } finally {
      await stream.close();
    }
    await rename(tmp, file);
  } catch (e) {
    await unlink(tmp).catch(() => {});
    throw e;
  }
}

export function counts(state) {
  const jobs = [state.brain, state.writer, ...state.tasks].filter(Boolean);
  const count = (...statuses) => jobs.filter(job => statuses.includes(job.status)).length;
  return {
    active: count('sending', 'running', 'stopping'),
    waiting: count('queued'),
    attention: count('attention', 'unknown'),
    review: count('review', 'passed', 'changes'),
    accepted: count('accepted'),
    failed: count('failed'),
    drafts: count('draft'),
  };
}

export class Ledger {
  constructor(dir) {
    this.dir = dir;
    this.portraits = new Portraits();
    this.file = join(dir, 'galama.json');
    this.monitor = join(dir, 'status.txt');
    this.request = join(dir, 'panel-request.txt');
    this.ticket = randomInt(1000000000, 2147483647);
    this.state = null;
    this.failure = null;
    this.stamp = randomUUID();
  }

  async load() {
    await mkdir(this.dir, { recursive: true });
    let data;
    try {
      data = JSON.parse(await readFile(this.file, 'utf8'));
    } catch (err) {
      if (err.code !== 'ENOENT') throw err; // Never replace a damaged ledger with a blank one.
      data = fresh();
    }
    ensure(data?.format === 1 && data.settings && Array.isArray(data.tasks) && data.topics?.length &&
      data.brain?.id === 'brain', '不支持的小狐娘数据文件，已停止派发');
    this.state = data;
    initActivity(data);
    data.writer ??= emptyWriter();
    data.documents ??= [];
    ensure(data.writer.id === 'writer' && Array.isArray(data.documents) && data.documents.length <= 12,
      '不支持的电脑操作记录格式');
    if (!poses.includes(data.settings.portrait)) data.settings.portrait = 'auto';
    for (const job of [data.brain, data.writer, ...data.tasks]) {
      if (job.status === 'sending') {
        job.status = 'unknown';
        job.note = '发送时宿主已退出。请先检查 ZCode 会话，不会自动重发。';
      }
    }
    await this.commit();
  }

  async prepareWorkspace() {
    // Jarvis §18.3: omit project on createSession and keep any edits to AGENTS.md.
    const dir = join(this.dir, 'workspace');
    await mkdir(dir, { recursive: true });
    await writeFile(join(dir, 'AGENTS.md'), plannerRole + '\n', { flag: 'wx', mode: 0o600 })
      .catch(err => { if (err.code !== 'EEXIST') throw err; });
  }

  async commit() {
    if (this.failure) throw this.failure;
    const data = JSON.stringify(this.state);
    try {
      await atomic(this.file, data);
      this.last = data;
      this.stamp = randomUUID();
    } catch (err) {
      if (this.last) this.state = JSON.parse(this.last);
      this.failure = err; // Fail closed until restart, including after uncertain writes.
      throw err;
    }
  }

  async panelRequest() {
    if (!this.state.settings.monitor) return;
    let info;
    try { info = await lstat(this.request); } catch { return; }
    if (!info.isFile() || info.isSymbolicLink() || info.nlink !== 1 || info.size > 64) return;
    const raw = await readFile(this.request, 'utf8');
    const parts = /^GALAMA2\|(\d{10})\|([12])$/.exec(raw);
    if (!parts) return;
    await unlink(this.request);
    if (parts[1] !== String(this.ticket) || Math.abs(Date.now() - info.mtimeMs) > 30000) return;
    this.ticket = randomInt(1000000000, 2147483647);
    return parts[2] === '1' ? 'activity' : 'desk';
  }

  async publishMonitor(access, computer) {
    if (!this.state.settings.monitor) {
      await unlink(this.monitor).catch(e => { if (e.code !== 'ENOENT') throw e; });
      return;
    }
    const n = counts(this.state);
    const feed = activity(this.state, access, Date.now(), computer);
    const line = ['GALAMA2', Date.now(), n.active, n.waiting, n.attention, n.review,
      n.accepted, n.failed, Number(this.state.settings.paused),
      poses.indexOf(this.portraits.current(this.state)), feed.active.length,
      reasons.indexOf(feed.active[0]?.reason) + 1, this.ticket].join('|');
    await atomic(this.monitor, line + '\n');
  }
}
