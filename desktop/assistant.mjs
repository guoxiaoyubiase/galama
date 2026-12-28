// The only public caller is the local, sandboxed desktop window. No chat session APIs.
import { poses, scheduled } from './shared.mjs';
import { basename } from 'node:path';
import { ensure, safeError, text } from './lib/spec.js';
import { quiet, address } from './lib/policy.js';
import { Store, sensitive, defaults } from './store.mjs';
import { applyFile, folder, inside, verifiedFile, previewFile } from './files.mjs';
import { admit } from './queue.mjs';
import { follow } from './follow.mjs';
import { submit, resolveReference, confirmChange, route } from './turns.mjs';
import { execute } from './execute.mjs';

const active = new Set(['running', 'routing', 'checking']);

const fileAction = new Set(['openFile', 'reveal', 'apply', 'preview', 'export']);
const view = job => ({
  id: job.id,
  space: job.space,
  title: job.title,
  kind: job.kind,
  state: job.state,
  rev: job.rev,
  ts: job.ts,
  updated: job.updated,
  note: job.note,
  at: job.payload.at,
  repeat: job.payload.repeat,
  file: job.payload.file,
  hasProject: !!job.payload.root,
  format: job.payload.format,
  ongoing: job.payload.ongoing,
  explain: job.payload.explain,
  target:
    job.state === 'waiting'
      ? job.payload.url || job.payload.question || job.payload.prompt || job.payload.content || job.payload.file
      : undefined,
});
const viewFile = f => {
  const m = JSON.parse(f.meta);
  return {
    id: f.id,
    space: f.space,
    job: f.job,
    title: f.title,
    size: f.size,
    ts: f.ts,
    applied: !!m.applied,
    canApply: !!(m.project && m.changed && !m.applied),
    format: m.format,
    imported: !!m.imported,
    snippet: m.preview?.slice(0, 720),
  };
};

export class Assistant {
  constructor({ dir, legacy, luna, worker, device, now = Date.now, update = () => {}, notify = () => {} }) {
    this.db = new Store(dir, { legacy, now });
    this.luna = luna;
    this.worker = worker;
    this.device = device;
    this.now = now;
    this.update = update;
    this.notify = notify;
    this.inflight = new Map();
    this.uploads = new Map();
    this.ticking = false;
    this.closed = false;
    this.compacting = new Set();
    this.pending = new Set();
    this.references = new Map();
    this.nextWatch = 0;
  }
  start() {
    this.timer = setInterval(() => this.kick(), 2000);
    this.timer.unref?.();
    this.kick();
  }
  run(promise) {
    this.pending.add(promise);
    promise.finally(() => this.pending.delete(promise)).catch(() => {});
  }
  kick() {
    if (!this.closed)
      this.run(
        this.tick().catch(e => {
          this.warning = safeError(e);
          this.signal();
        }),
      );
  }
  signal() {
    if (!this.closed) this.update();
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const c of this.inflight.values()) c.abort();
    await Promise.allSettled(this.pending);
    this.db.close();
  }
  alert(job) {
    const s = this.db.settings();
    this.signal();
    if (!this.closed && s.notify && !quiet(s, this.now())) this.notify(job?.space, job?.id);
  }
  snapshot(id, count = 90, mini = false) {
    const db = this.db;
    const space = db.thread(id || db.pref('current'));
    const work = db
      .jobs(
        "kind!='turn' AND state IN ('queued','running','waiting','checking','scheduled','paused','attention','interrupted')",
      )
      .map(view);
    const recent = db
      .all("SELECT id FROM jobs WHERE kind!='turn' ORDER BY updated DESC,rowid DESC LIMIT 90")
      .map(({ id }) => view(db.job(id)));
    const messages = mini ? [] : db.history(space.id, Math.min(Number(count) || 90, 400));
    const shown = new Map([...work, ...recent].map(j => [j.id, j]));
    for (const m of messages)
      if (m.job && !shown.has(m.job)) {
        const j = db.job(m.job);
        if (j.kind !== 'turn' || ['stopped', 'failed', 'interrupted'].includes(j.state))
          shown.set(j.id, view(j));
      }
    const files = mini
      ? []
      : db.all('SELECT * FROM files WHERE space=? ORDER BY ts DESC LIMIT 200', space.id).map(viewFile);
    const typing = db.all(
      "SELECT id,space,state,rev FROM jobs WHERE kind='turn' AND state IN ('queued','routing') ORDER BY ts",
    );
    const spaces = db.all(
      'SELECT id,title,(SELECT count(*) FROM unread u WHERE u.space=spaces.id) AS unread FROM spaces ORDER BY created',
    );
    const reference = this.references.get(space.id);
    if (reference && reference.epoch !== db.pref('epoch')) this.references.delete(space.id);
    const settings = db.settings();
    return {
      space: { ...space, root: space.root ? basename(space.root) : '' },
      spaces,
      messages,
      files,
      typing,
      jobs: [...shown.values()].sort((a, b) => b.updated - a.updated),
      settings,
      memories: mini ? [] : db.memories(space.id),
      reference: this.references.get(space.id),
      notices: mini ? db.inbox() : [],
      unread: spaces.reduce((n, s) => n + s.unread, 0),
      modelReady: this.luna.ready,
      warning: this.warning || (db.pref('migrationWarning') ? '旧版记录未能全部导入，原文件已保留。' : ''),
    };
  }
  detail(id) {
    const db = this.db,
      job = db.job(id),
      p = job.payload;
    return {
      ...view(job),
      goal: p.prompt || p.question || p.content || p.url || p.file,
      project: p.root,
      changes: p.changes,
      history: db.all('SELECT state,label,ts FROM events WHERE job=? ORDER BY n', id),
      files: db.all('SELECT * FROM files WHERE job=?', id).map(viewFile),
      checks: p.checks,
      results: p.results,
      review: p.review,
      use: p.use,
    };
  }
  settings(changes) {
    const s = this.db.settings();
    for (const [name, value] of Object.entries(changes)) {
      ensure(Object.hasOwn(defaults, name) && typeof defaults[name] === typeof value, '设置项无效。');
      if (name === 'instructions')
        ensure(value.length <= 1400 && !sensitive(value), '偏好仅可填写 1400 字以内的普通文字。');
      if (name === 'theme') ensure(['dark', 'light', 'system'].includes(value), '主题无效。');
      if (name === 'pose') ensure(Object.hasOwn(poses, value), '形象无效。');
      if (name === 'watchInterval') ensure([5, 15, 30, 60].includes(value), '间隔无效。');
      if (name === 'quietStart' || name === 'quietEnd')
        ensure(!value || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value), '时间无效。');
      s[name] = value;
    }
    ensure(
      !!s.quietStart === !!s.quietEnd && (!s.quietStart || s.quietStart !== s.quietEnd),
      '请填写不同的起止时间。',
    );
    if (changes.memory === false) this.db.boundary('');
    this.db.pref('settings', s);
  }
  setProject(space, root) {
    const db = this.db;
    if (space.root === root) return;
    db.tx(() => {
      if (space.root) {
        for (const j of db.jobs(
          "space=? AND kind IN ('assignment','watch','digest') AND state IN ('running','checking','scheduled','paused','queued','waiting')",
          space.id,
        )) {
          if (j.payload.root) this.stop(j);
        }
        this.references.delete(space.id);
        db.boundary(space.id);
      }
      db.run('UPDATE spaces SET root=? WHERE id=?', root, space.id);
      db.say(
        space.id,
        'system',
        root ? '已关联 ' + basename(root) + '，项目任务将在副本里工作。' : '已断开项目，停止对应的后台工作。',
      );
    });
  }
  async act(a) {
    ensure(!this.closed && a && typeof a.action === 'string', '请求无效。');
    const db = this.db,
      space = db.thread(a.space || db.pref('current'));
    let value;
    switch (a.action) {
      case 'snapshot':
        return this.snapshot(a.space, a.count);
      case 'find': {
        const q = text(a.query, 120, '搜索词').toLowerCase();
        const found = db.all(
          'SELECT m.n,s.title,s.id,m.body FROM messages m JOIN spaces s ON s.id=m.space WHERE instr(lower(m.body),?)>0 ORDER BY m.n DESC LIMIT 50',
          q,
        );
        return [
          ...db.all('SELECT id,title FROM spaces WHERE instr(lower(title),?)>0 LIMIT 20', q),
          ...found.map(({ body, ...m }) => {
            const i = Math.max(0, body.toLowerCase().indexOf(q) - 10);
            return {
              ...m,
              preview: body.slice(i, i + 90),
              depth: db.get('SELECT count(*) AS n FROM messages WHERE space=? AND n>=?', m.id, m.n).n,
            };
          }),
        ];
      }
      case 'detail':
        return this.detail(a.id);
      case 'reference': {
        if (!a.job && !a.message) {
          this.references.delete(space.id);
          break;
        }
        const ref = resolveReference(this, space, a);
        this.references.set(space.id, { ...ref, epoch: db.pref('epoch') });
        db.pref('current', space.id);
        break;
      }
      case 'settings':
        this.settings(a.values);
        break;
      case 'create':
        value = db.space(a.title);
        db.pref('current', value);
        break;
      case 'switch':
        db.thread(a.id);
        db.pref('current', a.id);
        break;
      case 'rename':
        db.run('UPDATE spaces SET title=? WHERE id=?', text(a.title, 60, '对话名称'), space.id);
        break;
      case 'reset':
        db.boundary(space.id);
        db.say(space.id, 'system', '新一段对话已开始。已保存的记忆仍可使用。');
        break;
      case 'connect': {
        const root = await this.device.pickFolder(a.startAt);
        if (!root) return;
        const real = await folder(root);
        ensure(!inside(real, db.dir) && !inside(db.dir, real) && real !== db.dir, '请选取独立的项目目录。');
        this.setProject(db.thread(space.id), real);
        break;
      }
      case 'disconnect':
        this.setProject(space, null);
        break;
      case 'attach':
        return this.device.attach(space.id);
      case 'memorize':
        db.memorize(a.personal ? '' : space.id, a.fact);
        break;
      case 'editMemory':
        db.updateMemory(a.id, text(a.fact, 280, '记忆'));
        break;
      case 'forget':
        db.updateMemory(a.id);
        break;
      case 'send':
        value = submit(this, space, a);
        break;
      case 'stop':
      case 'continue':
      case 'approve':
      case 'snooze':
      case 'pause':
      case 'retry':
      case 'dismiss': {
        const job = db.job(a.id);
        ensure(job.rev === a.rev, '这一项已有变化，请刷新后再操作。');
        if (a.action === 'dismiss') {
          ensure(['attention', 'interrupted'].includes(job.state), '此项已处理。');
          db.change(job, 'archived', '已查看并归档，保留交付和原始记录。');
        } else if (a.action === 'stop') this.stop(job);
        else if (a.action === 'retry') {
          ensure(
            ['failed', 'interrupted', 'stopped'].includes(job.state) && job.kind !== 'legacy',
            '这项工作无法重试。',
          );
          if (job.kind === 'turn') {
            const m = db.get('SELECT body FROM messages WHERE n=?', job.payload.n);
            ensure(m && !job.payload.attachment, '请重新添加附件后发送。');
            value = submit(this, db.thread(job.space), { goal: m.body, reference: job.payload.reference });
          } else {
            const payload = { ...job.payload };
            ensure(!payload.root || payload.root === db.thread(job.space).root, '项目已变更，请重新描述任务。');
            delete payload.results;
            delete payload.review;
            const confirm =
              payload.needsApproval ||
              payload.approved ||
              db.settings().review ||
              ['manage', 'forget', 'browse', 'schedule', 'search', 'link', 'digest'].includes(job.kind) ||
              (job.kind === 'watch' && payload.explain);
            delete payload.approved;
            const note = confirm ? '请重新确认本次操作。' : '已安排重试。';
            const again = db.create(
              job.space,
              job.kind,
              job.title,
              confirm ? 'waiting' : 'queued',
              payload,
              note,
            );
            db.say(job.space, 'assistant', note, again.id, { private: job.kind === 'forget' });
          }
        } else if (a.action === 'approve') {
          ensure(job.state === 'waiting', '这一步已处理。');
          ensure(!job.payload.root || job.payload.root === db.thread(job.space).root, '项目已变更。');
          if (['reminder', 'schedule'].includes(job.kind))
            ensure(job.payload.at > this.now(), '预定时间已过，请重新指定。');
          if (['manage', 'forget'].includes(job.kind)) {
            confirmChange(this, job);
            break;
          }
          db.change(job, 'queued', '已经确认，准备执行', { ...job.payload, approved: true });
        } else if (a.action === 'snooze') {
          ensure(job.kind === 'reminder' && ['done', 'scheduled'].includes(job.state), '提醒已变化。');
          const later = db.create(
            job.space,
            'reminder',
            job.title,
            'scheduled',
            { repeat: 'once', at: this.now() + 900000 },
            '15 分钟后提醒',
          );
          db.say(job.space, 'assistant', '15 分钟后再提醒你。', later.id);
          if (job.state === 'scheduled' && job.payload.repeat === 'once') this.stop(job);
        } else {
          ensure(scheduled(job), '当前不能暂停或继续该项。');
          db.change(
            job,
            a.action === 'pause' ? 'paused' : 'scheduled',
            a.action === 'pause' ? '已暂停' : '继续跟进',
          );
        }
        break;
      }
      case 'link': {
        const m = db.get('SELECT extra FROM messages WHERE n=? AND space=?', a.n, space.id);
        const item = m && JSON.parse(m.extra).links?.[a.index];
        ensure(item?.url, '来源链接已失效。');
        await this.device.openWeb(address(item.url));
        return;
      }
      default: {
        ensure(fileAction.has(a.action), '未知操作。');
        const f = db.get('SELECT * FROM files WHERE id=?', a.id);
        ensure(f, '没有找到这个文件。');
        if (a.action === 'preview') return { ...viewFile(f), ...(await previewFile(f)) };
        if (a.action === 'apply') {
          ensure(a.confirm === true && !this.applying, '请先确认本次写回。');
          this.applying = true;
          try {
            const meta = await applyFile(db.dir, f, db.thread(f.space).root);
            db.tx(() => {
              db.run('UPDATE files SET meta=? WHERE id=?', JSON.stringify(meta), f.id);
              db.say(
                f.space,
                'assistant',
                '已写回并核对 ' + meta.relative + '。' + (meta.backup ? '原版已单独备份。' : ''),
              );
            });
          } finally {
            this.applying = false;
          }
        } else {
          const content = await verifiedFile(f);
          if (a.action === 'export') return this.device.exportFile(f, content);
          if (a.action === 'reveal') return this.device.reveal(f.path);
          return this.device.openFile(f.path);
        }
      }
    }
    this.signal();
    this.kick();
    return value;
  }
  stop(job) {
    ensure(
      ['queued', 'waiting', 'running', 'routing', 'checking', 'scheduled', 'paused'].includes(job.state),
      '当前任务已经结束。',
    );
    this.db.finish(job, 'stopped', '已停止。已交付的文件会保留。');
    this.uploads.delete(job.id);
    this.inflight.get(job.id)?.abort();
  }
  launch(job) {
    const controller = new AbortController();
    this.inflight.set(job.id, controller);
    controller.job = job;
    const run = job.kind === 'turn' ? route : execute;
    this.run(
      run(this, job, controller.signal)
        .catch(e => {
          if (this.closed || controller.signal.aborted) return;
          const j = this.db.job(job.id);
          if (!active.has(j.state)) return;
          const msg = safeError(e);
          this.db.finish(j, 'failed', msg);
          this.alert(j);
        })
        .finally(() => {
          this.uploads.delete(job.id);
          this.inflight.delete(job.id);
          this.signal();
          this.kick();
        }),
    );
  }
  async tick() {
    if (this.closed) return;
    if (this.ticking) {
      this.again = true;
      return;
    }
    this.ticking = true;
    try {
      const db = this.db,
        s = db.settings();
      const ready = db.jobs("state='queued'");
      const running = [...this.inflight.values()].map(c => c.job).filter(Boolean);
      const accepted = admit(ready, running, s.pause);
      for (const j of accepted) {
        const front = j.kind === 'turn';
        const job = db.change(j, front ? 'routing' : 'running', front ? '正在理解你的消息' : '已经开始处理');
        this.launch(job);
      }
      if (accepted.length) this.signal();
      if (!s.pause && s.proactive && this.now() >= this.nextWatch) {
        this.nextWatch = this.now() + 2000;
        await follow(this);
      }
    } finally {
      this.ticking = false;
      if (this.again) {
        this.again = false;
        this.kick();
      }
    }
  }
}
