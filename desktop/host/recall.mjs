// An ephemeral index over this conversation only. Closing, resetting or
// switching threads drops the tokens. No external embedding service.
import { DatabaseSync } from 'node:sqlite';
import {
  defaultSearchTokenizer,
  formatMessageTime,
  precheckConversation,
  snippetAround,
} from '../vendor/minimax/recall-core.js';
import { sensitive } from '../shared/content.mjs';

// Prefer a pinned workline, or an unambiguous literal workline name in the
// user's own words. Never search other conversations based on a name match.
export function currentLine(db, space, n, pin, input) {
  if (pin)
    return db.get('SELECT id FROM worklines WHERE space=? AND id=? AND archived=0', space, pin)?.id || null;
  const bindings = db.all(
    `SELECT w.id FROM line_messages l JOIN worklines w ON w.id=l.line
      WHERE l.n=? AND w.space=? AND w.archived=0`,
    n,
    space,
  );
  if (bindings.length) return bindings.length === 1 ? bindings[0].id : null;
  const names = db.all(
    `SELECT id FROM worklines WHERE space=? AND archived=0 AND length(name)>=2
     AND instr(lower(?),lower(name))>0 LIMIT 2`,
    space,
    input || '',
  );
  return names.length === 1 ? names[0].id : null;
}

// A user-named past delivery may be older than the chat page or the latest
// artifact. Look up exact titles only, never open an input-supplied path.
export function namedDelivery(db, thread, p, input) {
  if (p.provider || p.attachment || p.reference || !db.settings().memory) return;
  if (
    !/(?:上次|上回|上周|以前|之前|刚才|刚刚|昨天|先前|原来|交付过|你给我|找回|旧版|最[新早]|最后一|上一[版份]|previous|previously|earliest|latest|last time)/i.test(
      input,
    ) ||
    !/(?:读|查|找|看|告诉|内容|写了|说了|打开|发我|发给我|沿用|修改|修订|续写|更新|继续|用[一下]|引用|总结|提取|整理|补充|改成|改为|read|show|find|update|revise|what|summari[sz]e)/i.test(
      input,
    ) ||
    !/\.[\w]{1,14}/.test(input) ||
    /(?:别|不要|无需|不用|禁止|不能)(?:再|去)?(?:读|查|找|引用|看|使用)|不要记|don't|do not/iu.test(input)
  )
    return;
  const line = currentLine(db, thread.id, p.n, p.pin, input);
  const first = /最早|第一[份版]|最初|earliest/i.test(input);
  const latest = /最新|刚才|刚刚|最后一[份版]|latest/i.test(input);
  const dir = first ? 'ASC' : 'DESC';
  const rows = db
    .all(
      'SELECT f.title,f.ts,f.job,f.id AS file, w.name AS matter FROM files f JOIN jobs j ON j.id=f.job JOIN messages m ON m.job=j.id ' +
        "LEFT JOIN worklines w ON w.id=json_extract(j.payload,'$.line') " +
        "WHERE f.space=? AND j.space=f.space AND j.state='done' AND m.n>? AND m.n<? AND COALESCE(w.archived,0)=0 " +
        "AND (? IS NULL OR w.id=?) AND coalesce(json_extract(m.extra,'$.noMemory'),0)=0 AND coalesce(json_extract(m.extra,'$.private'),0)=0 " +
        'AND instr(lower(?),lower(f.title))>0 ORDER BY length(f.title) DESC,f.ts ' +
        dir +
        ',f.rowid ' +
        dir +
        ' LIMIT 14',
      thread.id,
      thread.since,
      p.n,
      line,
      line,
      input,
    )
    .filter(r => !sensitive(r.title));
  // Do not mistake A.md for the end of BA.md or a filesystem path.
  const lower = input.toLowerCase();
  const matches = rows.filter(r => {
    const name = r.title.toLowerCase();
    let at = lower.indexOf(name);
    while (at >= 0) {
      const before = lower[at - 1] || '',
        after = lower[at + name.length] || '';
      if (
        !/[\w./\\-]/.test(before) &&
        !/[\w/\\-]/.test(after) &&
        !rows.some(
          other =>
            other.title.length > name.length &&
            other.title.toLowerCase().endsWith(name) &&
            lower.slice(Math.max(0, at + name.length - other.title.length), at + name.length) ===
              other.title.toLowerCase(),
        )
      )
        return true;
      at = lower.indexOf(name, at + 1);
    }
    return false;
  });
  if (!matches.length) return;
  const oneTitle = matches.every(r => r.title.toLowerCase() === matches[0].title.toLowerCase());
  if (matches.length === 1 || (oneTitle && first !== latest)) return { reference: matches[0] };
  return { choices: matches.slice(0, 6) };
}

export function filterHistory(db, records, line) {
  if (!line || !records.length) return records;
  const allowed = new Set(
    db
      .all(
        `SELECT m.n FROM messages m LEFT JOIN jobs j ON m.job=j.id
       LEFT JOIN line_messages l ON l.n=CASE WHEN j.kind='turn' THEN json_extract(j.payload,'$.n') ELSE m.n END
       WHERE m.n IN (SELECT value FROM json_each(?)) AND
       coalesce(l.line,json_extract(j.payload,'$.line'),?)=?`,
        JSON.stringify(records.map(m => m.n)),
        line,
        line,
      )
      .map(r => r.n),
  );
  return records.filter(m => allowed.has(m.n));
}

const cache = new WeakMap();
export function clearRecall(db) {
  cache.get(db)?.index?.close();
  cache.delete(db);
}
function indexFor(db, space) {
  const previous = cache.get(db);
  if (previous?.space === space) return previous;
  clearRecall(db);
  const data = { space, cursor: 0, index: null };
  try {
    data.index = new DatabaseSync(':memory:');
    data.index.exec(
      "CREATE VIRTUAL TABLE corpus USING fts5(words,chars,tokenize='unicode61 remove_diacritics 0')",
    );
    data.insert = data.index.prepare('INSERT INTO corpus(rowid,words,chars) VALUES(?,?,?)');
    data.lookup = data.index.prepare(
      'SELECT rowid FROM corpus WHERE corpus MATCH ? AND rowid<? ORDER BY rowid DESC LIMIT 80',
    );
  } catch {
    // A community runtime without FTS5 can still do literal phrase retrieval.
    data.index?.close();
    data.index = null;
  }
  cache.set(db, data);
  return data;
}

export function usable(m) {
  const meta = JSON.parse(m.extra);
  return (
    !meta.private && !meta.imported && !meta.noMemory && !sensitive(m.body) && !sensitive(meta.filename || '')
  );
}
export function content(m) {
  const file = JSON.parse(m.extra).filename;
  return file ? m.body + '\n附件名 ' + file : m.body;
}

export function prepareIndex(db, thread, before) {
  const data = indexFor(db, thread.id);
  const tokenizer = defaultSearchTokenizer();
  const start = Math.max(thread.since, data.cursor);
  // Bound cold-start work in the Electron main process. While old messages
  // are catching up in idle slices, the SQL fallback still covers all of them.
  if (!data.index || start >= before - 1) return data;
  const rows = db.all(
    `SELECT n,body,extra FROM messages WHERE space=? AND n>? AND n<?
      AND role IN ('user','assistant') ORDER BY n LIMIT 48`,
    thread.id,
    start,
    before,
  );
  let size = 0;
  for (const m of rows) {
    if (usable(m)) {
      const value = content(m);
      size += value.length;
      data.insert.run(
        m.n,
        tokenizer
          .words(value)
          .map(t => t.text)
          .join(' '),
        tokenizer
          .chars(value)
          .map(t => t.text)
          .join(' '),
      );
    }
    data.cursor = m.n;
    if (size >= 16000) break;
  }
  if (rows.length < 48 && size < 16000) data.cursor = before - 1;
  return data;
}

export function warmRecall(db) {
  const data = cache.get(db);
  if (data?.index && data.cursor < db.last(data.space))
    prepareIndex(db, db.thread(data.space), db.last(data.space) + 1);
}

// Prefer explicit local calendar windows to a mere recency bias. SQLite
// receives UTC milliseconds; civil days may have non-24-hour boundaries.
function historyWindow(s, now) {
  const today = new Date(now),
    day = new Date(now);
  day.setHours(0, 0, 0, 0);
  const date = s.match(/(?:^|[^0-9])(20\d\d)(?:年|[-/])(\d{1,2})(?:月|[-/])(\d{1,2})(?!\d)/u);
  if (date) day.setFullYear(Number(date[1]), Number(date[2]) - 1, Number(date[3]));
  else if (/昨天|昨日|yesterday/iu.test(s)) day.setDate(day.getDate() - 1);
  else if (/前天/u.test(s)) day.setDate(day.getDate() - 2);
  else if (/上周|上星期|last week/iu.test(s)) {
    day.setDate(day.getDate() - ((today.getDay() + 6) % 7));
    return [new Date(day).setDate(day.getDate() - 7), day.getTime()];
  } else if (/上月|上个月|last month/iu.test(s)) {
    day.setDate(1);
    return [new Date(day).setMonth(day.getMonth() - 1), day.getTime()];
  } else return null;
  return [day.getTime(), day.setDate(day.getDate() + 1)];
}
const windowSql = `SELECT m.* FROM messages m
   WHERE m.space=? AND m.n>? AND m.n<? AND m.role IN ('user','assistant')`;
function adapter(db, thread, before, line, period) {
  const data = prepareIndex(db, thread, before);
  const byId = new Map();
  const read = (condition, ...args) => {
    const rows = db.all(
      windowSql +
        (period ? ' AND m.ts>=? AND m.ts<?' : '') +
        ' AND (' +
        condition +
        ') ORDER BY m.n DESC LIMIT 80',
      thread.id,
      thread.since,
      before,
      ...(period || []),
      ...args,
    );
    return filterHistory(db, rows.filter(usable), line);
  };
  return {
    byId,
    before,
    read,
    phraseRows(phrase, term) {
      const literal =
        "instr(lower(m.body),lower(?)) OR instr(lower(json_extract(m.extra,'$.filename')),lower(?))";
      // The final reply of a background job can replace its progress message
      // in place; changed rows invalidate the cache in Store.finish().
      const full = data.index && data.cursor >= before - 1 && !period;
      const ids = full ? data.lookup.all(phrase, before).map(r => r.rowid) : [];
      const rows = full
        ? ids.length
          ? read('m.n IN (SELECT value FROM json_each(?))', JSON.stringify(ids))
          : []
        : read(literal, term, term);
      return rows.map(m => {
        byId.set(m.n, m);
        return { messageId: String(m.n), createdAtMs: m.ts, body: content(m) };
      });
    },
  };
}
const cues =
  /之前|上次|说过|那天|以前|记得|原话|早先|最初|当时|提过|回想|回顾|聊过|讨论过|earlier|previous|remember|last time/iu;
export function recall(db, thread, before, input, recent, line) {
  if (!input || before <= thread.since + 1 || sensitive(input)) return [];
  const period = historyWindow(input, db.now());
  const store = adapter(db, thread, before, line, period);
  const recentIds = recent.map(m => String(m.n));
  const result = precheckConversation(store, {
    sessionId: thread.id,
    userText: cues.test(input) || period ? '之前 ' + input : input,
    frontContextMessageIds: recentIds,
    currentMessageIds: [String(before)],
  });
  const taken = new Set(recentIds);
  const context = [];
  function include(m, snippet) {
    if (!m || taken.has(String(m.n)) || context.length >= 7) return;
    taken.add(String(m.n));
    const raw = content(m);
    const value = snippet ? (raw.length <= 650 ? raw : snippet) : snippetAround(raw, 0, 180);
    context.push({ who: m.role, time: formatMessageTime(m.ts), message: m.n, text: value, match: !!snippet });
  }
  const hits = [];
  for (const p of result.pointers) {
    const hit = store.byId.get(Number(p.messageId));
    if (!hit) continue;
    hits.push(hit);
    include(hit, p.snippet);
  }
  if (!hits.length && period && /说过|聊|谈过|讨论|回顾|原话|提过|安排了|做了/u.test(input)) {
    for (const m of store.read("m.role='user'").slice(0, 3)) include(m, snippetAround(content(m), 0, 160));
  }
  for (const hit of hits) {
    const near = store.read('m.n BETWEEN ? AND ?', hit.n - 1, hit.n + 1);
    for (const m of near) if (Math.abs(m.ts - hit.ts) <= 15 * 60000) include(m);
  }
  return context.sort((a, b) => a.message - b.message);
}
