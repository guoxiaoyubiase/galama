// One writer (the desktop main process). UI notifications only follow a commit.
import { DatabaseSync } from 'node:sqlite';
import { randomUUID as uid, createHash } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync, copyFileSync, constants, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { ensure, text } from './lib/spec.js';

export const defaults = Object.freeze({
  memory: true,
  proactive: true,
  notify: true,
  pose: 'auto',
  theme: 'system',
  mini: false,
  pause: false,
  quietStart: '',
  quietEnd: '',
  review: false,
  instructions: '',
  watchInterval: 15,
});
export const digest = b => createHash('sha256').update(b).digest('hex');
export const sensitive = s =>
  /(?:\bsk-[\w-]{12,}|BEGIN [A-Z ]*PRIVATE KEY|(?:password|令牌|口令|密码|密钥|验证码|token|api[_-]?key|secret|bearer)\s*(?:[=:：为是]|\s+[a-z\d]{7,})|(?:^|[^\w/])\d{4}([ -]?\d{4}){3}(?!\d))/iu.test(
    s,
  );
export const parse = s => JSON.parse(s);
const enc = s => JSON.stringify(s);
const schema = [
  'CREATE TABLE IF NOT EXISTS prefs (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS spaces (id TEXT PRIMARY KEY, title TEXT, root TEXT, summary TEXT, cursor INTEGER, since INTEGER, created INTEGER)',
  'CREATE TABLE IF NOT EXISTS messages (n INTEGER PRIMARY KEY AUTOINCREMENT, space TEXT, role TEXT, body TEXT, ts INTEGER, job TEXT, extra TEXT)',
  'CREATE INDEX IF NOT EXISTS messages_thread ON messages(space,n)',
  'CREATE TABLE IF NOT EXISTS unread (n INTEGER PRIMARY KEY, space TEXT NOT NULL)',
  'CREATE UNIQUE INDEX IF NOT EXISTS message_delivery ON messages(job) WHERE job IS NOT NULL',
  'CREATE TABLE IF NOT EXISTS memory (id TEXT PRIMARY KEY, space TEXT, fact TEXT, origin INTEGER, ts INTEGER, UNIQUE(space,fact))',
  'CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, space TEXT, kind TEXT, title TEXT, state TEXT, note TEXT, payload TEXT, ts INTEGER, updated INTEGER, rev INTEGER)',
  'CREATE INDEX IF NOT EXISTS jobs_active ON jobs(state,updated)',
  'CREATE TABLE IF NOT EXISTS events (n INTEGER PRIMARY KEY, job TEXT, state TEXT, label TEXT, ts INTEGER)',
  'CREATE INDEX IF NOT EXISTS job_history ON events(job,n)',
  'CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, job TEXT, space TEXT, title TEXT, path TEXT, size INTEGER, digest TEXT, meta TEXT, ts INTEGER)',
];
export class Store {
  constructor(dir, { legacy, now = Date.now } = {}) {
    this.dir = dir;
    this.now = now;
    mkdirSync(dir, { recursive: true });
    const db = (this.db = new DatabaseSync(join(dir, 'galama.db')));
    db.exec(
      'PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;',
    );
    const version = db.prepare('PRAGMA user_version').get().user_version;
    ensure(version <= 2, '需要新版小狐娘才能打开数据。');
    this.tx(() => {
      for (const sql of schema) db.exec(sql);
      if (!this.get('SELECT 1 FROM spaces')) {
        const id = this.space('小狐娘');
        this.pref('current', id);
        if (legacy) this.importLegacy(legacy);
      } else if (version < 2 && this.pref('migrated')) {
        // Early Desktop builds imported into the only conversation. Separate
        // archives only if no user-created content or new work would move.
        const current = this.pref('current');
        if (
          this.get('SELECT count(*) AS n FROM spaces').n === 1 &&
          this.get(
            "SELECT 1 FROM spaces WHERE id=? AND title='小狐娘' AND root IS NULL AND summary=''",
            current,
          ) &&
          !this.get("SELECT 1 FROM messages WHERE coalesce(json_extract(extra,'$.imported'),0)<>1") &&
          !this.get("SELECT 1 FROM files WHERE coalesce(json_extract(meta,'$.imported'),0)<>1") &&
          !this.get("SELECT 1 FROM jobs WHERE kind!='legacy'") &&
          !this.get('SELECT 1 FROM memory')
        ) {
          this.run("UPDATE spaces SET title='旧版记录' WHERE id=?", current);
          this.pref('current', this.space('小狐娘'));
        }
      }
      db.exec('PRAGMA user_version=2');
      for (const j of this.jobs("state IN ('running','routing','checking','applying','stopping')")) {
        this.finish(j, 'interrupted', '上一次运行被中断。请核对已有文件，没有自动重发。');
      }
    });
  }
  all(sql, ...args) {
    return this.db.prepare(sql).all(...args);
  }
  get(sql, ...args) {
    return this.db.prepare(sql).get(...args);
  }
  run(sql, ...args) {
    return this.db.prepare(sql).run(...args);
  }
  tx(fn) {
    if (this.nested) return fn();
    this.db.exec('BEGIN IMMEDIATE');
    this.nested = true;
    try {
      const result = fn();
      ensure(!result?.then, '写入事务必须同步完成');
      this.db.exec('COMMIT');
      return result;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    } finally {
      this.nested = false;
    }
  }
  pref(key, value) {
    if (value !== undefined) this.run('INSERT OR REPLACE INTO prefs VALUES(?,?)', key, enc(value));
    return parse(this.get('SELECT v FROM prefs WHERE k=?', key)?.v ?? 'null');
  }
  settings() {
    return { ...defaults, ...this.pref('settings') };
  }
  space(title) {
    const id = uid();
    this.run("INSERT INTO spaces VALUES(?,?,NULL,'',0,0,?)", id, text(title, 60, '对话名称'), this.now());
    return id;
  }
  thread(id) {
    const row = this.get('SELECT * FROM spaces WHERE id=?', id);
    ensure(row, '没有找到这段对话。');
    return row;
  }
  last(space) {
    return this.get('SELECT coalesce(max(n),0) AS x FROM messages WHERE space=?', space).x;
  }
  say(space, role, body, job = null, meta = {}, ts = this.now()) {
    const n = this.run(
      'INSERT INTO messages(space,role,body,ts,job,extra) VALUES(?,?,?,?,?,?)',
      space,
      role,
      body,
      ts,
      job,
      enc(meta),
    ).lastInsertRowid;
    if (
      role === 'assistant' &&
      !meta.imported &&
      (!job ||
        !this.get("SELECT 1 FROM jobs WHERE id=? AND state IN ('queued','running','checking','routing')", job))
    ) {
      this.run('INSERT OR IGNORE INTO unread VALUES(?,?)', n, space);
    }
    return n;
  }
  markRead(space) {
    this.run('DELETE FROM unread WHERE space=?', space);
  }
  inbox() {
    return this.all(
      'SELECT u.space,m.n,m.ts,m.job,m.body,m.extra,s.title FROM unread u JOIN messages m ON m.n=u.n JOIN spaces s ON s.id=u.space ORDER BY m.ts DESC,u.n DESC LIMIT 20',
    ).map(m => ({
      space: m.space,
      n: m.n,
      when: m.ts,
      job: m.job || parse(m.extra).related,
      title: m.title,
      body: m.body.slice(0, 150),
    }));
  }
  history(id, count = 80, before = Number.MAX_SAFE_INTEGER) {
    return this.all('SELECT * FROM messages WHERE space=? AND n<? ORDER BY n DESC LIMIT ?', id, before, count)
      .reverse()
      .map(r => ({ ...r, extra: parse(r.extra) }));
  }
  memories(id) {
    return this.all("SELECT * FROM memory WHERE space='' OR space=? ORDER BY ts DESC, rowid DESC", id);
  }
  // A forgotten fact must not come back through the previous history, compaction or a late model response.
  boundary(id) {
    this.run(
      "UPDATE spaces SET since=coalesce((SELECT max(n) FROM messages WHERE space=spaces.id),0), cursor=0, summary='' WHERE id=? OR ?=''",
      id,
      id,
    );
    this.pref('epoch', (this.pref('epoch') || 0) + 1);
  }
  memorize(space, fact, origin = null) {
    const clean = text(fact, 280, '记忆');
    ensure(!sensitive(clean), '不要把密码、密钥或验证码放入记忆。');
    ensure(
      this.get('SELECT count(*) AS c FROM memory WHERE space=?', space).c < 80,
      '记忆已满，请先整理旧记录。',
    );
    return this.run('INSERT OR IGNORE INTO memory VALUES(?,?,?,?,?)', uid(), space, clean, origin, this.now())
      .changes;
  }
  remember(space, source, proposals, epoch) {
    if (!this.settings().memory || epoch !== this.pref('epoch')) return 0;
    const row = this.get("SELECT body FROM messages WHERE n=? AND role='user' AND space=?", source, space);
    if (!row || sensitive(row.body) || /别记|不要记|忘掉|忘记|删掉这条记忆/.test(row.body)) return 0;
    let added = 0;
    for (const { fact, scope, quote } of proposals) {
      if (
        typeof quote !== 'string' ||
        quote.trim().length < 2 ||
        !row.body.includes(quote) ||
        typeof fact !== 'string' ||
        !fact.trim() ||
        fact.length > 280 ||
        sensitive(fact)
      )
        continue;
      const personal =
        scope === 'personal' &&
        /我|习惯|喜欢|偏好|记住|以后|下次|always|my |prefer|remember/i.test(quote + row.body);
      try {
        added += this.memorize(personal ? '' : space, fact, source);
      } catch (e) {
        if (e.name !== 'Error' || !e.message.includes('记忆已满')) throw e;
      }
    }
    return added;
  }
  updateMemory(id, replacement) {
    this.tx(() => {
      const row = this.get('SELECT * FROM memory WHERE id=?', id);
      ensure(row, '这条记忆已移除。');
      this.run('DELETE FROM memory WHERE id=?', id);
      if (replacement) this.memorize(row.space, replacement);
      this.boundary(row.space);
    });
  }
  activities(space) {
    const row = this.thread(space);
    return this.all(
      "SELECT id,title,kind,state,note,rev FROM jobs WHERE space=? AND kind NOT IN ('turn','forget','manage','legacy','digest') AND (state IN ('running','queued','waiting','scheduled','paused','checking') OR ts>?) ORDER BY state IN ('running','queued','waiting','scheduled','paused','checking') DESC,updated DESC,rowid DESC LIMIT 24",
      space,
      this.get('SELECT ts FROM messages WHERE n=?', row.since)?.ts || 0,
    );
  }
  context(space, before, activities = this.activities(space)) {
    const row = this.thread(space),
      settings = this.settings();
    const records = this.history(space, 18, before).filter(
      m => m.n > Math.max(row.since, row.cursor) && !m.extra.private,
    );
    return {
      conversation: row.title,
      projectConnected: !!row.root,
      preferences: settings.instructions,
      memoryEnabled: settings.memory,
      memory: settings.memory
        ? this.memories(space)
            .slice(0, 40)
            .map(m => m.fact)
        : [],
      earlier: settings.memory ? row.summary : '',
      recent: records.map(m => ({ who: m.role, text: m.body.slice(0, 1250) })),
      activity: activities.map(({ id, title, kind, state, note }, i) => {
        const p = this.job(id).payload;
        return {
          item: i + 1,
          title,
          kind,
          state,
          note: note.slice(0, 360),
          repeat: p.repeat,
          at: p.at ? new Date(p.at).toString() : undefined,
        };
      }),
    };
  }
  job(id) {
    const job = this.get('SELECT * FROM jobs WHERE id=?', id);
    ensure(job, '找不到对应的任务。');
    job.payload = parse(job.payload);
    return job;
  }
  jobs(where, ...args) {
    return this.all('SELECT * FROM jobs WHERE ' + where + ' ORDER BY ts,rowid', ...args).map(r => ({
      ...r,
      payload: parse(r.payload),
    }));
  }
  create(space, kind, title, state, payload = {}, note = '') {
    const id = uid(),
      at = this.now();
    this.run(
      'INSERT INTO jobs VALUES(?,?,?,?,?,?,?,?,?,?)',
      id,
      space,
      kind,
      title,
      state,
      note,
      enc(payload),
      at,
      at,
      1,
    );
    this.run('INSERT INTO events(job,state,label,ts) VALUES(?,?,?,?)', id, state, note || title, at);
    return this.job(id);
  }
  change(job, state, note, payload = job.payload) {
    const ts = this.now();
    const { changes } = this.run(
      'UPDATE jobs SET state=?,note=?,updated=?,rev=rev+1,payload=? WHERE id=? AND rev=?',
      state,
      note,
      ts,
      enc(payload),
      job.id,
      job.rev,
    );
    ensure(changes === 1, '任务已更新，请重新查看。');
    this.run('INSERT INTO events(job,state,label,ts) VALUES(?,?,?,?)', job.id, state, note.slice(0, 1800), ts);
    return this.job(job.id);
  }
  finish(job, state, body, meta = {}) {
    return this.tx(() => {
      const done = this.change(job, state, body);
      const pending = this.get('SELECT n,extra FROM messages WHERE job=?', job.id);
      if (pending) {
        const { remembered, reference } = parse(pending.extra);
        if (remembered) meta = { ...meta, remembered };
        if (reference) meta = { ...meta, reference };
      }
      if (
        pending &&
        this.last(job.space) !== pending.n &&
        ['assignment', 'research', 'browse'].includes(job.kind)
      ) {
        this.run('DELETE FROM unread WHERE n=?', pending.n);
        this.run(
          'UPDATE messages SET job=NULL,role=?,body=?,extra=? WHERE n=?',
          'system',
          job.title + ' · 已转入后台',
          enc({ related: job.id }),
          pending.n,
        );
        this.say(job.space, 'assistant', body, job.id, meta);
      } else if (!pending) this.say(job.space, 'assistant', body, job.id, meta);
      else {
        this.run('UPDATE messages SET body=?,extra=?,ts=? WHERE job=?', body, enc(meta), this.now(), job.id);
        if (state !== 'stopped') this.run('INSERT OR IGNORE INTO unread VALUES(?,?)', pending.n, job.space);
      }
      return done;
    });
  }
  file(job, title, path, size, hash, meta = {}) {
    const id = uid();
    this.run(
      'INSERT INTO files VALUES(?,?,?,?,?,?,?,?,?)',
      id,
      job.id,
      job.space,
      title,
      path,
      size,
      hash,
      enc(meta),
      this.now(),
    );
    return id;
  }
  importLegacy(root) {
    const file = join(root, 'galama.json');
    if (!existsSync(file)) return;
    try {
      const data = parse(readFileSync(file, 'utf8'));
      ensure(data.format === 1 && Array.isArray(data.topics), '旧记录格式不可用');
      if (
        !data.topics.some(t => t.messages?.length || t.memory) &&
        !data.documents?.length &&
        !data.tasks?.length &&
        !data.follow?.reminders?.length
      )
        return;
      const main = this.space('旧版记录');
      const spaces = new Map(),
        documents = new Map();
      for (const [i, t] of data.topics.entries()) {
        const space = i ? this.space(t.title) : main;
        spaces.set(t.id, space);
        if (t.memory?.trim() && !sensitive(t.memory)) this.memorize(space, t.memory.slice(0, 280));
        for (const m of t.messages) {
          if (m.role === 'document') {
            documents.set(m.body, space);
            continue;
          }
          if (!['assistant', 'user', 'report'].includes(m.role) || sensitive(m.body)) continue;
          this.say(
            space,
            m.role === 'user' ? 'user' : 'assistant',
            m.body,
            null,
            { imported: true, private: true },
            m.at,
          );
        }
      }
      for (const rec of data.documents || []) {
        if (!/^小狐娘-\d{8}T\d{6}Z-[a-f0-9]{8}\.(txt|xlsx|docx)$/.test(rec.name)) continue;
        const from = join(root, 'documents', rec.name),
          to = join(this.dir, 'documents', rec.name);
        try {
          const info = lstatSync(from);
          if (
            !info.isFile() ||
            info.nlink !== 1 ||
            info.size > 5e6 ||
            digest(readFileSync(from)) !== rec.digest
          )
            continue;
          mkdirSync(join(this.dir, 'documents'), { recursive: true });
          if (!existsSync(to)) copyFileSync(from, to, constants.COPYFILE_EXCL);
          if (digest(readFileSync(to)) !== rec.digest) continue;
          this.file({ space: documents.get(rec.name) || main, id: null }, rec.name, to, rec.size, rec.digest, {
            imported: true,
          });
        } catch {
          /* Skip moved or changed files. The source is never altered. */
        }
      }
      for (const task of data.tasks || []) {
        const job = this.create(
          spaces.get(task.topic) || main,
          'legacy',
          task.title,
          'archived',
          {},
          '旧版记录，未重新派发。',
        );
        if (task.report?.summary)
          this.run('UPDATE jobs SET note=? WHERE id=?', task.report.summary.slice(0, 2000), job.id);
      }
      for (const rem of data.follow?.reminders || []) {
        this.create(
          spaces.get(rem.topic) || main,
          'reminder',
          rem.title,
          'scheduled',
          { at: rem.at, repeat: 'once' },
          '从旧版导入',
        );
      }
      this.pref('migrated', true);
    } catch {
      this.pref('migrationWarning', true);
    }
  }
  close() {
    this.db.close();
  }
}
