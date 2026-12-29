import { ensure } from '../shared/spec.mjs';
import { startReview, conclude, receipt, recheck, verifyReviewed } from './verdict.mjs';
import { columnIssue } from './documents.mjs';
import { approvedPlan } from './build.mjs';
import { continuity } from './continuity.mjs';
import { connected } from './worklines.mjs';
import { sensitive } from '../shared/content.mjs';
import { reviewRetry } from '../vendor/minimax/bunny-core.js';
import { remoteProject } from '../shared/scope.mjs';

function previous(db, job) {
  const p = job.payload;
  if (!p.previous) return [];
  const prior = db.job(p.previous);
  ensure(
    prior.id !== job.id &&
      prior.space === job.space &&
      prior.kind === 'assignment' &&
      (prior.payload.root || null) === (p.root || null),
    '引用的工作不属于当前对话和项目。',
  );
  let rows = db.all('SELECT * FROM files WHERE job=? AND space=?', prior.id, job.space);
  if (
    !rows.length &&
    !p.previousFile &&
    ['paused', 'interrupted', 'stopped', 'failed', 'archived'].includes(prior.state)
  ) {
    ensure(p.approved === true && p.needsApproval === true, '接续未完成的工作需要重新确认。');
    rows = (prior.payload.checkpoint?.files || []).map(f => ({
      ...f,
      resume: true,
      issues: prior.payload.attempts?.at(-1)?.reason || '从上次保留的草稿继续。',
    }));
  }
  rows = rows.filter(f => !p.previousFile || p.previousFile === f.id);
  ensure(rows.length, '所引版本已经不可用，请重新选择。');
  return rows;
}

function checkpoint(job, result, round) {
  return {
    round,
    files: result.files.map(({ path, size, digest, ...meta }) => ({
      job: job.id,
      space: job.space,
      title: meta.relative,
      path,
      size,
      digest,
      meta: JSON.stringify(meta),
    })),
  };
}

function draftSink(engine, job, round, state) {
  const { db } = engine,
    p = job.payload;
  // Live edits, graceful exits and failed processes use the same scope
  // and revocation checks as a saved worker. Recheck at commit as well.
  if (!state || p.mode !== 'produce') return;
  function allowed() {
    const row = db.job(job.id);
    return (
      state.permitted() &&
      ['paused', 'running'].includes(row.state) &&
      row.payload.root === p.root &&
      row.payload.line === p.line &&
      connected(db, job.space, p.root, p.line)
    );
  }
  return {
    allowed,
    save(files, live) {
      if (!allowed()) return false;
      const row = db.job(job.id);
      const saved = checkpoint(job, { files }, round);
      db.change(
        row,
        row.state,
        live
          ? '已暂存 ' + files.length + ' 份草稿，仍在处理。'
          : '已保留 ' + files.length + ' 份未验收的草稿，继续时会核对原件。',
        {
          ...row.payload,
          checkpoint: saved,
          reviewInput: undefined,
          gate: undefined,
        },
      );
      return true;
    },
    failed() {
      if (!allowed()) return;
      const row = db.job(job.id);
      db.change(
        row,
        row.state,
        row.payload.checkpoint
          ? '未能核对新草稿，已保留上一轮版本。'
          : '未能核对草稿，继续时将从原要求开始。',
      );
    },
  };
}

function feedback(result, review) {
  return {
    problem: result.limitation || review?.note || '交付条件不满足',
    diagnostics: result.build && !result.build.passed ? result.build.output.slice(0, 1800) : undefined,
    failed: result.results.flatMap((r, i) =>
      r.passed ? [] : [{ checkIndex: i + 1, detail: r.detail?.slice(0, 180) }],
    ),
  };
}

// Only the current, approved repair loop can see earlier file excerpts. Keep
// the excerpts out of the activity log and the long-term memory store.
function proofOfAttempt(result, round, reason) {
  let remaining = 4200;
  const verifiedDeliverables = result.evidenceFiles.map(file => {
    const source = file.afterReadFromDisk;
    const excerpt = source.slice(0, Math.min(1600, remaining));
    remaining -= excerpt.length;
    return {
      path: file.path,
      bytes: file.bytes,
      afterReadFromDisk: excerpt,
      afterTruncated: !!file.afterTruncated || excerpt.length < source.length,
    };
  });
  return {
    round,
    reason,
    verifiedDeliverables,
    measuredFileChanges: result.delta,
    build: result.build && {
      passed: result.build.passed,
      summary: result.build.summary,
      output: result.build.output.slice(0, 1800),
    },
  };
}

function report(result, review, passed, round) {
  return [
    passed ? result.summary : '这项工作还需要核对。',
    round > 1 ? '已返工并复验 ' + (round - 1) + ' 次。' : '',
    result.build?.summary,
    result.limitation !== result.build?.summary && result.limitation,
    result.use?.sampled ? '文件较长，独立复核只覆盖了部分原文。' : '',
    !review?.pass && review?.note,
    result.files.some(f => remoteProject(f.project))
      ? '文件已交付到本机，远程项目未改动。'
      : result.files.some(f => f.project)
        ? '文件已放在这里，确认后才会写回项目。'
        : '',
  ]
    .filter(Boolean)
    .join('\n\n');
}

// Keep all attempts in the same queue slot. The model neither authorizes a
// check nor chooses to retry. Cancellation and lost project access win over
// every subsequent progress update, child launch, verdict and final write.
export async function runAssignment(engine, job, signal) {
  const { db } = engine;
  const p = job.payload;
  const { id, limit } = approvedPlan(p);
  const attempts = [];
  const earlierRounds = [];
  const current = () => {
    signal.throwIfAborted();
    const row = db.job(job.id);
    ensure(!engine.closed && ['running', 'checking'].includes(row.state), '已停止本项工作。');
    ensure(
      connected(db, job.space, p.root, p.line) && row.payload.root === p.root,
      '项目已断开，工作已停止。',
    );
    const fresh = approvedPlan(row.payload);
    ensure(
      fresh.id === id &&
        fresh.limit === limit &&
        (!row.payload.needsApproval || row.payload.approved === true) &&
        row.payload.workerModel === p.workerModel &&
        row.payload.workerEffort === p.workerEffort,
      '验证方案或授权已变化。',
    );
    return row;
  };
  const change = (state, note, patch = {}) => {
    const row = current();
    db.change(row, state, note, { ...row.payload, ...patch });
    engine.signal();
  };
  const progress = note => change('running', note);
  const prior = p.reviewOnly ? [] : previous(db, job);
  const budget = { review: { reportKey: job.id } };
  let repair, initialResults;
  for (let round = 1; round <= limit + 1; round++) {
    current();
    const state = p.reviewOnly ? undefined : continuity(db, job, repair);
    const drafts = draftSink(engine, job, round, state);
    const result = p.reviewOnly
      ? await recheck(engine, job, signal)
      : await engine.worker.run(job, signal, progress, prior, repair, state, drafts);
    if (!p.reviewOnly) db.usage('worker', result.use);
    current();
    if (state?.record) state.commit(state.record);
    if (round === 1) initialResults = result.initialResults;
    const saved = checkpoint(job, result, round);
    const eligible = result.eligible && (!id || (id === result.build?.id && result.build.passed === true));
    const gate = startReview(current(), result, round, db.now());
    const reviewInput = eligible ? receipt(p, result, round) : undefined;
    change('checking', eligible ? '正在独立复核交付结果' : '正在核对本轮问题', {
      checkpoint: saved.files.length ? saved : undefined,
      gate,
      reviewInput,
      results: result.results,
      initialResults,
      use: result.use,
      changes: result.delta,
      build: result.build,
      review: undefined,
    });
    // The database now refers to the final, independently staged files.
    if (drafts?.discard) {
      await drafts.discard().catch(() => {});
      current();
    }
    let review,
      fromVerifier = false,
      unavailable = false;
    let canRepair = result.repairable === true;
    const excess = eligible && columnIssue(p.onlyFields, result.evidenceFiles);
    if (excess) {
      review = { pass: false, note: excess };
    } else if (eligible && (result.evidenceFiles.length || result.sources.length)) {
      try {
        const judged = await engine.luna.judge(
          p,
          { ...result, initialResults, earlierRounds: earlierRounds.slice() },
          signal,
        );
        ensure(
          typeof judged?.pass === 'boolean' &&
            typeof judged.note === 'string' &&
            judged.note.trim() &&
            !sensitive(judged.note),
          '验收记录无效。',
        );
        fromVerifier = true;
        review = { pass: judged.pass, note: judged.note.slice(0, 1100), references: judged.references };
      } catch {
        // Connectivity loss, refusal or malformed feedback does not authorize
        // another paid call or a rewrite when no actual defect was found.
        canRepair = false;
        unavailable = true;
        review = {
          pass: false,
          note:
            '文件检查完成，独立复核未能完成。' +
            (reviewInput ? '可在工作详情中单独复核。' : '请查看交付内容。'),
        };
      }
    } else if (eligible) {
      canRepair = false;
      review = { pass: false, note: '缺少可独立复核的原文，需手动核对。' };
    }
    current();
    if (eligible) {
      try {
        await verifyReviewed(p, saved, result.sources, signal, engine.device?.remoteSnapshot);
        await job.verifyInputs?.();
      } catch {
        current();
        canRepair = unavailable = fromVerifier = false;
        review = { pass: false, note: '复核期间文件发生变化或已无法读取。未按原版本验收，请重新派发。' };
      }
    }
    const reported = unavailable ? 'partial' : eligible && review?.pass ? 'pass' : 'fail';
    const passed = conclude(db, current(), gate, reported, fromVerifier ? 'verifier' : 'runtime') === 'pass';
    const reason = passed ? '通过' : result.limitation || review?.note || '检查未通过';
    attempts.push({
      round,
      passed,
      reason,
      build: result.build,
      review,
      reviewOnly: p.reviewOnly,
      calls: p.reviewOnly ? 0 : result.use?.calls,
      tokens: p.reviewOnly ? 0 : result.use?.tokens,
    });
    // A rejected read-only report has no files to stage. A paid reread
    // must have been covered by the original approval, and is never a
    // recovery action for failed verification, missing evidence or a pause.
    const reread =
      p.mode === 'inspect' &&
      fromVerifier &&
      eligible &&
      !p.reviewOnly &&
      !saved.files.length &&
      result.sources.length > 0 &&
      !sensitive(result.summary);
    const retry = reviewRetry(
      budget,
      !passed &&
        canRepair &&
        !p.reviewOnly &&
        round <= limit &&
        (p.mode === 'inspect' ? reread : saved.files.length > 0),
    );
    if (retry.retry) {
      earlierRounds.push(proofOfAttempt(result, round, reason));
      budget.reviewRetries = retry.reviewRetries;
      repair = {
        round: round + 1,
        baseline: result.baseline,
        files: saved.files,
        issues: feedback(result, review),
      };
      change('running', '第 ' + round + ' 次返工 · ' + reason, { attempts, review, reviewInput: undefined });
      continue;
    }
    const question = !passed && result.question && !sensitive(result.question) ? result.question : undefined;
    const summary = question || report(result, review, passed, round);
    db.tx(() => {
      const latest = current();
      if (!result.existing)
        for (const f of result.files) {
          const { path, size, digest, ...details } = f;
          db.file(job, f.relative, path, size, digest, details);
        }
      const payload = { ...latest.payload, attempts, review, question };
      if (!passed && eligible && p.mode === 'inspect') payload.unverifiedReport = result.summary;
      else delete payload.unverifiedReport;
      // Store proof of the original input, never a second copy of source code.
      payload.workerReceipt = passed ? result.workerReceipt : undefined;
      payload.reads = passed
        ? result.sources
            .filter(s => s.projectDigest)
            .map(({ file, projectDigest }) => ({ file, hash: projectDigest }))
        : undefined;
      if (!unavailable) delete payload.reviewInput;
      delete payload.reviewOnly;
      delete payload.checkpoint;
      const done = db.change(latest, 'checking', passed ? '已核对本轮执行证据' : '需要检查交付', payload);
      db.finish(done, passed ? 'done' : 'attention', summary);
    });
    engine.alert(job);
    return;
  }
}
