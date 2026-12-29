// A single MiniSkydive task can own several independently confirmed UIA
// bindings. Keep each helper alive so A → B → A still checks A's original
// process, controls and field values. Never switch by current foreground.
import { ensure } from '../shared/spec.mjs';
import { windowScope, namedControls, prohibited } from './control-policy.mjs';

export function windowRoute(request, { native, signal, progress, duplex, readText, shareText, prefix }) {
  const windows = request.windows || [{ title: request.windowTitle }];
  const multi = windows.length > 1;
  const { transfer } = request;
  if (transfer)
    ensure(
      multi &&
        !readText &&
        !shareText &&
        !request.readText &&
        (!request.operation ||
          (Object.keys(request.operation).length === 1 &&
            Array.isArray(request.operation.receipts) &&
            request.operation.receipts.length === 0)) &&
        !prefix.length &&
        !request.grantId,
      '请单独确认本次跨窗口填写。',
    );
  if (multi) {
    const derived = windowScope(request.goal);
    ensure(
      request.desktop === true &&
        JSON.stringify(derived.windows) === JSON.stringify(windows) &&
        JSON.stringify(derived.transfer) === JSON.stringify(transfer) &&
        !request.operation?.window,
      '请重新核对这次跨应用操作的原始要求。',
    );
  }
  const bindings = [];
  const controls = (plan, index) =>
    transfer
      ? index === 1
        ? [{ kind: 'fill', label: transfer.field }]
        : []
      : plan.named
          .filter(s => namedControls.has(s.kind) && (s.surface === undefined || s.surface === index))
          .map(({ kind, field, label }) => ({ kind, label: kind === 'fill' ? field : label }))
          .filter(s => s.label);
  let textSource, confirmed;
  // Only a single, explicitly matched static UIA label may leave the
  // source helper. Never place its value in a prompt, receipt or log.
  async function sourceLine() {
    const { body } = await bindings[0].observe('', true, []);
    signal.throwIfAborted();
    ensure(
      typeof body === 'string' &&
        body.startsWith(transfer.prefix) &&
        body.length <= 160 &&
        !prohibited(body) &&
        !/[\p{C}\p{Zl}\p{Zp}@]|(?:\d[\s-]*){6}|https?:|www\./iu.test(body.normalize('NFKC')),
      '没有找到唯一、可安全填写的状态文字，请核对原窗口。',
    );
    return body;
  }
  function destination(view) {
    const fields = view.choices.filter(c => c.kind === 'fill' && c.label === transfer.field);
    ensure(fields.length === 1, '没有找到唯一的空白「' + transfer.field + '」输入框，未覆盖原有内容。');
    return fields[0];
  }
  let ready, current;
  async function prepare(plan) {
    ensure(!plan.window.multi || multi, '跨应用操作需要单独确认每个窗口。');
    ensure(JSON.stringify(plan.window.transfer) === JSON.stringify(transfer), '请重新核对跨窗口填写要求。');
    for (const [index, item] of windows.entries()) {
      signal.throwIfAborted();
      if (index) duplex.revision++;
      const sendText = shareText && (!multi || plan.named.at(-1)?.surface === index);
      const read =
        readText && (!multi || sendText || plan.named.some(s => s.kind === 'wait' && s.surface === index));
      if (sendText) textSource = index;
      const session = await native.session('window', signal, progress, {
        title: item.title || undefined,
        original: request.operation?.window,
        written: prefix.filter(row => row.kind === 'fill'),
        desktop: request.desktop === true,
        names: controls(plan, index),
        readText: read,
        ...(transfer && index === 0 ? { matchLabel: transfer.prefix } : {}),
        confirm: async info => {
          if (item.title) ensure(info.title === item.title, '目标窗口已经变化，请重新核对。');
          await duplex.confirmWindow({
            ...info,
            ...(transfer
              ? index === 0
                ? { matchLabel: transfer.prefix }
                : { emptyField: transfer.field }
              : {}),
            ...(read && !sendText ? { statusOnly: true } : {}),
            ...(multi ? { position: index + 1, total: windows.length, label: item.label } : {}),
          });
        },
      });
      bindings.push(session);
      if (request.operation?.window)
        ensure(session.binding === request.operation.window, '请核对原窗口，未执行后续动作。');
      if (multi)
        ensure(
          session.binding && !bindings.slice(0, -1).some(old => old.binding === session.binding),
          '重复选中了同一个窗口。尚未操作，请分别指定不同的窗口。',
        );
    }
    signal.throwIfAborted();
    if (transfer) {
      confirmed = await sourceLine();
      destination(await bindings[1].observe('', true, controls(plan, 1)));
      signal.throwIfAborted();
      duplex.revision++;
      await duplex.confirmWindow({
        transfer: { text: confirmed, field: transfer.field, from: windows[0].label, to: windows[1].label },
      });
      signal.throwIfAborted();
    }
    duplex.selecting = false;
  }
  return {
    get index() {
      return current;
    },
    get title() {
      return windows[current]?.title;
    },
    get canShare() {
      return current === textSource;
    },
    controls(plan) {
      return controls(plan, current);
    },
    destination,
    async verifyTransfer() {
      ensure(
        transfer && current === 1 && confirmed && confirmed === (await sourceLine()),
        '原文已变化，请重新发起并核对后再填写。',
      );
      return confirmed;
    },
    async select(plan, step) {
      ready ??= prepare(plan);
      await ready;
      const index = transfer ? 1 : (step?.surface ?? current ?? 0);
      ensure(bindings[index], '这个窗口未获许可。');
      if (current !== index) {
        signal.throwIfAborted();
        if (request.desktop) {
          // Activate only the now-current, confirmed window. Windows can
          // decline foreground activation, in which case only UIA is used.
          const active = await bindings[index].activate?.();
          const label = windows[index].label;
          duplex.onWindow = multi ? { position: index + 1, total: windows.length, label } : undefined;
          duplex.observation = undefined;
          progress(
            (active === 'BACKGROUND' ? '系统未切换前台，请将目标窗口移到前面。' : '正在核对') +
              (label ? '「' + label + '」' : '目标窗口'),
          );
        }
        current = index;
      }
      return bindings[current];
    },
    async close() {
      confirmed = undefined;
      await Promise.allSettled(bindings.map(session => session.dispose()));
    },
  };
}
