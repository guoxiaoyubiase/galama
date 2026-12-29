// The original memory table stays intact. New evidence and working rules
// refer to its original IDs. Retired rules keep no plaintext in the ledger.
import { randomUUID } from 'node:crypto';
import { ensure, text } from '../shared/spec.mjs';
import {
  WORKING_STATE_KINDS,
  fitMemory,
  renderWorkingStateHeader,
  toWorkingStateEntry,
  ledgerLocalTime,
} from '../vendor/minimax/memory-ledger.js';

import { digest, sensitive } from '../shared/content.mjs';

export function initMemory(db) {
  db.db.exec(`
    CREATE TABLE IF NOT EXISTS memory_source (
      id TEXT PRIMARY KEY, kind TEXT NOT NULL, quote TEXT, expires INTEGER, line TEXT, supersedes TEXT
    );
    CREATE INDEX IF NOT EXISTS memory_expiry ON memory_source(expires) WHERE expires IS NOT NULL;
    CREATE TABLE IF NOT EXISTS memory_retired (
      id TEXT PRIMARY KEY, space TEXT NOT NULL, hash TEXT NOT NULL, origin INTEGER, reason TEXT, ts INTEGER
    );
    CREATE INDEX IF NOT EXISTS memory_exclusions ON memory_retired(hash,space);
  `);
}

const columns = `SELECT m.*, coalesce(d.kind,'fact') AS kind, d.quote, d.expires, d.line, d.supersedes
   FROM memory m LEFT JOIN memory_source d ON m.id=d.id`;
const key = value =>
  digest(
    value
      .normalize('NFKC')
      .toLowerCase()
      .replace(/[\s\p{P}]/gu, ''),
  );
export function memories(db, space, line) {
  return db.all(
    `${columns}
    WHERE (m.space='' OR m.space=?) AND (d.expires IS NULL OR d.expires>?)
    AND (? IS NULL OR d.line IS NULL OR d.line=?)
    ORDER BY m.ts DESC, m.rowid DESC`,
    space,
    db.now(),
    line || null,
    line || null,
  );
}

export function memoryFacts(rows) {
  // Preserve the positional identity of entries (the forget action refers to
  // the index in this array). Tied timestamps are ordered by the original row.
  const candidates = rows
    .slice(0, 40)
    .map((m, i) => ({ id: 'm-' + (40 - i), updated: m.ts, content: m.fact }));
  return fitMemory(candidates).kept.map(entry => entry.content);
}

function retire(db, record, reason) {
  db.run(
    'INSERT INTO memory_retired VALUES(?,?,?,?,?,?)',
    record.id,
    record.space,
    key(record.fact),
    record.origin,
    reason,
    db.now(),
  );
  db.run('DELETE FROM memory_source WHERE id=?', record.id);
  db.run('DELETE FROM memory WHERE id=?', record.id);
  // Old model answers can quote the discarded fact. Keep them visible to the
  // user but out of search and compaction, including an in-flight summary.
  if (record.origin) {
    db.run(
      `UPDATE messages SET extra=json_set(extra,'$.private',1)
       WHERE n=? OR job IN (SELECT id FROM jobs WHERE kind='turn' AND json_extract(payload,'$.n')=?)`,
      record.origin,
      record.origin,
    );
  }
  db.run("UPDATE spaces SET summary='' WHERE id=? OR ?=''", record.space, record.space);
  db.run("DELETE FROM recaps WHERE space=? OR ?=''", record.space, record.space);
  db.run("DELETE FROM worker_history WHERE space=? OR ?=''", record.space, record.space);
  db.advanceEpoch(record.space, 'memoryVersion');
}

function write(db, space, clean, origin, info) {
  const id = randomUUID();
  const result = db.run('INSERT OR IGNORE INTO memory VALUES(?,?,?,?,?)', id, space, clean, origin, db.now());
  if (result.changes)
    db.run(
      'INSERT INTO memory_source VALUES(?,?,?,?,?,?)',
      id,
      info.kind || 'fact',
      info.quote || null,
      info.expires || null,
      info.line || null,
      info.supersedes || null,
    );
  return result.changes;
}

export function saveMemory(db, space, fact, origin = null) {
  const clean = text(fact, 280, '记忆');
  ensure(!sensitive(clean), '不要把密码、密钥或验证码放入记忆。');
  return db.tx(() => {
    ensure(
      db.get('SELECT count(*) AS c FROM memory WHERE space=?', space).c < 80,
      '记忆已满，请先整理旧记录。',
    );
    return write(db, space, clean, origin, {});
  });
}
export function editMemory(db, id, replacement) {
  db.tx(() => {
    const old = db.get(columns + ' WHERE m.id=?', id);
    ensure(old, '这条记忆已移除。');
    const clean = replacement ? text(replacement, 280, '记忆') : '';
    ensure(!sensitive(clean), '不要把密码、密钥或验证码放入记忆。');
    retire(db, old, clean ? 'edited' : 'forgotten');
    if (clean)
      write(db, old.space, clean, null, {
        kind: old.kind,
        line: old.line,
        expires: old.expires,
        supersedes: id,
      });
    db.boundary(old.space);
  });
}

const correction =
  /改为|改成|改叫|改用|改回|换成|更正|纠正|从现在|从今|调整为|以后|不要再|不再|别再|而是|还是用|instead|switch to|from now|correction/iu;
const decision = /决定|定下|确定|已定|选定|确认|就用|就选|采用|decided|confirmed/iu;
const personal = /我|习惯|喜欢|偏好|记住|以后|下次|always|my |prefer|remember/iu;
const doNotRecord = /别记|不要记|不用记|忘掉|忘记|删掉这条记忆|do(?:n't| not) (?:remember|save)|forget\b/iu;
const authorize = /记住|记下来|请记|帮我记|remember\b/iu;

function expiration(until, now) {
  if (!until) return null;
  if (typeof until !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(until)) return false;
  const ms = Date.parse(until);
  if (!(ms > now) || ledgerLocalTime(ms) !== until.replace('T', ' ')) return false;
  return ms;
}

// Captures always point to visible, new user text. A correction may supersede
// an exact existing fact, never one selected by a fuzzy match or another chat.
export function capture(db, space, source, proposals, epoch, line) {
  if (!db.settings().memory || db.epoch(space) !== epoch || !Array.isArray(proposals)) return 0;
  const row = db.get(
    `SELECT body,extra FROM messages m JOIN spaces s ON s.id=m.space
    WHERE n=? AND role='user' AND m.space=? AND n>s.since`,
    source,
    space,
  );
  if (!row || sensitive(row.body) || doNotRecord.test(row.body)) return 0;
  const meta = JSON.parse(row.extra);
  if (meta.private || meta.imported || meta.noMemory) return 0;
  return db.tx(() => {
    let added = 0;
    const seen = memories(db, space, line);
    for (const proposal of proposals.slice(0, 5)) {
      if (!proposal || typeof proposal.quote !== 'string' || typeof proposal.fact !== 'string') continue;
      const { scope, kind = 'fact', replaces = '', until = '' } = proposal;
      const fact = proposal.fact.trim(),
        quote = proposal.quote.trim();
      if (
        !fact ||
        fact.length > 280 ||
        sensitive(fact) ||
        quote.length < 2 ||
        quote.length > 700 ||
        !row.body.includes(quote)
      )
        continue;
      if (kind !== 'fact' && !WORKING_STATE_KINDS.includes(kind)) continue;
      const expires = expiration(until, db.now());
      if (expires === false) continue;
      const change = kind === 'correction' && correction.test(row.body);
      const resolve = kind === 'context_gap' && decision.test(row.body);
      const old =
        (change || resolve) && typeof replaces === 'string' && replaces.trim()
          ? seen.find(
              m =>
                m.fact === replaces.trim() &&
                (!m.line || m.line === line) &&
                (!resolve || m.kind === 'open_question'),
            )
          : null;
      const personalFact =
        scope === 'personal' &&
        personal.test(quote + row.body) &&
        !['open_question', 'context_gap'].includes(kind);
      const target = old?.space ?? (personalFact ? '' : space);
      if (old && !db.get('SELECT 1 FROM memory WHERE id=?', old.id)) continue;
      if (db.get('SELECT 1 FROM memory WHERE space=? AND fact=?', target, fact)) continue;
      if (
        !old &&
        seen.some(
          m =>
            m.space === target &&
            m.kind === kind &&
            m.expires === expires &&
            (m.line || null) === ((target && line) || null) &&
            simple(m.fact) === simple(fact),
        )
      )
        continue;
      if (!old && db.get('SELECT count(*) AS c FROM memory WHERE space=?', target).c >= 80) continue;
      const retired = db.get(
        "SELECT reason FROM memory_retired WHERE hash=? AND (space='' OR space=?) ORDER BY ts DESC LIMIT 1",
        key(fact),
        space,
      );
      if (retired && retired.reason !== 'expired' && !(authorize.test(row.body) && row.body.includes(fact)))
        continue;
      if (old) retire(db, old, resolve ? 'answered' : 'superseded');
      added += write(db, target, fact, source, {
        kind,
        quote,
        expires,
        line: target ? (old ? old.line : line) : null,
        supersedes: old?.id,
      });
    }
    return added;
  });
}

const simple = s =>
  s
    .normalize('NFC')
    .trim()
    .replace(/\s+/gu, ' ')
    .replace(/[。.!！]$/u, '');

// Attach evidence to pre-upgrade captures if the old ID still refers to
// visible text. Never infer a quote from a summary, a private message or
// an edited/manual memory. This local migration is incremental, with no API.
function recoverEvidence(db) {
  const rows =
    db.all(`SELECT m.id,m.fact,m.space,m.origin,src.body,src.extra,src.role,src.space AS thread,s.since
   FROM memory m LEFT JOIN memory_source d ON d.id=m.id
   LEFT JOIN messages src ON src.n=m.origin LEFT JOIN spaces s ON s.id=src.space
   WHERE d.id IS NULL AND m.origin IS NOT NULL LIMIT 24`);
  if (!rows.length) return;
  db.tx(() => {
    for (const row of rows) {
      const flags = JSON.parse(row.extra || '{}');
      const valid =
        row.role === 'user' &&
        row.origin > row.since &&
        (!row.space || row.thread === row.space) &&
        !flags.private &&
        !flags.noMemory &&
        !flags.imported &&
        !sensitive(row.body) &&
        row.body.length <= 700;
      db.run(
        "INSERT OR IGNORE INTO memory_source(id,kind,quote) VALUES(?,'fact',?)",
        row.id,
        valid ? row.body : null,
      );
    }
  });
}

// Pure local housekeeping. A read also checks expiry in case of sleep/restart.
export function tidyMemory(db, force = false) {
  const now = db.now();
  if (!force && db.nextMemorySweep > now) return 0;
  if (!force) {
    db.nextMemorySweep = now + 60_000;
    recoverEvidence(db);
  }
  const expired = db.all(columns + ' WHERE d.expires<=?', now);
  if (expired.length)
    db.tx(() => {
      for (const m of expired) retire(db, m, 'expired');
    });
  return expired.length;
}

export function workingState(rows, now) {
  const entries = rows
    .filter(m => m.kind !== 'fact' || m.expires)
    .map(m =>
      toWorkingStateEntry(
        {
          id: m.id.slice(0, 8),
          kind: m.kind === 'fact' ? 'constraint' : m.kind,
          scope: m.line ? 'space:' + m.line.slice(0, 8) : 'global',
          text: m.fact,
          status: 'active',
          createdAtMs: m.ts,
          updatedAtMs: m.ts,
          expiresAtMs: m.expires,
          author: m.origin ? 'front' : 'user',
          updatedBy: m.origin ? 'front' : 'user',
          inferred: false,
          sourceMessageId: m.origin ? String(m.origin) : undefined,
          supersedes: m.supersedes,
        },
        now,
      ),
    );
  return entries.length ? renderWorkingStateHeader(entries, { nowMs: now, budgetTokens: 800 }).text : '';
}
