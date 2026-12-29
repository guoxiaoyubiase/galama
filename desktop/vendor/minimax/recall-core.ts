// MiniMax Code 0.8.5 · MIT · see LICENSE and NOTICE alongside this file.
// https://github.com/MiniMax-AI/minimax-code/tree/83d6ef829e74471eef2ab0adfac9fad361c71967/packages/
// Paths below are under local-runtime-v2/src/service unless specified.
// Direct extracts with host imports replaced by Galama's scoped SQLite adapter.

// session-system/messages/search-index/tokenizer.ts
/** One indexed token and its UTF-16 range in the source text. */
export interface SearchToken {
  readonly text: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The part of `Intl.Segmenter` the tokenizer uses; tests replace it.
 * @internal Exported only for focused tests.
 */
export interface WordSegmenter {
  segment(text: string): Iterable<{
    readonly segment: string;
    readonly index: number;
    readonly isWordLike?: boolean;
  }>;
}

export interface SearchTokenizer {
  /** Stored with every document; a change rebuilds the index in the background. */
  readonly version: string;
  /** False when the platform cannot split Chinese into words: only the single-character column is used. */
  readonly segmentsWords: boolean;
  /** Word-level tokens; empty when {@link segmentsWords} is false. */
  words(text: string): SearchToken[];
  /** Every CJK character on its own, other letter and digit runs whole. */
  chars(text: string): SearchToken[];
}

/** Bump when tokenizing or the indexed document text changes: the index is rebuilt. */
const TOKENIZER_FORMAT = 'v2';
const PROBE_TEXT = '我在南京市工作';
const TOKEN_RUN = /[\p{L}\p{N}\p{M}]+/gu;
const CJK = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const HAN_WORD = /^\p{Script=Han}{2,}$/u;

function isCjkCharacter(character: string): boolean {
  return CJK.test(character);
}

function createIntlSegmenter(): WordSegmenter | undefined {
  if (typeof Intl.Segmenter !== 'function') return undefined;
  return new Intl.Segmenter('zh', { granularity: 'word' });
}

/**
 * Detects at construction whether the segmenter really splits Chinese into words.
 * Packaged builds without full ICU data split it into single characters; those fall
 * back to the single-character column only (spec 15.4).
 * @internal Exported only for focused tests.
 */
export function createSearchTokenizer(
  createSegmenter: () => WordSegmenter | undefined = createIntlSegmenter,
  icuVersion: string = process.versions.icu ?? 'unknown',
): SearchTokenizer {
  const segmenter = probeSegmenter(createSegmenter);
  const words = segmenter ? `icu-${icuVersion}` : 'none';
  return {
    version: `${TOKENIZER_FORMAT};words=${words};chars=1`,
    segmentsWords: segmenter !== undefined,
    words: (text) => (segmenter ? wordTokens(segmenter, text) : []),
    chars: charTokens,
  };
}

let defaultTokenizer: SearchTokenizer | undefined;

/** Process-wide tokenizer; the platform check runs once. */
export function defaultSearchTokenizer(): SearchTokenizer {
  defaultTokenizer ??= createSearchTokenizer();
  return defaultTokenizer;
}

function probeSegmenter(create: () => WordSegmenter | undefined): WordSegmenter | undefined {
  try {
    const segmenter = create();
    if (!segmenter) return undefined;
    for (const { segment } of segmenter.segment(PROBE_TEXT)) {
      if (HAN_WORD.test(segment)) return segmenter;
    }
  } catch {
    // An unusable segmenter is the same as a missing one.
  }
  return undefined;
}

function wordTokens(segmenter: WordSegmenter, text: string): SearchToken[] {
  const tokens: SearchToken[] = [];
  for (const { segment, index, isWordLike } of segmenter.segment(text)) {
    if (isWordLike === false) continue;
    for (const match of segment.matchAll(TOKEN_RUN)) {
      const start = index + (match.index ?? 0);
      tokens.push({ text: match[0].toLowerCase(), start, end: start + match[0].length });
    }
  }
  return tokens;
}

function charTokens(text: string): SearchToken[] {
  const tokens: SearchToken[] = [];
  for (const match of text.matchAll(TOKEN_RUN)) {
    splitRun(match[0], match.index ?? 0, tokens);
  }
  return tokens;
}

/** Splits one letter/digit run: CJK characters one by one, the rest as whole runs. */
function splitRun(run: string, offset: number, tokens: SearchToken[]): void {
  let pending = -1;
  let position = 0;
  const flush = (end: number) => {
    if (pending < 0) return;
    tokens.push({
      text: run.slice(pending, end).toLowerCase(),
      start: offset + pending,
      end: offset + end,
    });
    pending = -1;
  };
  for (const character of run) {
    if (isCjkCharacter(character)) {
      flush(position);
      tokens.push({
        text: character,
        start: offset + position,
        end: offset + position + character.length,
      });
    } else if (pending < 0) {
      pending = position;
    }
    position += character.length;
  }
  flush(position);
}

// session-system/messages/search-index/search.ts
/**
 * A window of at most `limit` characters from the original text, centered on the
 * UTF-16 offset of the first hit; whitespace runs collapse, cut ends get an ellipsis.
 */
export function snippetAround(body: string, center: number, limit: number): string {
  const characters = Array.from(body);
  const centerIndex = Array.from(body.slice(0, center)).length;
  const room = limit - 2;
  const start = Math.max(0, Math.min(centerIndex - Math.floor(room / 2), characters.length - room));
  const end = Math.min(characters.length, start + room);
  const text = characters.slice(start, end).join('').replace(/\s+/gu, ' ').trim();
  return `${start > 0 ? '…' : ''}${text}${end < characters.length ? '…' : ''}`;
}

/** Local time, minute precision: what the user would say ("10 月 3 日下午那条"). */
export function formatMessageTime(ms: number): string {
  const date = new Date(ms);
  const pad = (value: number) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())} ${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

// packages/agent-modules/context-manager/src/count-tokens-body.ts
const CJK_RE =
  /[\u{3000}-\u{303F}\u{3040}-\u{30FF}\u{3400}-\u{4DBF}\u{4E00}-\u{9FFF}\u{F900}-\u{FAFF}\u{FF00}-\u{FFEF}\u{AC00}-\u{D7AF}\u{20000}-\u{2FA1F}]/u;

/**
 * CJK-aware char→token estimate. CJK / fullwidth code points consume roughly
 * one token each; other (mostly ASCII) text averages ~4 chars per token. This
 * is the fallback when the remote endpoint times out or fails — far closer to
 * truth for Chinese than the legacy `chars/4` which under-counts CJK 4-8x.
 */
export function estimateCharsToTokensCjkAware(text: string): number {
  if (!text) return 0;
  let cjk = 0;
  let other = 0;
  for (const ch of text) {
    if (CJK_RE.test(ch)) cjk += 1;
    else other += 1;
  }
  return cjk + Math.ceil(other / 4);
}

// Galama saves messages in n order. A single clock tick may contain several
// different turns, so the adapter uses n, not a wall clock, as the cutoff.
interface AppDb {
  before: number;
  phraseRows(phrase: string, term: string): TermMessage[];
}

const RECALL_POINTERS_HEADER = '可能相关的早前对话：';

// session-system/messages/search-index/terms.ts
export interface TermMessage {
  readonly messageId: string;
  readonly createdAtMs: number;
  readonly body: string;
}

/**
 * Messages of one Session whose documents contain `term` as an exact phrase, newest
 * first and at most `limit` distinct messages, all written before `beforeMs` when it is
 * given. The word column is tried first; a term the segmenter split differently from
 * the document falls back to the character column.
 */
export function findTermMessages(
  db: AppDb,
  input: {
    readonly sessionId: string;
    readonly term: string;
    readonly limit: number;
    readonly beforeMs?: number;
    readonly tokenizer?: SearchTokenizer;
  },
): TermMessage[] {
  const tokenizer = input.tokenizer ?? defaultSearchTokenizer();
  const columns = tokenizer.segmentsWords
    ? ([
        ['words', tokenizer.words(input.term)],
        ['chars', tokenizer.chars(input.term)],
      ] as const)
    : ([['chars', tokenizer.chars(input.term)]] as const);
  for (const [column, tokens] of columns) {
    if (tokens.length === 0) continue;
    const phrase = `${column} : "${tokens.map((token) => token.text).join(' ')}"`;
    const found = distinctMessages(
      db.phraseRows(phrase, input.term),
      input.limit,
    );
    if (found.length > 0) return found;
  }
  return [];
}

// session-system/messages/search-index/terms.ts
function distinctMessages(rows: readonly TermMessage[], limit: number): TermMessage[] {
  const seen = new Set<string>();
  const result: TermMessage[] = [];
  for (const row of rows) {
    if (seen.has(row.messageId)) continue;
    seen.add(row.messageId);
    result.push(row);
    if (result.length >= limit) break;
  }
  return result;
}

// coordinator-text/state-block.ts
export function recallPointerLine(pointer: {
  readonly messageId: string;
  readonly time: string;
  readonly snippet: string;
}): string {
  return `- [${pointer.messageId}] ${pointer.time} ${pointer.snippet}`;
}

// bunny/conversation-search/precheck.ts
export interface PrecheckPointer {
  /** Display message ID; `conversation_read` takes it. */
  readonly messageId: string;
  readonly time: string;
  readonly snippet: string;
}

interface PrecheckTrace {
  /** Rare-term candidates taken from the user's text. */
  readonly extractedTerms: number;
  /** Candidates rare enough in the index to count. */
  readonly rareTerms: number;
  readonly trusted: boolean;
  readonly pointers: number;
  readonly failed?: true;
}

export interface PrecheckResult {
  readonly pointers: readonly PrecheckPointer[];
  readonly trace: PrecheckTrace;
}

export interface PrecheckInput {
  readonly sessionId: string;
  readonly userText: string;
  /** Display message IDs already in the front context; they are never pointed to. */
  readonly frontContextMessageIds: ReadonlySet<string> | readonly string[];
  /**
   * Display message IDs of the message being sent. It may already be indexed;
   * neither it nor anything written at or after it is an earlier match.
   */
  readonly currentMessageIds?: readonly string[];
}

type TermKind = 'entity' | 'word';
interface Term {
  readonly text: string;
  readonly kind: TermKind;
}

const MAX_TERMS = 12;
const MAX_POINTERS = 3;
/** A term in more messages than this is not rare. */
const RARE_MAX_MESSAGES = 5;
/** An entity term in at most this many messages is very rare: one is enough. */
const VERY_RARE_MAX_MESSAGES = 2;
const POINTER_TOKEN_BUDGET = 400;
const POINTER_SNIPPET_CHARS = 120;
const RECALL_CUES = /之前|上次|那天|说过|定的|还记得/u;
const TASK_ID = /\b(?:tsk|mvs|ses|task)[_-][A-Za-z0-9_-]{3,}\b/giu;
const PATH = /(?:[A-Za-z]:)?(?:[\w.-]+[\\/])+[\w.-]+/gu;
const FILE_NAME = /\b[\w-]+\.[A-Za-z][A-Za-z0-9]{0,7}\b/gu;
const VERSION = /\bv?\d+(?:\.\d+){1,3}(?:-[\w.]+)?\b/giu;
const NUMBER = /\b\d{3,}\b/gu;
const IDENTIFIER = /\b[A-Za-z][A-Za-z0-9]*(?:[-_][A-Za-z0-9]+)+\b|\b[a-z]+[A-Z][A-Za-z0-9]*\b/gu;
const ASCII_WORD = /\b[A-Za-z]{4,}\b/gu;

const HAN_RUN = /\p{Script=Han}{2,}/gu;
const COMMON_WORDS = new Set([
  '之前',
  '上次',
  '那天',
  '说过',
  '定的',
  '还记得',
  '记得',
  '我们',
  '你们',
  '他们',
  '这个',
  '那个',
  '什么',
  '怎么',
  '怎么样',
  '为什么',
  '可以',
  '一下',
  '现在',
  '今天',
  '明天',
  '昨天',
  '还是',
  '就是',
  '已经',
  '没有',
  '因为',
  '所以',
  '但是',
  '如果',
  '然后',
  '时候',
  '一个',
  '这样',
  '那样',
  '问题',
  '东西',
  '知道',
  '觉得',
  '需要',
  '看看',
  '一起',
  '帮我',
  '那里',
  '这里',
]);
const COMMON_ASCII = new Set(['this', 'that', 'with', 'from', 'have', 'what', 'when', 'please']);

/**
 * Runtime pre-check of a user message (spec 15.7): no model call. Rare terms from the
 * text are looked up outside the front context; a message is trusted when it holds two
 * rare terms or one very rare entity (one rare term after a recall cue such as 之前).
 * Any failure returns no pointers, so the round goes on as if nothing was found.
 */
export function precheckConversation(
  db: AppDb,
  input: PrecheckInput,
  tokenizer: SearchTokenizer = defaultSearchTokenizer(),
): PrecheckResult {
  let extracted = 0;
  try {
    const terms = extractTerms(input.userText, tokenizer);
    extracted = terms.length;
    return lookUp(db, input, terms, tokenizer);
  } catch {
    return {
      pointers: [],
      trace: { extractedTerms: extracted, rareTerms: 0, trusted: false, pointers: 0, failed: true },
    };
  }
}

/** The pointer section of a delta block or a hidden pointer message; empty without pointers. */
export function renderPrecheckPointers(pointers: readonly PrecheckPointer[]): string {
  if (pointers.length === 0) return '';
  return [RECALL_POINTERS_HEADER, ...pointers.map(recallPointerLine)].join('\n');
}

function extractTerms(text: string, tokenizer: SearchTokenizer): Term[] {
  const terms = new Map<string, Term>();
  const add = (value: string, kind: TermKind) => {
    const key = value.toLowerCase();
    if (!terms.has(key) && terms.size < MAX_TERMS) terms.set(key, { text: value, kind });
  };
  let rest = text;
  for (const pattern of [TASK_ID, PATH, FILE_NAME, VERSION, NUMBER, IDENTIFIER]) {
    for (const match of rest.matchAll(pattern)) add(match[0], 'entity');
    // Parts of an entity (the words of pricing-engine) are not terms of their own.
    rest = rest.replace(pattern, ' ');
  }
  for (const match of rest.matchAll(ASCII_WORD)) {
    if (!COMMON_ASCII.has(match[0].toLowerCase())) add(match[0], 'word');
  }
  for (const word of chineseWords(rest, tokenizer)) add(word, 'word');
  return [...terms.values()];
}

function chineseWords(text: string, tokenizer: SearchTokenizer): string[] {
  const words = tokenizer.segmentsWords
    ? tokenizer.words(text).map((token) => token.text)
    : [...text.matchAll(HAN_RUN)].flatMap((match) => bigrams(match[0]));
  return words.filter((word) => HAN_WORD.test(word) && !COMMON_WORDS.has(word));
}

function bigrams(run: string): string[] {
  const characters = Array.from(run);
  return characters.slice(0, -1).map((character, index) => character + characters[index + 1]);
}

interface Candidate {
  readonly message: TermMessage;
  readonly terms: Term[];
}

function lookUp(
  db: AppDb,
  input: PrecheckInput,
  terms: readonly Term[],
  tokenizer: SearchTokenizer,
): PrecheckResult {
  const front = new Set(input.frontContextMessageIds);
  const candidates = new Map<string, Candidate>();
  const matches = earlierMatches(db, input, tokenizer);
  let rareTerms = 0;
  for (const term of terms) {
    const messages = matches(term);
    if (messages.length === 0 || messages.length > RARE_MAX_MESSAGES) continue;
    rareTerms += 1;
    const isVeryRare = term.kind === 'entity' && messages.length <= VERY_RARE_MAX_MESSAGES;
    for (const message of messages) {
      if (front.has(message.messageId)) continue;
      const candidate = candidates.get(message.messageId) ?? { message, terms: [] };
      candidate.terms.push(isVeryRare ? { ...term, kind: 'entity' } : { ...term, kind: 'word' });
      candidates.set(message.messageId, candidate);
    }
  }
  const cue = RECALL_CUES.test(input.userText);
  const trusted = [...candidates.values()]
    .filter((candidate) => isTrusted(candidate, cue))
    .sort(
      (left, right) =>
        right.terms.length - left.terms.length ||
        right.message.createdAtMs - left.message.createdAtMs,
    )
    .slice(0, MAX_POINTERS);
  const pointers = fitPointers(trusted);
  return {
    pointers,
    trace: {
      extractedTerms: terms.length,
      rareTerms,
      trusted: trusted.length > 0,
      pointers: pointers.length,
    },
  };
}

/**
 * Up to one more than the rare limit of the messages holding a term, written
 * before the message being sent. That message is usually indexed already, and
 * counting it would make every term of its own text look rare.
 */
function earlierMatches(
  db: AppDb,
  input: PrecheckInput,
  tokenizer: SearchTokenizer,
): (term: Term) => TermMessage[] {
  const beforeMs = db.before;
  return (term) =>
    findTermMessages(db, {
      sessionId: input.sessionId,
      term: term.text,
      limit: RARE_MAX_MESSAGES + 1,
      ...(beforeMs === undefined ? {} : { beforeMs }),
      tokenizer,
    });
}

function isTrusted(candidate: Candidate, cue: boolean): boolean {
  if (candidate.terms.some((term) => term.kind === 'entity')) return true;
  return candidate.terms.length >= (cue ? 1 : 2);
}

function fitPointers(candidates: readonly Candidate[]): PrecheckPointer[] {
  for (let limit = POINTER_SNIPPET_CHARS; ; limit -= 10) {
    const pointers = pointersWithin(candidates, limit);
    if (
      estimateCharsToTokensCjkAware(renderPrecheckPointers(pointers)) <= POINTER_TOKEN_BUDGET ||
      limit <= 20
    )
      return pointers;
  }
}

function pointersWithin(candidates: readonly Candidate[], limit: number): PrecheckPointer[] {
  return candidates.map(({ message, terms }) => ({
    messageId: message.messageId,
    time: formatMessageTime(message.createdAtMs),
    snippet: oneLine(message.body, firstTermOffset(message.body, terms), limit),
  }));
}

/**
 * The snippet, and how much original text it was cut from. A snippet that leaves
 * text out says so: cut ends alone read as a short complete message, and a model
 * that takes one for the whole message answers from the excerpt instead of reading
 * the original.
 */
function oneLine(body: string, center: number, limit: number): string {
  const snippet = snippetAround(body, center, limit).replace(/\s+/gu, ' ');
  const total = Array.from(body).length;
  return total > limit ? `${snippet}（原文 ${total} 字）` : snippet;
}

function firstTermOffset(body: string, terms: readonly Term[]): number {
  const lower = body.toLowerCase();
  const offsets = terms
    .map((term) => lower.indexOf(term.text.toLowerCase()))
    .filter((offset) => offset >= 0);
  return offsets.length ? Math.min(...offsets) : 0;
}
