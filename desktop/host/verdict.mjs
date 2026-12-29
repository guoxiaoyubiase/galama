// The CLI can propose a result. Only the host can accept a stored verdict
// for this exact assignment, round and delivery. No source text is retained.
import { randomUUID } from 'node:crypto';
import {
  SKIP,
  readVerdict,
  verdictGateBlock,
  verdictStatus,
  verdictTransitions,
} from '../vendor/minimax/bunny-core.js';
import { ensure } from '../shared/spec.mjs';
import { digest, sensitive } from '../shared/content.mjs';
import { remoteProject } from '../shared/scope.mjs';
import { projectEvidence, verifiedFile, asText } from './files.mjs';
import { connected } from './worklines.mjs';
import { originalProof } from './zcode.mjs';

const stale = '这次复核已被取代，请核对最新进度。';
const changed = '复核所依据的文件已改变，请重新派发。';
export function startReview(job, result, round, now) {
  const reportKey = digest(
    JSON.stringify([
      job.id,
      round,
      result.summary,
      result.files.map(f => [f.relative, f.digest]),
      result.sources.map(s => [s.file, s.projectDigest]),
    ]),
  );
  return verdictTransitions.startVerdictReview({ reportKey, sessionId: randomUUID(), at: now })(
    job.payload.gate || {},
  );
}
export function receiveReview(gate, reviewTask, outcome, source, at) {
  ensure(
    gate?.reviewTask?.sessionId === reviewTask.sessionId &&
      gate.reviewTask.reportKey === reviewTask.reportKey,
    stale,
  );
  const verdict = readVerdict(
    {
      reviewTaskId: reviewTask.sessionId,
      revision: 1,
      outcome,
      source,
      at,
      evidence: [{ kind: 'output', ref: reviewTask.reportKey }],
    },
    '复核结果',
  );
  const stored = verdictTransitions.recordVerdict(verdict)(gate);
  ensure(stored !== SKIP, stale);
  return stored;
}
export function takeReview(gate, owner, at) {
  const status = verdictStatus(gate);
  ensure(status.awaitingConclusion && status.verdict?.reviewTaskId === gate.reviewTask.sessionId, stale);
  const claimed = verdictTransitions.claimVerdict({ by: owner, at })(gate);
  ensure(claimed !== SKIP && !verdictGateBlock(claimed), stale);
  return claimed;
}
export function conclude(db, job, gate, outcome, source) {
  return db.tx(() => {
    const recorded = receiveReview(job.payload.gate, gate.reviewTask, outcome, source, db.now());
    db.change(job, 'checking', '已记录本轮判定', { ...job.payload, gate: recorded });
    const latest = db.job(job.id);
    const taken = takeReview(latest.payload.gate, job.space, db.now());
    db.change(latest, 'checking', '已核对复核版本', { ...latest.payload, gate: taken });
    return readVerdict(taken.verdict, '复核结果').outcome;
  });
}

// Resume the review alone only where the original excerpts can be rebuilt
// from verified local files. No test process, worker or auto-repair on resume.
export function receipt(p, result, round) {
  if (
    round !== 1 ||
    p.depends?.length ||
    p.previous ||
    p.inputAttachment ||
    remoteProject(p.root) ||
    sensitive(result.summary) ||
    !result.sources.every(s => s.projectDigest && p.root)
  )
    return;
  return {
    summary: result.summary,
    workerReceipt: result.workerReceipt,
    sources: result.sources.map(s => ({ file: s.file, hash: s.projectDigest, chars: s.source.length })),
    outputs: result.files.map((f, i) => ({
      file: f.relative,
      hash: f.digest,
      before: result.evidenceFiles[i]?.beforeFromSnapshot?.length,
      after: result.evidenceFiles[i]?.afterReadFromDisk?.length,
    })),
  };
}
export async function recheck(engine, job, signal) {
  const { db } = engine,
    p = job.payload,
    proof = p.reviewInput;
  ensure(
    proof && p.approved && connected(db, job.space, p.root, p.line) && !remoteProject(p.root),
    '无法单独复核，请重新派发。',
  );
  const rows = db.all('SELECT * FROM files WHERE job=? AND space=? ORDER BY rowid', job.id, job.space);
  const existing = rows.length > 0;
  const local = existing ? rows : p.checkpoint?.files || [];
  ensure(local.length === proof.outputs.length, changed);
  const files = [],
    sources = [],
    evidenceFiles = [];
  for (const entry of proof.sources) {
    const body = await projectEvidence(p.root, entry.file, entry.hash, signal);
    sources.push({
      file: entry.file,
      projectDigest: entry.hash,
      source: body.slice(0, entry.chars),
      bytes: Buffer.byteLength(body),
      hashVerified: true,
      truncated: entry.chars < body.length,
    });
  }
  for (const [i, row] of local.entries()) {
    signal.throwIfAborted();
    const info = proof.outputs[i],
      file = { ...JSON.parse(row.meta), path: row.path, size: row.size, digest: row.digest };
    ensure(
      file.relative === info.file &&
        row.digest === info.hash &&
        row.job === job.id &&
        row.space === job.space,
      changed,
    );
    const body = asText(await verifiedFile(row));
    const before = file.base ? await projectEvidence(p.root, file.relative, file.base, signal) : undefined;
    files.push(file);
    evidenceFiles.push({
      path: file.relative,
      hashVerified: true,
      bytes: file.size,
      afterReadFromDisk: body.slice(0, info.after),
      afterTruncated: body.length > info.after,
      beforeFromSnapshot: before?.slice(0, info.before),
      beforeTruncated: before?.length > info.before,
    });
  }
  ensure(!(await originalProof(p.root, files, signal)).changedOriginal, changed);
  const result = {
    eligible: true,
    repairable: false,
    files,
    existing,
    sources,
    evidenceFiles,
    build: p.build,
    results: p.results,
    initialResults: p.initialResults,
    use: p.use,
    summary: proof.summary,
    workerReceipt: proof.workerReceipt,
    delta: p.changes,
  };
  ensure(
    p.gate?.reviewTask.reportKey === startReview(job, result, 1, db.now()).reviewTask.reportKey,
    changed,
  );
  return result;
}
export async function verifyReviewed(p, checkpoint, sources, signal, remoteSnapshot) {
  for (const { file, projectDigest } of sources) {
    if (projectDigest)
      await projectEvidence(p.root, file, projectDigest, signal, remoteSnapshot, p.buildTrigger);
  }
  for (const row of checkpoint.files) {
    signal.throwIfAborted();
    await verifiedFile(row);
  }
  const files = checkpoint.files.map(f => JSON.parse(f.meta));
  ensure(!(await originalProof(p.root, files, signal)).changedOriginal, changed);
}
