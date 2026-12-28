// galama controls the reader. The upstream generic reader accepts absolute
// paths and is not used. Never let a suffix match pick a different file.
import { target, bytesAt } from '../files.mjs';
import { encodeCriterion, runDoneChecks, failedCheck } from '../vendor/minimax/done-checks.js';

const MAX_BYTES = 1024 * 1024;

async function inspect(root, file, needBody) {
  try {
    const found = await target(root, file);
    const size = found.stat.size;
    if (!needBody) return { exists: true, size };
    if (size > MAX_BYTES) return { exists: true, size, issue: '超过 1 MiB，只检查存在性' };
    const bytes = await bytesAt(found.file, found.stat);
    try {
      const body = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      if (!body.includes('\0') && !body.split('\n').some(line => line.length > 8192))
        return { exists: true, size, body };
    } catch {
      /* Binary or non-UTF-8. */
    }
    return { exists: true, size, issue: '内容不是适合检查的 UTF-8 文本' };
  } catch (err) {
    return { issue: err.code === 'ENOENT' ? '未找到文件' : '当前无法安全读取该文件' };
  }
}

const labels = { file_exists: '文件存在', contains: '包含', not_contains: '不含', heading: '标题包含' };

export async function verifyDelivery(session, checks, report) {
  const cache = new Map();
  // Only paths required by a criterion and reported in this run are eligible.
  const results = [];
  const existenceChecks = new Set();
  const local = session?.sourceServerId === 'local' || !session?.sourceServerId;
  for (const check of checks) {
    const { file, kind } = check;
    if (kind === 'file_exists') {
      // Old jobs may already be running with ambiguous repeated checks.
      if (existenceChecks.has(file)) {
        results.push({
          passed: false,
          unchecked: true,
          detail: '重复的存在性检查，请人工核对原任务的文字要求',
        });
        continue;
      }
      existenceChecks.add(file);
    }
    const eligible = report.files.includes(file);
    if (!cache.has(file)) {
      const needsText = checks.some(other => other.file === file && other.kind !== 'file_exists');
      const status = !local
        ? { issue: '远程项目请人工核对' }
        : !eligible
          ? { issue: '本轮没有报告此文件' }
          : await inspect(session?.workspacePath, file, needsText);
      cache.set(file, status);
    }
    const status = cache.get(file);
    const value = kind === 'file_exists' && status.exists ? '' : status.body;
    const [result] = await runDoneChecks([encodeCriterion(labels[kind], check)], [file], async () => value);
    if (!result || result.unchecked) {
      results.push({ passed: false, unchecked: true, detail: status.issue || '需要手工核对' });
    } else {
      results.push({ passed: result.passed, detail: result.detail });
    }
  }
  const failed = results.some(failedCheck);
  const full = !report.incomplete && checks.length > 0 && results.every(item => item.passed);
  return {
    results,
    status: failed ? 'changes' : full ? 'passed' : 'review',
    files: report.files.map(file => ({
      file,
      verified: cache.get(file)?.exists === true,
      size: cache.get(file)?.size,
    })),
  };
}
