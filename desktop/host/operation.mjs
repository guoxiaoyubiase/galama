// The local receipt log is separate from the live observation. It never
// holds a screenshot, field value, body, selector or window handle.
import { ensure } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';
import { interactiveUrl } from '../shared/web-policy.mjs';
import { description, readbackPlan, remaining, requestText } from './control-policy.mjs';

export const operationLimit = 12;
export function operationStatus(p) {
  const log = p.operation;
  if (!log) return;
  if (log.pending) return 'uncertain';
  if (!log.receipts?.length) return;
  return log.next && (log.window || log.page) ? 'resume' : 'review';
}

// Only a contiguous sequence of user-named actions has an unambiguous
// next step. A changed goal starts a new sequence without resetting cost.
export function operationRecord({ goal, target, url, pages, windows, carry }, receipts, history, surface) {
  const record = { receipts: receipts.slice() };
  // A multi-app record is evidence, never permission to replay across
  // processes after an interruption or a restart.
  if (carry || windows?.length || receipts.length >= operationLimit || !history.length) return record;
  const plan = readbackPlan({ goal, target });
  const checks = remaining(plan, history);
  if (!checks.named.length || plan.named.length - checks.named.length !== history.length) return record;
  if (target === 'window' && !plan.window.freeFill && surface.binding)
    return {
      ...record,
      next: history.length,
      window: surface.binding,
      fields: history.map(h => (h.kind === 'fill' ? h.label : null)),
    };
  // Only an ordinary same-site public page can be reopened. A restored
  // browser has no old history, scroll offsets, expanded sections or forms.
  if (
    target === 'browser' &&
    !(pages?.length > 1) &&
    history.at(-1).kind === 'follow' &&
    !plan.named.some(x => ['page', 'history', 'scroll', 'siteSearch'].includes(x.kind)) &&
    plan.named.slice(0, history.length).every(x => x.kind === 'click')
  ) {
    const last = surface.links?.at(-1)?.url;
    if (last && !sensitive(last)) {
      try {
        const page = interactiveUrl(last, new URL(url).origin);
        return { ...record, next: history.length, page };
      } catch {
        /* No restart address for a restricted destination. */
      }
    }
  }
  return record;
}

// Reconstruct the *matched* prefix from the approved request, never from
// human-readable receipt text. No old execution grant travels with it.
export function resumePrefix(p) {
  const log = p.operation;
  if (
    !log ||
    (Array.isArray(log.receipts) &&
      !log.receipts.length &&
      !log.pending &&
      !log.next &&
      !log.window &&
      !log.page)
  )
    return [];
  const plan = readbackPlan(p);
  ensure(
    operationStatus(p) === 'resume' &&
      Number.isInteger(log.next) &&
      log.next > 0 &&
      log.next < plan.named.length &&
      log.receipts.length >= log.next &&
      log.receipts.length < operationLimit &&
      log.receipts.every(s => typeof s === 'string' && s.length <= 1000 && !sensitive(s)),
    '上次操作的进度无法核实，请检查窗口后说明剩余步骤。',
  );
  if (p.target === 'window') {
    ensure(!plan.window.freeFill && /^[a-f0-9]{64}$/.test(log.window) && !log.page, '请重新选择原来的窗口。');
    ensure(
      Array.isArray(log.fields) &&
        log.fields.length === log.next &&
        log.fields.every((label, i) =>
          plan.named[i].kind === 'fill'
            ? typeof label === 'string' && !!label && label.length <= 80 && !sensitive(label)
            : label === null,
        ),
      '无法核对原先的输入框。',
    );
  } else {
    ensure(
      p.target === 'browser' &&
        !log.window &&
        !(p.pages?.length > 1) &&
        p.url === log.page &&
        interactiveUrl(p.url) === log.page,
      '无法恢复原网页，请先核对地址。',
    );
  }
  const prefix = plan.named.slice(0, log.next).map((step, i) => ({
    kind: step.kind === 'click' && p.target === 'browser' ? 'follow' : step.kind,
    label: step.kind === 'fill' ? log.fields[i] : step.label,
    ...(step.kind === 'fill' ? { value: step.label } : {}),
    receipt: log.receipts.at(i - log.next),
    verified: true,
  }));
  ensure(remaining(plan, prefix).named.length === plan.named.length - log.next, '操作记录与目标不一致。');
  return prefix;
}

// Render the same ordered steps that the operator enforces. Do not
// persist a second list of field values or infer steps from receipt text.
export function resumeInfo(p) {
  if (operationStatus(p) !== 'resume') return;
  const { next, receipts } = p.operation;
  const pending = readbackPlan(p).named.slice(next);
  const web = p.target === 'browser';
  return {
    count: receipts.length,
    budget: operationLimit - receipts.length,
    target: web ? p.url : p.windowTitle || '上次确认的窗口',
    steps: pending.map(step =>
      step.kind === 'fill'
        ? '填写「' + (step.field || '输入框') + '」为「' + step.label + '」'
        : description[step.kind] + '「' + step.label + '」',
    ),
    visible: web
      ? '相关网页文字'
      : p.readText && requestText(p.goal)
        ? '控件名、操作结果和可见标签及状态文字'
        : '控件名和操作结果',
  };
}

export function resumeOperation(job) {
  const p = job.payload,
    log = p.operation;
  ensure(
    job.kind === 'computer' &&
      operationStatus(p) === 'resume' &&
      !p.successor &&
      ['attention', 'interrupted', 'failed', 'stopped'].includes(job.state),
    '请先核对已执行的操作，再说明剩余的步骤。',
  );
  const next = { ...p, predecessor: job.id, needsApproval: true };
  delete next.approved;
  delete next.obstacle;
  delete next.grantId;
  if (log.page) {
    next.url = interactiveUrl(log.page, new URL(p.url).origin);
    next.pages = [next.url];
  }
  resumePrefix(next);
  const info = resumeInfo(next);
  next.approval =
    '已核实 ' +
    info.count +
    ' 步。下一步' +
    info.steps[0] +
    (log.page ? '。将重新打开已核实的公开页面。' : '。请再次确认原窗口。');
  return next;
}
