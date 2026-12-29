// MiniMax Code 0.8.5 · MIT · see LICENSE and NOTICE alongside this file.
// https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/
// Paths below are under local-runtime-v2/src/service unless specified.
// Direct extracts with host imports replaced by Galama's scoped SQLite adapter.

import { estimateCharsToTokensCjkAware } from './recall-core.js';
type WorkingStateRow = WorkingStateEntry & {
  sourceMessageId?: string;
  sourceSessionId?: string;
  sourceAtMs?: number;
};

// working-state/contracts.ts
export const WORKING_STATE_KINDS = [
  'correction',
  'constraint',
  'open_question',
  'context_gap',
] as const;
export type WorkingStateKind = (typeof WORKING_STATE_KINDS)[number];
export const WORKING_STATE_STATUSES = ['active', 'superseded', 'done'] as const;
type WorkingStateStatus = (typeof WORKING_STATE_STATUSES)[number];
const WORKING_STATE_CLOSE_REASONS = ['done', 'answered', 'withdrawn', 'expired'] as const;
export type WorkingStateCloseReason = (typeof WORKING_STATE_CLOSE_REASONS)[number];
/** Who wrote an entry: the front conversation, the compactor, or the user in "近期约定". */
export type WorkingStateAuthor = 'front' | 'compactor' | 'user';
/** Who made a change; `system` closes expired entries. */
export type WorkingStateActor = WorkingStateAuthor | 'system';

/** Closed entries stay in the injected ledger, marked closed, for this long (13.3). */
export const CLOSED_ENTRY_INJECTION_MS = 7 * 24 * 60 * 60 * 1000;

// working-state/contracts.ts
/** The display message an entry came from. */
export interface WorkingStateSource {
  readonly sessionId?: string;
  readonly messageId: string;
  readonly atMs: number;
}

export interface WorkingStateEntry {
  readonly id: string;
  readonly kind: WorkingStateKind;
  /** `global`, or `space:<id>` for a `context_gap`. */
  readonly scope: string;
  readonly text: string;
  /** `correction` only: the rejected earlier way of doing it. */
  readonly replaces?: string;
  readonly expiresAtMs?: number;
  /** The entry this one replaced. */
  readonly supersedes?: string;
  readonly status: WorkingStateStatus;
  readonly closeReason?: WorkingStateCloseReason;
  /** Why it was closed, in words: the user's answer, or why a rule no longer applies. */
  readonly closeNote?: string;
  readonly source?: WorkingStateSource;
  readonly author: WorkingStateAuthor;
  /** Written by the compactor and not yet confirmed by the user. */
  readonly inferred: boolean;
  readonly updatedBy: WorkingStateActor;
  /** When a handoff header first carried the entry. */
  readonly handoffAtMs?: number;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly closedAtMs?: number;
}

// working-state/contracts.ts
export interface WorkingStateHeaderSection {
  readonly text: string;
  readonly entryIds: readonly string[];
  readonly truncated: number;
  readonly tokens: number;
}

// working-state/entries.ts
/** Present only when set: nullable columns become optional fields. */
function optional<K extends string, V>(key: K, value: V | null | undefined): { [P in K]?: V } {
  return (value === null || value === undefined || value === '' ? {} : { [key]: value }) as {
    [P in K]?: V;
  };
}

function rowSource(row: WorkingStateRow): WorkingStateEntry['source'] {
  if (!row.sourceMessageId) return undefined;
  return {
    ...optional('sessionId', row.sourceSessionId),
    messageId: row.sourceMessageId,
    atMs: row.sourceAtMs ?? row.createdAtMs,
  };
}

/** The closing fields of a row; an active row past its expiry reads as expired. */
function rowClosure(row: WorkingStateRow, nowMs: number) {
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
    status: 'done' as const,
    closeReason: 'expired' as const,
    updatedBy: 'system' as const,
    updatedAtMs: Math.max(row.updatedAtMs, expiredAt),
    closedAtMs: expiredAt,
  };
}

/**
 * The stored row as callers see it. An active entry past its expiry reads as expired even
 * before the sweep writes it, so a read never shows a stale constraint and never writes.
 */
export function toWorkingStateEntry(row: WorkingStateRow, nowMs: number): WorkingStateEntry {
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
type LedgerKind = 'correction' | 'constraint' | 'open_question' | 'context_gap';
type LedgerCloseReason = 'done' | 'answered' | 'withdrawn' | 'expired';

/** The fields of a ledger entry the model reads. */
export interface LedgerEntryText {
  readonly id: string;
  readonly kind: LedgerKind;
  /** `global`, or `space:<id>`. */
  readonly scope: string;
  readonly text: string;
  readonly replaces?: string;
  readonly expiresAtMs?: number;
  readonly supersedes?: string;
  readonly status: 'active' | 'superseded' | 'done';
  readonly closeReason?: LedgerCloseReason;
  readonly closeNote?: string;
  readonly inferred: boolean;
  readonly updatedBy: 'front' | 'compactor' | 'user' | 'system';
}

const KIND_LABEL: Record<LedgerKind, string> = {
  correction: '纠正',
  constraint: '约束',
  open_question: '待答问题',
  context_gap: '已定事项',
};
const CLOSE_LABEL: Record<LedgerCloseReason, string> = {
  done: '已完成',
  answered: '已回答',
  withdrawn: '已撤回',
  expired: '已到期',
};
/** Header sections in injection order. */
const SECTIONS: readonly { title: string; kinds: readonly LedgerKind[] }[] = [
  { title: '纠正与约束', kinds: ['correction', 'constraint'] },
  { title: '待答问题', kinds: ['open_question'] },
  { title: '已定事项', kinds: ['context_gap'] },
];
/** What the closing note is, by close reason. */
const NOTE_LABEL: Record<LedgerCloseReason, string> = {
  done: '说明',
  answered: '回答',
  withdrawn: '撤回原因',
  expired: '说明',
};

// coordinator-text/state-block.ts
export function ledgerLocalTime(ms: number): string {
  const d = new Date(ms);
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

function closeNote(entry: LedgerEntryText): string {
  return entry.status === 'done' && entry.closeNote
    ? `${NOTE_LABEL[entry.closeReason ?? 'done']}：${entry.closeNote}`
    : '';
}

function closedMark(entry: LedgerEntryText): string {
  return entry.status === 'done'
    ? `【已关闭：${entry.closeReason ? CLOSE_LABEL[entry.closeReason] : CLOSE_LABEL.done}】`
    : '';
}

/** One entry as the model reads it: ID, kind, text and the fields that change how to act. */
function formatLedgerEntry(entry: LedgerEntryText): string {
  const details = [
    closeNote(entry),
    entry.scope === 'global' ? '' : `事项 ${entry.scope.slice('space:'.length)}`,
    entry.replaces ? `不要再：${entry.replaces}` : '',
    entry.expiresAtMs === undefined ? '' : `到期 ${ledgerLocalTime(entry.expiresAtMs)}`,
    entry.inferred ? '推断' : '',
  ].filter(Boolean);
  return `[${entry.id}] ${closedMark(entry)}${KIND_LABEL[entry.kind]}：${entry.text}${details.length ? `（${details.join('；')}）` : ''}`;
}

function sectionLines(entries: readonly LedgerEntryText[]): string[] {
  const lines: string[] = [];
  for (const section of SECTIONS) {
    const items = entries.filter((entry) => section.kinds.includes(entry.kind));
    if (!items.length) continue;
    lines.push(`${section.title}：`, ...items.map((entry) => `- ${formatLedgerEntry(entry)}`));
  }
  return lines;
}

/** The ledger section of a handoff header, with the count of entries cut for its share. */
export function ledgerHeaderText(entries: readonly LedgerEntryText[], truncated: number): string {
  if (!entries.length && !truncated) return '近期约定：无。';
  return [
    '近期约定（工作状态账本，按现行版本执行）：',
    ...sectionLines(entries),
    ...(truncated ? [ledgerOmittedLine(truncated)] : []),
  ].join('\n');
}

/** The line that stands for ledger entries cut for length, in a header or a full block. */
export function ledgerOmittedLine(count: number): string {
  return `另有 ${count} 条因篇幅没有列出。`;
}

// working-state/render.ts
/**
 * Truncation tiers, cut first to last (13.4): closed entries, open questions, context gaps,
 * then corrections and constraints. Within a tier the oldest go first.
 */
const TRUNCATION_TIERS: readonly ((entry: WorkingStateEntry) => boolean)[] = [
  (entry) => entry.status !== 'active',
  (entry) => entry.kind === 'open_question',
  (entry) => entry.kind === 'context_gap',
  () => true,
];

/** @internal Exported only for focused tests. */
export function estimateWorkingStateTokens(text: string): number {
  return estimateCharsToTokensCjkAware(text);
}

/**
 * Entries the model still sees: active ones, and closed ones for 7 days after closing,
 * marked closed (13.3). Superseded entries are represented by the entry that replaced them.
 */
export function isInjectedWorkingStateEntry(entry: WorkingStateEntry, nowMs: number): boolean {
  if (entry.status === 'active') return true;
  if (entry.status !== 'done') return false;
  return nowMs - (entry.closedAtMs ?? entry.updatedAtMs) < CLOSED_ENTRY_INJECTION_MS;
}

function byAge(left: WorkingStateEntry, right: WorkingStateEntry): number {
  return left.createdAtMs - right.createdAtMs || left.id.localeCompare(right.id);
}

/** Removes entries tier by tier, oldest first, until `fits` holds; returns the kept and cut count. */
function truncateByTiers(
  entries: readonly WorkingStateEntry[],
  fits: (kept: readonly WorkingStateEntry[], truncated: number) => boolean,
): { readonly kept: WorkingStateEntry[]; readonly truncated: number } {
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
  entries: readonly WorkingStateEntry[],
  input: { readonly nowMs: number; readonly budgetTokens: number },
): WorkingStateHeaderSection {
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
type MemoryEntry = { id: string; updated: number; content: string };
const serializeMemory = (entries: readonly MemoryEntry[]) => JSON.stringify(entries.map(e => e.content));

// bunny/memory/format.ts
export const MAX_MEMORY_TOKENS = 5000;

// bunny/memory/format.ts
export const overMemoryLimit = (text: string) => estimateCharsToTokensCjkAware(text) > MAX_MEMORY_TOKENS;

// bunny/memory/format.ts
/** Oldest first: by update date, then by entry number. The order eviction takes entries in. */
function oldestFirst<T extends Pick<MemoryEntry, 'id' | 'updated'>>(entries: readonly T[]): T[] {
  const date = (a: T, b: T) => Number(a.updated > b.updated) - Number(a.updated < b.updated);
  return [...entries].sort((a, b) => date(a, b) || Number(a.id.slice(2)) - Number(b.id.slice(2)));
}

/**
 * The main memory within the limit: the oldest entries leave first until the whole file fits,
 * whatever their type or basis. Entries keep their file order.
 */
export function fitMemory(entries: readonly MemoryEntry[]): {
  kept: MemoryEntry[];
  evicted: MemoryEntry[];
} {
  const evicted: MemoryEntry[] = [];
  const queue = oldestFirst(entries);
  let kept = [...entries];
  while (kept.length && overMemoryLimit(serializeMemory(kept))) {
    const oldest = queue.shift()!;
    evicted.push(oldest);
    kept = kept.filter((entry) => entry !== oldest);
  }
  return { kept, evicted };
}
