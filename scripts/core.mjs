// Only emit the MiniMax services we actually execute. No Drizzle or MCode host.
import { readFileSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { transformSync } from 'esbuild';

const dir = new URL('../desktop/vendor/minimax/', import.meta.url);
function read(name) {
  return readFileSync(new URL(name, dir), 'utf8').replaceAll('\r\n', '\n');
}
const originals = JSON.parse(read('core/sources.json'));
function source(name) {
  const text = read('core/' + name + '.ts');
  assert.equal(
    createHash('sha256').update(text).digest('hex'),
    originals[name].sha256,
    'Check MiniMax source: ' + name,
  );
  return text;
}
function block(s, from, to) {
  const a = s.indexOf(from),
    b = to ? s.indexOf(to, a + from.length) : s.length;
  assert(a >= 0 && b > a, 'Upstream boundary changed: ' + from);
  return s.slice(a, b);
}

// SQLite provides the catalog. The service and its DTO conversion are upstream.
const wl = source('workline');
const worklines =
  block(wl, 'function workline(', '/** Spaces live') + block(wl, 'export class BunnyWorklineService');
// Attachments in Galama are already validated and bound to a job by ID. Never
// accept arbitrary filesystem paths. Per-device concurrency may lower the ceiling.
const queue = block(source('queue'), 'export class AssignmentQueue')
  .replace('>= MAX_ACTIVE_ASSIGNMENTS;', '>= Math.min(this.options.limit, MAX_ACTIVE_ASSIGNMENTS);')
  .replace(
    'attachments: dispatchAttachments(attachmentPaths),',
    'attachments: checkedEmpty(attachmentPaths),',
  )
  .replace('await unreadableDispatchAttachments(attachments)', 'checkedEmpty(attachments)')
  .replace('content + missingTaskAttachments(missing)', 'content');
const labels = source('state-labels');
const brief = source('space-context');
const activity = source('activity');
// Keep the real session gate, state projection, model and permission service.
// The MiniMax-specific destructive reset and filesystem restore paths have no
// authority over ZCode. A fresh conversation is a local history boundary.
const service = source('bunny-service'),
  contract = source('bunny-contracts');
const entry = [
  "import {mkdir,readdir} from 'node:fs/promises';import {join} from 'node:path';",
  "const BUNNY_AGENT_NAME='galama',BUNNY_MAIN_MEMORY_PATH='galama.db';",
  'const resolveBunnyHomeDir=(dataDir:string)=>dataDir;',
  block(contract, 'export const BUNNY_TEMPLATE_VERSION', 'export interface BunnyWorkline'),
  block(contract, 'export class BunnyTaskModelInvalidError'),
  block(service, 'const PERMISSION_MODE_KEY', '  reset():'),
  block(service, '  withMainSession<T>', '  /** Read on every permission check'),
  block(service, '  async permissionMode()', '  setTaskModel('),
  block(service, '  private async serialize<T>', '/** Moves every home entry'),
].join('\n');
// Persist verdicts with the same transition rules as Bunny. Only its
// pure transitions run here. Storage and project access stay with the host.
const transitions = source('transitions'),
  gate = source('verdict-gate');
const verdicts = [
  source('verdict'),
  block(transitions, 'export const SKIP', 'type Skip'),
  'export const verdictTransitions={',
  block(transitions, '  startVerdictReview:', '  abandonVerdictReview:'),
  '};',
  block(transitions, 'function withoutKeys'),
  block(gate, 'export function verdictStatus', '/** What the verdict writes'),
  block(source('review-budget'), 'export const MAX_REVIEW_RETRIES', 'export function givenUpError'),
].join('\n');
// Keep Bunny's actual idle limits, ordering, lock checks, refusal and backoff.
// Our model returns a string in memory. It never receives a file tool or path.
const tidy = source('space-tidy');
const upkeep = [
  "import {InputError as ArtifactCatalogError} from '../../shared/spec.mjs';",
  "const spaceContextTooLong=(_,max)=>'事项简报最多 '+max+' 字。', SPACE_CONTEXT_SUMMARY_TAG='请去掉简报中的结束标记。';",
  'export class WriteReviewBlockedError extends Error {}',
  block(source('memory-triggers'), 'const IDLE_MS', '/**').replace('const IDLE_MS', 'export const IDLE_MS'),
  block(brief, 'export const SPACE_CONTEXT_SUMMARY_LIMIT', '/**\n * How much'),
  block(brief, 'export function validateSpaceContextSummary', '/** One section'),
  block(brief, 'const MARKDOWN_HEADING', '/**\n * Replaces each'),
  block(brief, 'export function spaceContextLockedSection', '/** Joins parts'),
  block(brief, 'function trimBlankEdges', '/**'),
  block(tidy, 'const BACKOFF_BASE_MS', 'const workDir = await mkdtemp').replace(
    'const MIN_PASS_INTERVAL_MS',
    'export const MIN_PASS_INTERVAL_MS',
  ),
  'const result = await this.options.model.run({ summary:target.summary, briefing:briefing(target), signal:this.abort.signal });',
  block(
    tidy,
    "if (this.abort.signal.aborted) return 'stopped';\n      if (result.status",
    '    } finally {\n      await rm',
  ).replace(/const summary = parseSpaceContext\([^\n]+/, 'const summary = result.summary;'),
  block(tidy, '  }\n  private backOff', "/** The model's file tools"),
].join('\n');
const sourceText = [
  // The host stores only retained tab titles and public locations. Leave
  // the MiniMax skills loader and its digest cache out of this build.
  block(source('browser-state'), 'export class BrowserTurnContextStore')
    .replace(/export function normalizeInAppBrowserTabs[^]*?\n}/, '')
    .replace('export function listInAppBrowserTabs', 'function listInAppBrowserTabs'),
  upkeep,
  "import { createHash } from 'node:crypto'; import path from 'node:path';",
  block(activity, 'export function activityFromMessage', '/** Live assistant output'),
  block(activity, 'function toolArguments'),
  block(
    source('contracts'),
    'export const EXECUTING_ASSIGNMENT_STATES',
    'export interface AssignmentStallSignal',
  ),
  'function checkedEmpty(paths) { if (paths.length) throw new Error("Use a registered Galama attachment"); return []; }',
  entry,
  queue,
  worklines,
  verdicts,
  block(source('labels'), 'export function scheduleSpacePrefix'),
  block(source('schedule'), 'const SPACE_MARKER'),
  block(labels, 'export function taskRow', '/** Why a running task'),
  block(source('task-delta'), 'const MAX_TASK_ROWS'),
  block(source('icon'), 'export function isProjectIconText', 'export function parseProjectIcon'),
  block(source('reaction'), 'const EMOJI'),
  block(brief, 'export function spaceContextRevision', '/**'),
  block(brief, 'export function spaceContextExcerpt'),
  block(labels, 'export const STATE_NONE', '/**'),
  block(labels, 'export const CONTEXT_PREAMBLE_HEADING', '// The working-state ledger').replace(
    /的 context\.md 被改过[\s\S]*?;\n  return changedSections/,
    '的事项简报已更新`;\n  return changedSections',
  ),
  block(source('context-delta'), 'const SPACE_KEY'),
  block(source('cron'), 'export function toSchedulerSchedule', 'export function toCronSchedule'),
  block(source('scheduler'), 'function hasReachedMaxRuns', 'function normalizeSchedule').replace(
    'function hasReachedMaxRuns',
    'export function hasReachedMaxRuns',
  ),
  block(source('scheduler'), 'function normalizeCronSchedule', 'function parseJobRow').replace(
    'function normalizeCronSchedule',
    'export function normalizeCronSchedule',
  ),
].join('\n');
// The original ranker, token budgets, cursor, time parsing and context
// windows run unchanged. Only Drizzle row access is replaced by the host's
// conversation-scoped, in-memory index. Retokenize the eight snippets on demand.
const feedback = source('feedback-report');
const search = source('search'),
  reader = source('search-read'),
  budget = source('round-budget');
const conversation = [
  "import {createHash} from 'node:crypto';",
  "import {defaultSearchTokenizer,estimateCharsToTokensCjkAware,formatMessageTime,snippetAround} from './recall-core.js';",
  "const SEARCH_ERROR={cursor:'这组搜索条件和页码不匹配。'},searchDateInvalid=()=> '日期无效。';",
  source('onboarding'),
  // Only the triage window and classifier. Never collect the upstream raw
  // transcripts, session trees, files, traces, or machine identifiers.
  block(feedback, 'const BUNNY_FEEDBACK_WINDOW_MS', '/** Leaves Electron'),
  block(feedback, 'function candidateReason(', 'type SessionReportManifest'),
  'export { BUNNY_FEEDBACK_WINDOW_MS, candidateReason };',
  block(budget, 'export const BUNNY_UNCOUNTED_TOOLS', 'const BUNNY_REVIEW_ROUND_REMIND_AT'),
  block(budget, 'const BUNNY_ROUND_BLOCK_AT', '/** What the user reads').replace(
    "const DISPATCH_TOOL = 'assignment_create';",
    '',
  ),
  block(budget, 'const uncountedTools', 'export interface BunnyRoundBudgetTurnSummary'),
  block(budget, 'function stepRounds(', 'function turnKey('),
  'export { stepRounds, BUNNY_ROUND_REMIND_AT,BUNNY_ROUND_BLOCK_AT };',
  block(source('search-query'), 'export type SearchColumn'),
  block(search, 'interface Stage', 'function rankedRows('),
  'function rankedRows(db,input,stage,nowMs){const rows=db.rank(input,toMatchExpression(stage.column,stage.query),stage);',
  block(search, 'return rows\n    .map((row) => ({', '/** Space and task'),
  block(search, 'function hitsOf(', 'const docs = messageSearchDocs;'),
  'const rows=db.hits(page.map(r=>r.id));',
  block(search, 'const byId = new Map(rows.map', 'function firstHitOffset('),
  'function firstHitOffset(row,column,matches,tokenizer){return tokenizer[column](row.body).find(t=>matches(t.text))?.start??0;}',
  block(search, 'function byMonth('),
  block(reader, 'export const READ_TOKEN_BUDGET', '/** Rows scanned'),
  block(reader, 'const CJK_TOKEN =', '/** @internal'),
  block(reader, 'function chunkTarget('),
  block(source('conversation'), 'const DATE_ONLY ='),
  block(source('asset-read'), 'const ASSET_ID =', '/**\n * Bunny reads'),
  block(source('asset-read'), 'function readPathArgument('),
  'export { chunkTarget, fitNeighbours, optionalTime, readPathArgument };',
].join('\n');

function emit(file, text) {
  const js =
    '// MiniMax Code 0.8.5 (MIT). Generated by scripts/core.mjs. See NOTICE.md.\n' +
    transformSync(text, {
      loader: 'ts',
      format: 'esm',
      target: 'node24',
      charset: 'utf8',
      legalComments: 'none',
    }).code;
  if (process.argv.includes('--write')) writeFileSync(new URL(file, dir), js);
  else assert.equal(read(file), js, 'Run node scripts/core.mjs --write');
}
emit('bunny-core.js', sourceText);
emit('conversation.js', conversation);
