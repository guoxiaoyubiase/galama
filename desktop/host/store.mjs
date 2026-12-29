import { operationStatus } from './operation.mjs';
// One writer (the shared ZCode Galama host). UI notifications only follow a commit.
import { digest, sensitive } from '../shared/content.mjs';
import { DatabaseSync } from 'node:sqlite';
import { randomUUID as uid } from 'node:crypto';
import { mkdirSync, readFileSync, existsSync, copyFileSync, constants, lstatSync } from 'node:fs';
import { join } from 'node:path';
import { ensure, text } from '../shared/spec.mjs';
import { DEFAULT_MODEL } from './models.mjs';
import {
  initMemory,
  memories,
  capture,
  saveMemory,
  editMemory,
  tidyMemory,
  workingState,
  memoryFacts,
} from './memory.mjs';
import { clearRecall, currentLine, filterHistory, recall, warmRecall } from './recall.mjs';
import { isReactionEmoji } from '../vendor/minimax/bunny-core.js';

export const defaults = Object.freeze({
  assistantModel: DEFAULT_MODEL,
  workerModel: DEFAULT_MODEL,
  assistantEffort: 'auto',
  workerEffort: 'auto',
  parallel: 3,
  repairLimit: 1,
  memory: true,
  workerHistory: true,
  retainAttachments: false,
  daily: false,
  proactive: true,
  notify: true,
  pose: 'auto',
  theme: 'system',
  mini: false,
  desktopPet: false,
  petScale: 100,
  petQuiet: false,
  petMotion: true,
  petRoam: false,
  petInertia: false,
  pause: false,
  quietStart: '',
  quietEnd: '',
  review: false,
  instructions: '',
  watchInterval: 15,
});
const parse = JSON.parse;
const enc = s => JSON.stringify(s);
const schema = [
  'CREATE TABLE IF NOT EXISTS prefs (k TEXT PRIMARY KEY, v TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS checkpoints(id TEXT PRIMARY KEY,ts INTEGER,reason TEXT,bytes INTEGER,digest TEXT,stats TEXT)',
  'CREATE TABLE IF NOT EXISTS spaces (id TEXT PRIMARY KEY, title TEXT, root TEXT, summary TEXT, cursor INTEGER, since INTEGER, created INTEGER)',
  'CREATE TABLE IF NOT EXISTS messages (n INTEGER PRIMARY KEY AUTOINCREMENT, space TEXT, role TEXT, body TEXT, ts INTEGER, job TEXT, extra TEXT)',
  'CREATE TABLE IF NOT EXISTS assets (id TEXT PRIMARY KEY, space TEXT NOT NULL, n INTEGER NOT NULL, title TEXT NOT NULL, ts INTEGER, image INTEGER, digest TEXT NOT NULL, data BLOB NOT NULL)',
  'CREATE INDEX IF NOT EXISTS asset_scope ON assets(space,n)',
  'CREATE INDEX IF NOT EXISTS messages_thread ON messages(space,n)',
  'CREATE TABLE IF NOT EXISTS reactions (n INTEGER PRIMARY KEY, emoji TEXT NOT NULL, updated INTEGER NOT NULL)',
  'CREATE TABLE IF NOT EXISTS unread (n INTEGER PRIMARY KEY, space TEXT NOT NULL)',
  'CREATE INDEX IF NOT EXISTS unread_space ON unread(space,n)',
  'CREATE UNIQUE INDEX IF NOT EXISTS message_delivery ON messages(job) WHERE job IS NOT NULL',
  'CREATE TABLE IF NOT EXISTS memory (id TEXT PRIMARY KEY, space TEXT, fact TEXT, origin INTEGER, ts INTEGER, UNIQUE(space,fact))',
  'CREATE TABLE IF NOT EXISTS jobs (id TEXT PRIMARY KEY, space TEXT, kind TEXT, title TEXT, state TEXT, note TEXT, payload TEXT, ts INTEGER, updated INTEGER, rev INTEGER)',
  'CREATE INDEX IF NOT EXISTS jobs_active ON jobs(state,updated)',
  "CREATE INDEX IF NOT EXISTS jobs_line ON jobs(space,json_extract(payload,'$.line'))",
  'CREATE TABLE IF NOT EXISTS worklines(id TEXT PRIMARY KEY,space TEXT NOT NULL,name TEXT NOT NULL,objective TEXT,context TEXT,projects TEXT,createdAtMs INTEGER,updatedAtMs INTEGER,rev INTEGER DEFAULT 1,archived INTEGER DEFAULT 0,UNIQUE(space,name))',
  'CREATE TABLE IF NOT EXISTS line_messages(n INTEGER,line TEXT,PRIMARY KEY(n,line))',
  'CREATE TABLE IF NOT EXISTS brief_history(line TEXT,rev INTEGER,ts INTEGER,context TEXT,PRIMARY KEY(line,rev))',
  "CREATE TRIGGER IF NOT EXISTS archive_brief AFTER UPDATE OF context ON worklines WHEN OLD.context<>NEW.context AND OLD.context<>'' BEGIN INSERT INTO brief_history VALUES(OLD.id,OLD.rev,NEW.updatedAtMs,OLD.context); END",
  'CREATE TABLE IF NOT EXISTS recaps(id INTEGER PRIMARY KEY,space TEXT,line TEXT,ts INTEGER,body TEXT,sources TEXT)',
  'CREATE TABLE IF NOT EXISTS worker_history(job TEXT PRIMARY KEY,space TEXT,binding TEXT,workspace TEXT,session TEXT,baseline TEXT,turns INTEGER,digest TEXT,data BLOB,ts INTEGER)',
  'CREATE INDEX IF NOT EXISTS recap_by_space ON recaps(space,line,id)',
  'CREATE TABLE IF NOT EXISTS events (n INTEGER PRIMARY KEY, job TEXT, state TEXT, label TEXT, ts INTEGER)',
  'CREATE INDEX IF NOT EXISTS job_history ON events(job,n)',
  'CREATE TABLE IF NOT EXISTS files (id TEXT PRIMARY KEY, job TEXT, space TEXT, title TEXT, path TEXT, size INTEGER, digest TEXT, meta TEXT, ts INTEGER)',
  'CREATE INDEX IF NOT EXISTS files_by_job ON files(job)',
  'CREATE INDEX IF NOT EXISTS files_by_space ON files(space,ts)',
  'CREATE TABLE IF NOT EXISTS private_requests(event TEXT PRIMARY KEY,grant_id TEXT,turn TEXT,ts INTEGER)',
  'CREATE INDEX IF NOT EXISTS private_grant ON private_requests(grant_id,ts)',
  'CREATE TABLE IF NOT EXISTS model_usage(day TEXT,role TEXT,model TEXT,calls INTEGER,tokens INTEGER,PRIMARY KEY(day,role,model))',
];
export class Store {
  constructor(dir, { legacy, now = Date.now } = {}) {
    this.dir = dir;
    this.now = now;
    mkdirSync(dir, { recursive: true });
    const db = (this.db = new DatabaseSync(join(dir, 'galama.db')));
    try {
      db.exec(
        'PRAGMA busy_timeout=4000; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA secure_delete=ON;',
      );
      const version = db.prepare('PRAGMA user_version').get().user_version;
      ensure(version <= 4, '需要新版小狐娘才能打开数据。');
      // v4 adds native jobs and multiple files per message, incompatible with older workers.
      // Take one consistent local snapshot (including any committed WAL pages)
      // before migration. Only advance the format inside the schema transaction.
      if (version > 0 && version < 4) {
        const backupDir = join(dir, 'backups');
        mkdirSync(backupDir, { recursive: true });
        db.prepare('VACUUM INTO ?').run(
          join(backupDir, (version < 3 ? 'before-0.4.0-' : 'before-0.6.0-') + uid() + '.db'),
        );
      }
      this.tx(() => {
        // Some v3 previews retained at most one original per message.
        const single = version < 4 && this.get("SELECT 1 FROM pragma_index_list('assets') WHERE origin='u'");
        if (single) db.exec('DROP INDEX IF EXISTS asset_scope; ALTER TABLE assets RENAME TO single_assets');
        for (const sql of schema) db.exec(sql);
        if (single)
          db.exec('INSERT INTO assets SELECT * FROM single_assets ORDER BY rowid; DROP TABLE single_assets');
        initMemory(this);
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
        db.exec('PRAGMA user_version=4');
        for (const j of this.jobs("state IN ('running','routing','checking','applying','stopping')")) {
          const count = j.kind === 'assignment' && j.payload.checkpoint?.files?.length;
          const message = count
            ? '上次中断前保留了 ' + count + ' 份草稿。确认继续时会核对原件，没有自动重发。'
            : '上一次运行被中断。请核对已有文件，没有自动重发。';
          // Older versions did not record dispatch boundaries. There is
          // no safe inference about the last action on a lost process.
          if (j.kind === 'computer' && !j.payload.operation)
            j.payload.operation = { receipts: [], pending: true };
          const log = j.kind === 'computer' && j.payload.operation;
          const interrupted = log
            ? '上次已核实 ' +
              log.receipts.length +
              ' 步。' +
              (log.pending
                ? '最后一步未收到回执，可能已生效，请先核对。'
                : log.next
                  ? '已保留中断前的进度。'
                  : '请核对原目标。')
            : message;
          this.finish(j, 'interrupted', interrupted);
        }
      });
    } catch (error) {
      db.close();
      throw error;
    }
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
  // Local changes invalidate only that conversation. Shared memory changes
  // advance the global counter, including for conversations already in flight.
  epoch(space, key = 'epoch') {
    return (this.pref(key) || 0) + (this.pref(key + ':' + space) || 0);
  }
  advanceEpoch(space, key = 'epoch') {
    const name = space ? key + ':' + space : key;
    this.pref(name, (this.pref(name) || 0) + 1);
  }
  day(offset = 0) {
    const d = new Date(this.now());
    d.setDate(d.getDate() + offset);
    return [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
    ].join('-');
  }
  usage(role, { model, tokens, calls = 1 } = {}) {
    if (!model || !Number.isSafeInteger(tokens) || tokens < 0 || !Number.isSafeInteger(calls) || calls < 1)
      return;
    this.run(
      'INSERT INTO model_usage VALUES(?,?,?,?,?) ON CONFLICT(day,role,model) DO UPDATE SET calls=calls+excluded.calls,tokens=tokens+excluded.tokens',
      this.day(),
      role,
      model,
      calls,
      tokens,
    );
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
    const offRecord =
      role === 'user' &&
      /别记住|不要记住|不加入记忆|不要保存到记忆|不要存入记忆|do(?:n't| not) remember/iu.test(body);
    const replyToPrivate =
      role === 'assistant' &&
      job &&
      this.get(
        `SELECT 1 FROM jobs j JOIN messages m
        ON json_extract(j.payload,'$.n')=m.n WHERE j.id=? AND json_extract(m.extra,'$.noMemory')`,
        job,
      );
    if (!this.settings().memory || offRecord || replyToPrivate) meta = { ...meta, noMemory: true };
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
      !meta.folded &&
      (!job ||
        !this.get(
          "SELECT 1 FROM jobs WHERE id=? AND state IN ('queued','running','checking','routing')",
          job,
        ))
    ) {
      this.run('INSERT OR IGNORE INTO unread VALUES(?,?)', n, space);
    }
    return n;
  }
  // A waiting card and its final reply may share both row and timestamp.
  // Only acknowledge the exact revision the foreground view actually showed.
  markRead(space, seen) {
    ensure(Array.isArray(seen) && seen.length <= 100, '已读消息范围无效。');
    return this.tx(() => {
      let changes = 0;
      for (const entry of seen) {
        ensure(
          Array.isArray(entry) && entry.length === 3 && entry.every(Number.isSafeInteger),
          '已读消息无效。',
        );
        const [n, ts, rev] = entry;
        changes += this.run(
          'DELETE FROM unread WHERE space=? AND n=? AND EXISTS (' +
            'SELECT 1 FROM messages m LEFT JOIN jobs j ON j.id=m.job WHERE m.space=unread.space AND m.n=unread.n AND m.ts=? AND coalesce(j.rev,0)=?)',
          space,
          n,
          ts,
          rev,
        ).changes;
      }
      return changes > 0;
    });
  }
  react(space, n, emoji) {
    const row = this.get(
      "SELECT m.n FROM messages m LEFT JOIN jobs j ON m.job=j.id WHERE m.space=? AND m.n=? AND m.role='assistant' AND (j.id IS NULL OR j.state NOT IN ('waiting','running','queued','checking','blocked'))",
      space,
      n,
    );
    ensure(row, '这条消息暂不可回应。');
    if (emoji === '') return this.run('DELETE FROM reactions WHERE n=?', n);
    ensure(isReactionEmoji(emoji), '请使用一个表情。');
    this.run('INSERT OR REPLACE INTO reactions VALUES(?,?,?)', n, emoji, this.now());
  }
  inbox() {
    return this.all(
      `SELECT u.space,m.n,m.ts,m.job,m.body,m.extra,s.title, w.name AS matter,
        CASE WHEN j.kind='turn' AND original.role='user' AND original.n>s.since AND NOT coalesce(json_extract(original.extra,'$.private'),0) THEN original.body END AS question
      FROM unread u JOIN messages m ON m.n=u.n JOIN spaces s ON s.id=u.space
      LEFT JOIN jobs j ON j.id=m.job
      LEFT JOIN messages original ON original.n=json_extract(j.payload,'$.n') AND original.space=m.space
      LEFT JOIN worklines w ON w.id=coalesce(json_extract(j.payload,'$.line'),(SELECT line FROM line_messages WHERE n=original.n LIMIT 1)) AND w.space=m.space
      ORDER BY m.ts DESC,u.n DESC LIMIT 20`,
    ).map(m => ({
      space: m.space,
      n: m.n,
      when: m.ts,
      job: m.job || parse(m.extra).related,
      matter: m.matter || undefined,
      title:
        m.matter ||
        (m.question && !sensitive(m.question) ? m.question.replace(/\s+/g, ' ').slice(0, 70) : m.title),
      body: m.body.slice(0, 150),
    }));
  }
  history(id, count = 80, before = Number.MAX_SAFE_INTEGER) {
    return this.all(
      'SELECT m.*,r.emoji,CASE WHEN u.n IS NOT NULL THEN coalesce(j.rev,0) END AS unreadRev FROM messages m LEFT JOIN reactions r USING(n) LEFT JOIN unread u ON u.n=m.n LEFT JOIN jobs j ON u.n IS NOT NULL AND j.id=m.job WHERE m.space=? AND m.n<? ORDER BY m.n DESC LIMIT ?',
      id,
      before,
      count,
    )
      .reverse()
      .map(r => ({ ...r, extra: parse(r.extra) }));
  }
  page(id, count, cursor) {
    const limit = Number.isSafeInteger(count) ? Math.max(2, Math.min(count, 400)) : 90;
    let before, match;
    if (
      cursor?.space === id &&
      ['older', 'later', 'match'].includes(cursor.where) &&
      Number.isSafeInteger(cursor.n) &&
      this.get('SELECT 1 FROM messages WHERE space=? AND n=?', id, cursor.n)
    ) {
      const offset =
        cursor.where === 'older' ? 0 : cursor.where === 'later' ? limit - 1 : Math.floor(limit / 3);
      before = this.get(
        'SELECT n FROM messages WHERE space=? AND n>? ORDER BY n LIMIT 1 OFFSET ?',
        id,
        cursor.n,
        offset,
      )?.n;
      if (cursor.where === 'match') match = cursor.n;
    }
    const messages = this.history(id, limit + 1, before);
    const older = messages.length > limit;
    if (older) messages.shift();
    return { messages, older, newer: before !== undefined, match };
  }
  // Keep decisions from every space and fetch history separately for each
  // collapsible group. Old messages and PET alerts need their actual jobs
  // even when the user is looking at another page in the activity rail.
  pageJobs(space, messages, count, mini = false) {
    const limit = Number.isSafeInteger(count) && count > 0 ? Math.min(count, 10000) + 1 : 13;
    const line = this.pref('pin:' + space);
    const ids = messages.flatMap(m => [m.job, m.extra?.related]).filter(Boolean);
    const selects = [
      "SELECT id FROM jobs WHERE kind!='turn' AND state IN ('blocked','queued','running','waiting','checking','scheduled','paused','attention','interrupted')",
      "SELECT id FROM jobs WHERE id IN (SELECT value FROM json_each(?)) AND (kind!='turn' OR state IN ('stopped','failed','interrupted'))",
    ];
    const args = [enc(ids)];
    if (!mini) {
      for (const state of ['done', 'failed', 'archived', 'stopped']) {
        const scope = line ? " AND space=? AND json_extract(payload,'$.line')=?" : '';
        selects.push(
          "SELECT id FROM (SELECT id FROM jobs WHERE kind!='turn' AND state=?" +
            scope +
            ' ORDER BY updated DESC,rowid DESC LIMIT ?)',
        );
        args.push(state, ...(line ? [space, line] : []), limit);
      }
    }
    return this.all(
      'SELECT * FROM jobs WHERE id IN (' + selects.join(' UNION ') + ') ORDER BY updated DESC,rowid DESC',
      ...args,
    ).map(r => ({ ...r, payload: parse(r.payload) }));
  }
  pageFiles(space, messages, count) {
    // The rail and the visible slice of a long conversation may refer to
    // different dates. Page the rail independently of quoted deliverables.
    const limit = Number.isSafeInteger(count) && count > 0 ? Math.min(count, 10000) + 1 : 25;
    const line = this.pref('pin:' + space) || '';
    const jobs = messages.map(m => m.job).filter(Boolean);
    return this.all(
      'WITH recent AS (SELECT f.id FROM files f LEFT JOIN jobs j ON f.job=j.id ' +
        "WHERE f.space=? AND (?='' OR json_extract(j.payload,'$.line')=?) ORDER BY f.ts DESC,f.rowid DESC LIMIT ?), " +
        'visible AS (SELECT id FROM recent UNION SELECT id FROM files WHERE space=? AND job IN (SELECT value FROM json_each(?))) ' +
        "SELECT f.*,json_extract(j.payload,'$.line') AS line FROM visible JOIN files f ON visible.id=f.id LEFT JOIN jobs j ON f.job=j.id ORDER BY f.ts DESC,f.rowid DESC",
      space,
      line,
      line,
      limit,
      space,
      enc(jobs),
    );
  }
  memories(id, line) {
    return memories(this, id, line);
  }
  taskMemory(id, line) {
    if (!this.settings().memory) return [];
    const facts = this.memories(id, line).filter(
      m => (!m.line || m.line === line) && m.kind !== 'open_question',
    );
    const priority = m => (m.line ? 0 : m.kind !== 'fact' ? 1 : 2);
    return facts
      .sort((a, b) => priority(a) - priority(b))
      .slice(0, 8)
      .map(m => m.fact);
  }
  tidyMemory() {
    if (!this.settings().memory) return 0;
    if ((this.nextWarm || 0) <= this.now()) {
      this.nextWarm = this.now() + 5000;
      warmRecall(this);
    }
    return tidyMemory(this);
  }
  // A forgotten fact must not come back through the previous history, compaction or a late model response.
  boundary(id) {
    clearRecall(this);
    this.run("DELETE FROM worker_history WHERE space=? OR ?=''", id, id);
    this.run("DELETE FROM recaps WHERE space=? OR ?=''", id, id);
    this.run("DELETE FROM prefs WHERE k='changes:'||? OR (?='' AND k LIKE 'changes:%')", id, id);
    this.run(
      "UPDATE spaces SET since=coalesce((SELECT max(n) FROM messages WHERE space=spaces.id),0), cursor=0, summary='' WHERE id=? OR ?=''",
      id,
      id,
    );
    this.advanceEpoch(id);
  }
  memorize(space, fact, origin = null) {
    return saveMemory(this, space, fact, origin);
  }
  remember(space, source, proposals, epoch, pin) {
    if (!proposals?.length) return 0;
    const body = this.get('SELECT body FROM messages WHERE space=? AND n=?', space, source)?.body;
    return capture(this, space, source, proposals, epoch, currentLine(this, space, source, pin, body));
  }
  updateMemory(id, replacement) {
    editMemory(this, id, replacement);
  }
  activities(space, line) {
    const row = this.thread(space);
    return this.all(
      "SELECT j.id,j.title,j.kind,j.state,j.note,j.rev,j.updated,json_extract(j.payload,'$.operation.next') AS resumeStep,json_array_length(j.payload,'$.checkpoint.files') AS draftCount,json_extract(j.payload,'$.review.pass') AS reviewed,json_extract(j.payload,'$.question') AS awaiting,json_extract(j.payload,'$.repeat') AS repeat,json_extract(j.payload,'$.at') AS at, " +
        "json_extract(j.payload,'$.expression') AS expression,json_extract(j.payload,'$.timezone') AS timezone, " +
        "json_extract(j.payload,'$.maxRuns') AS maxRuns,json_extract(j.payload,'$.runCount') AS runCount FROM jobs j LEFT JOIN messages m ON m.job=j.id " +
        "WHERE j.space=? AND j.kind NOT IN ('turn','forget','manage','legacy','digest','session') AND j.state!='archived' " +
        "AND (? IS NULL OR json_extract(j.payload,'$.line')=?) AND coalesce(json_extract(m.extra,'$.private'),0)=0 AND coalesce(json_extract(m.extra,'$.noMemory'),0)=0 " +
        "AND (j.state IN ('blocked','running','queued','waiting','scheduled','paused','checking') OR j.ts>?) ORDER BY j.state IN ('blocked','running','queued','waiting','scheduled','paused','checking') DESC,j.updated DESC,j.rowid DESC LIMIT 24",
      space,
      line || null,
      line || null,
      this.get('SELECT ts FROM messages WHERE n=?', row.since)?.ts || 0,
    );
  }
  context(space, before = Number.MAX_SAFE_INTEGER, activities = this.activities(space), pin) {
    const settings = this.settings();
    if (settings.memory) tidyMemory(this, true);
    const row = this.thread(space);
    const turn = this.get(
      "SELECT body,extra FROM messages WHERE n=? AND role='user' AND space=?",
      before,
      space,
    );
    const meta = turn ? parse(turn.extra) : {};
    const line = currentLine(this, space, before, pin, turn?.body);
    const records = filterHistory(
      this,
      this.history(space, 18, before).filter(
        m =>
          m.n > Math.max(row.since, row.cursor) &&
          !m.extra.private &&
          !m.extra.imported &&
          !sensitive(m.body) &&
          !(m.extra.noMemory && settings.memory),
      ),
      line,
    );
    const rows = settings.memory ? this.memories(space, line) : [];
    const includePast =
      settings.memory && !meta.reference && !meta.private && !meta.imported && !meta.noMemory;
    return {
      conversation: row.title,
      projectConnected: !!row.root,
      preferences: settings.instructions,
      memoryEnabled: settings.memory,
      memoryLine: line,
      memory: memoryFacts(rows),
      workingState: workingState(rows, this.now()),
      recall: includePast && turn ? recall(this, row, before, turn.body, records, line) : [],
      recaps: includePast
        ? this.all(
            'SELECT ts,body FROM recaps WHERE space=? AND line=? ORDER BY id DESC LIMIT 3',
            space,
            line || '',
          ).map(r => ({ time: new Date(r.ts).toString(), text: r.body.slice(0, 720) }))
        : [],
      earlier: includePast && !line ? row.summary : '',
      recent: records.map(m => ({ who: m.role, text: m.body.slice(0, 1250) })),
      activity: activities.map(({ title, kind, state, note, payload, awaiting, ...calendar }, i) => {
        const p = payload || { question: awaiting, ...calendar };
        return {
          item: i + 1,
          resumable:
            (kind === 'computer' &&
              ['attention', 'stopped', 'failed', 'interrupted'].includes(state) &&
              !!(payload ? operationStatus(payload) === 'resume' : p.resumeStep)) ||
            undefined,
          draftCount:
            kind === 'assignment' ? p.checkpoint?.files?.length || p.draftCount || undefined : undefined,
          awaitingAnswer: kind === 'assignment' && state === 'attention' && !!p.question,
          title,
          kind,
          state,
          note: note.slice(0, 360),
          repeat: p.repeat || undefined,
          expression: p.expression || undefined,
          timezone: p.timezone || undefined,
          remainingRuns: p.maxRuns ? p.maxRuns - (p.runCount || 0) : undefined,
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
    // Keep the approved text for a clarification or retry, even after a
    // restart. Completed and archived jobs no longer need their copy.
    if (payload.inputAttachment && (state === 'done' || state === 'archived'))
      payload = { ...payload, inputAttachment: undefined };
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
    this.run(
      'INSERT INTO events(job,state,label,ts) VALUES(?,?,?,?)',
      job.id,
      state,
      note.slice(0, 1800),
      ts,
    );
    return this.job(job.id);
  }
  finish(job, state, body, meta = {}) {
    return this.tx(() => {
      if (job.kind === 'session' || job.payload.native) meta = { ...meta, private: true, noMemory: true };
      if (job.kind === 'computer' && job.payload.operation) {
        meta = { ...meta, receipts: meta.receipts ?? job.payload.operation.receipts };
        if (state === 'done') job = { ...job, payload: { ...job.payload, operation: undefined } };
      }
      const done = this.change(job, state, body);
      if (
        state === 'done' &&
        job.payload.intermediate &&
        !this.get('SELECT 1 FROM files WHERE job=?', job.id)
      ) {
        // Keep source evidence reachable from the activity rail and the final
        // delivery without duplicating each successful step in the transcript.
        meta = { ...meta, folded: true };
      }
      const pending = this.get('SELECT n,extra FROM messages WHERE job=?', job.id);
      if (pending) {
        clearRecall(this);
        const { remembered, reference, noMemory, history } = parse(pending.extra);
        if (history) meta = { ...meta, history };
        if (noMemory || !this.settings().memory) meta = { ...meta, noMemory: true };
        if (remembered) meta = { ...meta, remembered };
        if (reference) meta = { ...meta, reference };
      }
      if (
        pending &&
        this.last(job.space) !== pending.n &&
        !meta.folded &&
        ['assignment', 'research', 'browse', 'compose', 'computer', 'session'].includes(job.kind)
      ) {
        this.run('DELETE FROM unread WHERE n=?', pending.n);
        this.run(
          'UPDATE messages SET job=NULL,role=?,body=?,extra=? WHERE n=?',
          'system',
          job.title + ' · 已转入后台',
          enc({ related: job.id, noMemory: meta.noMemory, private: meta.private }),
          pending.n,
        );
        this.say(job.space, 'assistant', body, job.id, meta);
      } else if (!pending) this.say(job.space, 'assistant', body, job.id, meta);
      else {
        this.run('UPDATE messages SET body=?,extra=?,ts=? WHERE job=?', body, enc(meta), this.now(), job.id);
        if (meta.folded) this.run('DELETE FROM unread WHERE n=?', pending.n);
        else if (state !== 'stopped')
          this.run('INSERT OR IGNORE INTO unread VALUES(?,?)', pending.n, job.space);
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
          this.file(
            { space: documents.get(rec.name) || main, id: null },
            rec.name,
            to,
            rec.size,
            rec.digest,
            {
              imported: true,
            },
          );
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
    clearRecall(this);
    this.db.close();
  }
}
