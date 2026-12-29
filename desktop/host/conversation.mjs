// A read lease is valid for one local turn. The model can only expand IDs
// already shown in a hit or a recall pointer, never a path or a raw SQL filter.
import { setImmediate as yieldTurn } from 'node:timers/promises';
import {
  searchMessages,
  chunkTarget,
  fitNeighbours,
  optionalTime,
  SearchCursorError,
} from '../vendor/minimax/conversation.js';
import { formatMessageTime } from '../vendor/minimax/recall-core.js';
import { content, filterHistory, usable, prepareIndex } from './recall.mjs';
import { ensure, InputError, text } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';
import { assetReader } from './assets.mjs';

const invalid = '当前对话或记忆范围发生变化，请重新发送。';
const roleOf = row =>
  row.role === 'user' ? 'user' : row.kind && row.kind !== 'turn' ? 'report' : 'assistant';
const reportId = row => (roleOf(row) === 'report' ? row.job : undefined);
const select =
  "SELECT m.*,j.kind FROM messages m LEFT JOIN jobs j ON j.id=m.job WHERE m.space=? AND m.n>? AND m.n<? AND m.role IN ('user','assistant')";
function readable(row) {
  const name = JSON.parse(row.extra).filename;
  return {
    message_id: String(row.n),
    role: roleOf(row),
    time: formatMessageTime(row.ts),
    task_id: reportId(row),
    text: row.body,
    attachments: name ? [{ file_name: name }] : undefined,
  };
}

export function conversation(db, thread, before, context, { epoch, scope, signal, goal }) {
  const line = context.memoryLine;
  const seen = new Map(context.recall.map(m => [m.message, m.time]));
  let used = false;
  const cursors = new Set();
  const boundary = [thread.id, thread.since, before];
  const guard = () => {
    signal.throwIfAborted();
    ensure(
      db.settings().memory && db.epoch(thread.id) === epoch && db.thread(thread.id).since === thread.since,
      invalid,
    );
  };
  const records = (sql, params, strict) => {
    const rows = filterHistory(db, db.all(select + sql, ...boundary, ...params).filter(usable), line);
    if (!strict || !rows.length) return rows;
    const match = db.db.prepare(
      "SELECT 1 FROM messages m LEFT JOIN jobs j ON j.id=m.job LEFT JOIN line_messages l ON l.n=CASE WHEN j.kind='turn' THEN json_extract(j.payload,'$.n') ELSE m.n END WHERE m.n=? AND coalesce(l.line,json_extract(j.payload,'$.line'))=?",
    );
    return rows.filter(m => match.get(m.n, strict));
  };
  const selectIds = (ids, strict) =>
    records(' AND m.n IN (SELECT value FROM json_each(?))', [JSON.stringify(ids)], strict);
  const mark = row => seen.set(Number(row.message_id), row.time);
  const assets = assetReader(db, thread, before, goal, ids => selectIds(ids, line));
  const opened = new Map();
  function read({ message_id, offset = 0, around = 1 }) {
    const id = Number(message_id);
    ensure(Number.isSafeInteger(id) && seen.has(id), '请先用检索结果中的 message_id 选择原文。');
    const [row] = selectIds([id]);
    ensure(row, '原文不在这次对话范围内。');
    ensure(
      Number.isSafeInteger(offset) &&
        offset >= 0 &&
        offset < Math.max(1, row.body.length) &&
        !/[\uDC00-\uDFFF]/u.test(row.body.charAt(offset)),
      '请用上次返回的 next_offset 续读。',
    );
    ensure(Number.isInteger(around) && around >= 0 && around <= 3, '相邻条数应在 0 到 3 之间。');
    const side = where =>
      around
        ? records(' AND m.n' + where + ' LIMIT 200', [id])
            .slice(0, around)
            .map(readable)
        : [];
    const result = fitNeighbours(
      chunkTarget(readable(row), offset),
      side('<? ORDER BY m.n DESC'),
      side('>? ORDER BY m.n'),
    );
    for (const item of [...result.before, ...result.after]) mark(item);
    return result;
  }
  async function search({ query, since, until, role, task, space, cursor }) {
    const q = text(query, 200, '检索词');
    ensure(!sensitive(q), '请去掉敏感信息后再查。');
    ensure(!role || ['user', 'assistant', 'report'].includes(role), '角色无效。');
    const matter = space ? scope.selected[Number(space) - 1]?.id : undefined;
    ensure(!space || (matter && (!line || matter === line)), '请选当前可用的事项编号。');
    ensure(!cursor || cursors.has(cursor), '请使用这次检索提供的页码。');
    const dates = {};
    try {
      Object.assign(dates, optionalTime('since', since, false), optionalTime('until', until, true));
    } catch {
      throw new InputError('请按 YYYY-MM-DD 填写日期。');
    }
    ensure(!(dates.since > dates.until), '开始日期不能晚于结束日期。');
    let index;
    // Yield between slices while warming a large or newly opened conversation.
    let previous;
    while (before > thread.since + 1) {
      guard();
      const data = prepareIndex(db, thread, before);
      if (previous && previous !== data) {
        index = null;
        break;
      }
      previous = data;
      index = data.index;
      if (!index || data.cursor >= before - 1) break;
      await yieldTurn();
    }
    const store = {
      rank(input, expression, stage) {
        let ranked;
        if (index)
          ranked = index
            .prepare(
              'SELECT rowid AS id,bm25(corpus) AS rank FROM corpus WHERE corpus MATCH ? AND rowid>? AND rowid<?',
            )
            .all(expression, thread.since, before);
        else {
          // Builds without FTS5 use literal phrases with the same AND/OR stages.
          const phrases = stage.query.keywords.map(k => k.text);
          const where = phrases
            .map(
              (_, i) =>
                (i ? ' ' + stage.query.operators[i - 1] + ' ' : '') +
                "instr(lower(m.body||' '||coalesce(json_extract(m.extra,'$.filename'),'')),lower(?))",
            )
            .join('');
          ranked = db.all(
            'SELECT m.n AS id,-1 AS rank FROM messages m WHERE m.space=? AND m.n>? AND m.n<? AND (' +
              where +
              ')',
            ...boundary,
            ...phrases,
          );
        }
        const rows = [];
        for (let i = 0; i < ranked.length; i += 128) {
          const page = ranked.slice(i, i + 128);
          const ranks = new Map(page.map(r => [r.id, r.rank]));
          for (const r of selectIds([...ranks.keys()], matter)) {
            if (
              r.ts < input.since ||
              r.ts > input.until ||
              (role && roleOf(r) !== role) ||
              (task && reportId(r) !== task)
            )
              continue;
            rows.push({ id: r.n, createdAtMs: r.ts, rank: ranks.get(r.n) });
          }
        }
        return rows;
      },
      hits(ids) {
        return selectIds(ids, matter).map(r => ({
          id: r.n,
          messageId: String(r.n),
          role: roleOf(r),
          taskId: reportId(r),
          createdAtMs: r.ts,
          body: content(r),
        }));
      },
    };
    const page = searchMessages(store, {
      sessionId: thread.id,
      query: q,
      nowMs: db.now(),
      ...dates,
      spaceId: matter,
      taskId: task || undefined,
      role: role || undefined,
      cursor,
    });
    for (const hit of page.hits) {
      mark(hit);
      const entries = assets?.expose(Number(hit.message_id));
      if (entries?.length === 1) hit.attachment = entries[0];
      else if (entries?.length) hit.attachments = entries;
    }
    if (page.next_cursor) cursors.add(page.next_cursor);
    return page;
  }
  return {
    assets: assets?.items,
    get used() {
      return used;
    },
    async call(name, args) {
      guard();
      used = true;
      try {
        ensure(args && typeof args === 'object', '请检查检索参数。');
        if (name === 'conversation_search') return await search(args);
        if (name === 'conversation_read') return read(args);
        if (name === 'read' && assets) {
          const result = assets.read(args);
          mark(result);
          opened.set(Number(result.message_id), result.file_name);
          return result;
        }
        throw new InputError('没有这项对话工具。');
      } catch (error) {
        guard();
        if (error instanceof InputError || error instanceof SearchCursorError)
          return { error: error.message };
        throw error;
      }
    },
    sources(ids) {
      guard();
      const entries = [...new Set([...opened.keys(), ...(Array.isArray(ids) ? ids : [])])]
        .filter(n => Number.isSafeInteger(n) && seen.has(n))
        .slice(0, 8);
      if (!entries.length) return;
      return entries.map((message, i) => ({
        message,
        title:
          (opened.has(message) ? '已读附件 · ' + opened.get(message) : '原文 ' + (i + 1)) +
          ' · ' +
          seen.get(message),
      }));
    },
  };
}
