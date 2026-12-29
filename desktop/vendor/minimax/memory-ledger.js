// Generated from MiniMax Code memory-ledger.ts (MIT). See LICENSE and NOTICE here.
// MiniMax Code 0.8.5 · MIT · see LICENSE and NOTICE alongside this file.
// https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/
// Paths below are under local-runtime-v2/src/service unless specified.
// Direct extracts with host imports replaced by Galama's scoped SQLite adapter.

import { estimateCharsToTokensCjkAware } from './recall-core.js';






// working-state/contracts.ts
export const WORKING_STATE_KINDS = [
  'correction',
  'constraint',
  'open_question',
  'context_gap',
]         ;

export const WORKING_STATE_STATUSES = ['active', 'superseded', 'done']         ;

const WORKING_STATE_CLOSE_REASONS = ['done', 'answered', 'withdrawn', 'expired']         ;

/** Who wrote an entry: the front conversation, the compactor, or the user in "近期约定". */

/** Who made a change; `system` closes expired entries. */


/** Closed entries stay in the injected ledger, marked closed, for this long (13.3). */
export const CLOSED_ENTRY_INJECTION_MS = 7 * 24 * 60 * 60 * 1000;

// working-state/contracts.ts
/** The display message an entry came from. */

































// working-state/contracts.ts







// working-state/entries.ts
/** Present only when set: nullable columns become optional fields. */
function optional                     (key   , value                      )                   {
  return (value === null || value === undefined || value === '' ? {} : { [key]: value })

   ;
}

function rowSource(row                 )                              {
  if (!row.sourceMessageId) return undefined;
  return {
    ...optional('sessionId', row.sourceSessionId),
    messageId: row.sourceMessageId,
    atMs: row.sourceAtMs ?? row.createdAtMs,
  };
}

/** The closing fields of a row; an active row past its expiry reads as expired. */
function rowClosure(row                 , nowMs        ) {
  const expiredAt =
    row.status === 'active' && row.expiresAtMs !== null && row.expiresAtMs <= nowMs
      ? row.expiresAtMs
      : undefined;
  if (expiredAt === undefined)
    return {
      status: row.status,
      ...optional('closeReason', row.closeReason),
      ...optional('closeNote', row.closeNote),
      updatedBy: row.updatedBy,
      updatedAtMs: row.updatedAtMs,
      ...optional('closedAtMs', row.closedAtMs),
    };
  return {
    status: 'done'         ,
    closeReason: 'expired'         ,
    updatedBy: 'system'         ,
    updatedAtMs: Math.max(row.updatedAtMs, expiredAt),
    closedAtMs: expiredAt,
  };
}

/**
 * The stored row as callers see it. An active entry past its expiry reads as expired even
 * before the sweep writes it, so a read never shows a stale constraint and never writes.
 */
export function toWorkingStateEntry(row                 , nowMs        )                    {
  const source = rowSource(row);
  return {
    id: row.id,
    kind: row.kind,
    scope: row.scope,
    text: row.text,
    ...optional('replaces', row.replaces),
    ...optional('expiresAtMs', row.expiresAtMs),
    ...optional('supersedes', row.supersedes),
    ...(source ? { source } : {}),
    author: row.author,
    inferred: row.inferred,
    ...optional('handoffAtMs', row.handoffAtMs),
    createdAtMs: row.createdAtMs,
    ...rowClosure(row, nowMs),
  };
}

// coordinator-text/state-block.ts



/** The fields of a ledger entry the model reads. */
















const KIND_LABEL                             = {
  correction: '纠正',
  constraint: '约束',
  open_question: '待答问题',
  context_gap: '已定事项',
};
const CLOSE_LABEL                                    = {
  done: '已完成',
  answered: '已回答',
  withdrawn: '已撤回',
  expired: '已到期',
};
/** Header sections in injection order. */
const SECTIONS                                                             = [
  { title: '纠正与约束', kinds: ['correction', 'constraint'] },
  { title: '待答问题', kinds: ['open_question'] },
  { title: '已定事项', kinds: ['context_gap'] },
];
/** What the closing note is, by close reason. */
const NOTE_LABEL                                    = {
  done: '说明',
  answered: '回答',
  withdrawn: '撤回原因',
  expired: '说明',
};

// coordinator-text/state-block.ts
export function ledgerLocalTime(ms        )         {
  const d = new Date(ms);
  const pad = (n        ) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function closeNote(entry                 )         {
  return entry.status === 'done' && entry.closeNote
    ? `${NOTE_LABEL[entry.closeReason ?? 'done']}：${entry.closeNote}`
    : '';
}

function closedMark(entry                 )         {
  return entry.status === 'done'
    ? `【已关闭：${entry.closeReason ? CLOSE_LABEL[entry.closeReason] : CLOSE_LABEL.done}】`
    : '';
}

/** One entry as the model reads it: ID, kind, text and the fields that change how to act. */
function formatLedgerEntry(entry                 )         {
  const details = [
    closeNote(entry),
    entry.scope === 'global' ? '' : `事项 ${entry.scope.slice('space:'.length)}`,
    entry.replaces ? `不要再：${entry.replaces}` : '',
    entry.expiresAtMs === undefined ? '' : `到期 ${ledgerLocalTime(entry.expiresAtMs)}`,
    entry.inferred ? '推断' : '',
  ].filter(Boolean);
  return `[${entry.id}] ${closedMark(entry)}${KIND_LABEL[entry.kind]}：${entry.text}${details.length ? `（${details.join('；')}）` : ''}`;
}

function sectionLines(entries                            )           {
  const lines           = [];
  for (const section of SECTIONS) {
    const items = entries.filter((entry) => section.kinds.includes(entry.kind));
    if (!items.length) continue;
    lines.push(`${section.title}：`, ...items.map((entry) => `- ${formatLedgerEntry(entry)}`));
  }
  return lines;
}

/** The ledger section of a handoff header, with the count of entries cut for its share. */
export function ledgerHeaderText(entries                            , truncated        )         {
  if (!entries.length && !truncated) return '近期约定：无。';
  return [
    '近期约定（工作状态账本，按现行版本执行）：',
    ...sectionLines(entries),
    ...(truncated ? [ledgerOmittedLine(truncated)] : []),
  ].join('\n');
}

/** The line that stands for ledger entries cut for length, in a header or a full block. */
export function ledgerOmittedLine(count        )         {
  return `另有 ${count} 条因篇幅没有列出。`;
}

// working-state/render.ts
/**
 * Truncation tiers, cut first to last (13.4): closed entries, open questions, context gaps,
 * then corrections and constraints. Within a tier the oldest go first.
 */
const TRUNCATION_TIERS                                                     = [
  (entry) => entry.status !== 'active',
  (entry) => entry.kind === 'open_question',
  (entry) => entry.kind === 'context_gap',
  () => true,
];

/** @internal Exported only for focused tests. */
export function estimateWorkingStateTokens(text        )         {
  return estimateCharsToTokensCjkAware(text);
}

/**
 * Entries the model still sees: active ones, and closed ones for 7 days after closing,
 * marked closed (13.3). Superseded entries are represented by the entry that replaced them.
 */
export function isInjectedWorkingStateEntry(entry                   , nowMs        )          {
  if (entry.status === 'active') return true;
  if (entry.status !== 'done') return false;
  return nowMs - (entry.closedAtMs ?? entry.updatedAtMs) < CLOSED_ENTRY_INJECTION_MS;
}

function byAge(left                   , right                   )         {
  return left.createdAtMs - right.createdAtMs || left.id.localeCompare(right.id);
}

/** Removes entries tier by tier, oldest first, until `fits` holds; returns the kept and cut count. */
function truncateByTiers(
  entries                              ,
  fits                                                                    ,
)                                                                     {
  let kept = [...entries];
  let truncated = 0;
  for (const tier of TRUNCATION_TIERS) {
    for (const victim of kept.filter(tier)) {
      if (fits(kept, truncated)) break;
      kept = kept.filter((entry) => entry !== victim);
      truncated += 1;
    }
  }
  return { kept, truncated };
}

/**
 * The ledger part of a handoff header (12.9): injected entries in section order, cut to
 * `budgetTokens` by 13.4 with the cut count and the `working_state list` hint.
 */
export function renderWorkingStateHeader(
  entries                              ,
  input                                                           ,
)                            {
  const { kept, truncated } = truncateByTiers(
    entries.filter((entry) => isInjectedWorkingStateEntry(entry, input.nowMs)).sort(byAge),
    (candidates, cut) =>
      estimateWorkingStateTokens(ledgerHeaderText(candidates, cut)) <= input.budgetTokens,
  );
  const text = ledgerHeaderText(kept, truncated);
  return {
    text,
    entryIds: kept.map((entry) => entry.id),
    truncated,
    tokens: estimateWorkingStateTokens(text),
  };
}

// The main request carries a JSON array, using the same CJK estimator as
// the working ledger. Overflow is left in SQLite for the local memory editor.

const serializeMemory = (entries                        ) => JSON.stringify(entries.map(e => e.content));

// bunny/memory/format.ts
export const MAX_MEMORY_TOKENS = 5000;

// bunny/memory/format.ts
export const overMemoryLimit = (text        ) => estimateCharsToTokensCjkAware(text) > MAX_MEMORY_TOKENS;

// bunny/memory/format.ts
/** Oldest first: by update date, then by entry number. The order eviction takes entries in. */
function oldestFirst                                               (entries              )      {
  const date = (a   , b   ) => Number(a.updated > b.updated) - Number(a.updated < b.updated);
  return [...entries].sort((a, b) => date(a, b) || Number(a.id.slice(2)) - Number(b.id.slice(2)));
}

/**
 * The main memory within the limit: the oldest entries leave first until the whole file fits,
 * whatever their type or basis. Entries keep their file order.
 */
export function fitMemory(entries                        )


  {
  const evicted                = [];
  const queue = oldestFirst(entries);
  let kept = [...entries];
  while (kept.length && overMemoryLimit(serializeMemory(kept))) {
    const oldest = queue.shift() ;
    evicted.push(oldest);
    kept = kept.filter((entry) => entry !== oldest);
  }
  return { kept, evicted };
}
