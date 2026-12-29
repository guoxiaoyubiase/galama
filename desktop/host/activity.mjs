// The headless CLI writes one private JSONL rollout per attempt. Decode it
// once, including split UTF-8 records. Only model counters and bounded tool
// metadata leave this module. Tool requests are progress, never proof of work.
import { open, readdir } from 'node:fs/promises';
import { join, relative, resolve } from 'node:path';
import { activityFromMessage } from '../vendor/minimax/bunny-core.js';
import { sensitive } from '../shared/content.mjs';
import { ensure } from '../shared/spec.mjs';
import { inside } from './files.mjs';

const kinds = new Set(['Read', 'Write', 'Edit', 'Glob', 'Grep', 'MultiEdit']);
const verbs = { read: '请求读取', edit: '请求编辑', search: '检索项目' };
function activity(request) {
  const call = {
    tool_name: request.tool === 'MultiEdit' ? 'edit' : request.tool.toLowerCase(),
    tool_call_args: JSON.stringify({ path: request.target }),
  };
  const item = activityFromMessage({ tool_calls: [call] }, Date.now());
  if (!item || !verbs[item.kind]) return;
  const name = item.target?.replace(/[\x00-\x1f\u202a-\u202e\u2066-\u2069]/gu, '').slice(0, 60);
  return 'ZCode · ' + verbs[item.kind] + (name && name !== '.' ? ' ' + name : '');
}

export function trackActivity(base, scratch, model, progress, signal, afterEdit) {
  const dir = join(base, '.zcode', 'cli', 'rollout');
  const cursors = new Map();
  const result = { model, calls: 0, tokens: 0, tools: [], reads: [], requests: [] };
  let last, timer, poll;
  function record(bytes) {
    let item;
    try {
      item = JSON.parse(bytes.toString('utf8'));
    } catch {
      return;
    }
    if (item?.type !== 'model_io') return;
    const response = item.response,
      actual = response?.modelId;
    if (typeof actual !== 'string' || !(actual === model || actual.startsWith(model + '-'))) return;
    result.calls++;
    result.tokens += Number(response.usage?.totalTokens) || 0;
    for (const x of response.toolCalls || []) {
      if (!kinds.has(x?.name)) continue;
      const input = x.input || {};
      const name = input.file_path || input.path || '.';
      const absolute = resolve(scratch, typeof name === 'string' ? name : '.');
      const path = relative(scratch, absolute).replaceAll('\\', '/') || '.';
      const pattern = x.name === 'Glob' ? input.pattern : input.glob;
      if (!inside(scratch, absolute) && path !== '.') continue;
      if (sensitive(path)) continue;
      if (x.name === 'Read' && typeof input.file_path === 'string') result.reads.push(absolute);
      if (result.requests.length >= 80) continue;
      result.tools.push(x.name);
      result.requests.push({
        tool: x.name,
        target: path.slice(0, 190),
        glob: typeof pattern === 'string' && !sensitive(pattern) ? pattern.slice(0, 160) : undefined,
      });
    }
  }
  async function consume(file, final) {
    const reader = await open(file, 'r');
    try {
      const stat = await reader.stat();
      if (!stat.isFile() || stat.nlink !== 1) return;
      const cursor = cursors.get(file) || { offset: 0, ino: stat.ino, pending: Buffer.alloc(0) };
      ensure(stat.ino === cursor.ino && stat.size >= cursor.offset, '后台记录发生变化，不能复核。');
      cursors.set(file, cursor);
      while (cursor.offset < stat.size) {
        signal.throwIfAborted();
        const chunk = Buffer.alloc(Math.min(stat.size - cursor.offset, 256 * 1024));
        const { bytesRead } = await reader.read(chunk, 0, chunk.length, cursor.offset);
        if (!bytesRead) break;
        cursor.offset += bytesRead;
        const data = Buffer.concat([cursor.pending, chunk.subarray(0, bytesRead)]);
        let from = 0,
          end;
        while ((end = data.indexOf(10, from)) !== -1) {
          if (end > from) record(data.subarray(from, end));
          from = end + 1;
        }
        cursor.pending = Buffer.from(data.subarray(from));
        ensure(cursor.pending.length <= 16 * 1024 * 1024, '单条后台记录过大，无法复核。');
      }
      if (final && cursor.pending.length) {
        record(cursor.pending);
        cursor.pending = Buffer.alloc(0);
      }
    } finally {
      await reader.close();
    }
  }
  async function read(final) {
    const offset = result.tools.length;
    const names = await readdir(dir, { recursive: true }).catch(() => []);
    for (const name of names.filter(f => f.endsWith('.jsonl')).slice(0, 4))
      await consume(join(dir, name), final);
    if (!signal.aborted && result.requests.length) {
      const label = activity(result.requests.at(-1));
      if (label && last !== label) {
        last = label;
        progress(label);
      }
      // A tool call is only a hint to inspect the working copy. Only the
      // Host can decide if the files actually changed and are safe to keep.
      if (
        !final &&
        afterEdit &&
        result.tools.slice(offset).some(t => ['Write', 'Edit', 'MultiEdit'].includes(t))
      )
        await afterEdit();
    }
  }
  timer = setInterval(() => {
    if (!poll && !signal.aborted)
      poll = read(false)
        .catch(() => {})
        .finally(() => {
          poll = null;
        });
  }, 900);
  timer.unref();
  return {
    async stop() {
      clearInterval(timer);
      await poll;
    },
    async finish() {
      signal.throwIfAborted();
      await read(true);
      return result;
    },
  };
}
