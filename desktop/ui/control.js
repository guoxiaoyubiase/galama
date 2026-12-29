// Only an explicit local message or button can steer the active lease. Normal
// chat continues in the same composer, even while an action is paused.
import { $, element, svg, span, btn, icon, field, safely } from './dom.js';
import { act } from './bridge.js';

export function command(input) {
  const value = input.trim().replace(/[。！!]+$/u, '');
  if (/^(?:\/?stop|停止|停止操作|停下|取消操作|立即停止|别点了|别操作了)$/iu.test(value))
    return { operation: 'stop' };
  if (/^(?:\/?pause|暂停|先暂停|暂停操作|先停一下|等一下|等一等)$/iu.test(value))
    return { operation: 'pause' };
  if (/^(?:\/?resume|继续|继续操作|恢复操作|接着做)$/iu.test(value)) return { operation: 'resume' };
  const match = input.trim().match(/^(?:\/steer\s+|改(?:口|为|成|一下)[：:，,\s]*)([\s\S]+)$/iu);
  if (match?.[1].trim()) return { operation: 'replace', goal: match[1].trim() };
}

export function controlBar({ refresh, openPanel, focus }) {
  const box = $('operation'),
    main = $('composeRow'),
    editor = $('amend');
  const input = field('', '输入接下来的要求，仅限当前目标', 1400, 'textarea');
  input.rows = 2;
  let current,
    editing,
    pending,
    busy = false,
    drawn = '';
  function edit(enabled) {
    editing = enabled ? current.token : null;
    editor.hidden = !editing;
    main.hidden = !!editing;
    for (const b of box.querySelectorAll('[data-previous]')) b.hidden = !!editing;
    if (editing) input.focus();
    else {
      input.value = '';
      focus();
    }
  }
  async function apply(lease, operation, goal) {
    const { id, space, token, revision } = lease;
    if (editing === token && operation === 'resume') return;
    await act('control', {
      id,
      space,
      token,
      revision,
      operation,
      goal,
      confirm: operation === 'replace' || operation === 'allow',
    });
    if (editing === token && ['replace', 'stop'].includes(operation)) edit(false);
    await refresh();
  }
  const submit = async () => {
    if (!editing || editing !== current?.token || busy || !input.value.trim()) return;
    busy = true;
    input.readOnly = true;
    try {
      await apply(current, 'replace', input.value.trim());
    } finally {
      busy = false;
      input.readOnly = false;
    }
  };
  input.onkeydown = safely(e => {
    if (e.key === 'Enter' && !e.isComposing && !e.shiftKey && e.keyCode !== 229) {
      e.preventDefault();
      return submit();
    }
  });
  editor.append(
    icon('x', '取消改口，保持暂停', () => {
      if (!busy) edit(false);
    }),
    input,
    icon('send', '确认改口并继续', submit),
  );
  async function change(lease) {
    if (lease.paused) return edit(true);
    pending = lease;
    try {
      await apply(lease, 'pause');
    } catch (e) {
      pending = undefined;
      throw e;
    }
  }
  return {
    render(state, compact = false) {
      current = state.control;
      if (compact) return;
      if (editing && (editing !== current?.token || !current.paused)) edit(false);
      if (pending && (pending.token !== current?.token || current.revision > pending.revision)) {
        if (current?.token === pending.token && current.paused && current.revision === pending.revision + 1)
          edit(true);
        pending = undefined;
      }
      box.hidden = !current;
      if (!current) {
        box.replaceChildren();
        drawn = '';
        return;
      }
      const lease = current;
      const note = lease.paused
        ? lease.help || lease.goal.replace(/^@[\w-]+\s*/, '')
        : state.jobs.find(j => j.id === lease.id)?.note || lease.goal;
      const key = JSON.stringify([
        lease.token,
        lease.revision,
        lease.replacing,
        lease.executing,
        lease.count,
        lease.selecting,
        lease.candidate,
        note,
      ]);
      if (key === drawn) return;
      drawn = key;
      const stop = btn('停止', 'stop', () => apply(lease, 'stop'), 'danger');
      stop.title = '停止本次操作 (Esc)';
      const { candidate } = lease;
      box.classList.toggle('verifyWindow', !!candidate);
      if (candidate?.transfer) {
        const t = candidate.transfer;
        box.replaceChildren(
          element(
            'div',
            'opCandidate',
            span('核对原文 · 来自「' + t.from + '」'),
            element('strong', '', t.text),
            element(
              'small',
              '',
              '只填入「' +
                t.to +
                '」的空白「' +
                t.field +
                '」输入框。原文仅在本机核对，确认目标不会自动发送。',
            ),
          ),
          btn('确认填入', 'check', () => apply(lease, 'allow'), 'primary'),
          stop,
        );
        return;
      }
      if (candidate) {
        const text = element(
          'div',
          'opCandidate',
          span(
            (candidate.total
              ? '核对窗口 ' + candidate.position + '/' + candidate.total + ' · '
              : '核对目标窗口 · ') + candidate.app,
          ),
          element('strong', '', candidate.title),
          element(
            'small',
            '',
            (lease.desktop ? '会在本机显示所在的整块屏幕，其他窗口也可能入镜。' : '') +
              (candidate.matchLabel
                ? '在本机匹配以「' + candidate.matchLabel + '」开头的一行状态文字，填写前会再请你核对。'
                : candidate.emptyField
                  ? '只检查空白「' + candidate.emptyField + '」输入框，请避开会自动发送的表单。'
                  : candidate.statusOnly
                    ? '仅在本机核对指定状态。模型可见控件名称和操作结果。'
                    : candidate.readText
                      ? '窗口中可见的标签和状态文字会交给模型。请先确认没有敏感内容。'
                      : lease.desktop
                        ? '请先收起私人信息。'
                        : '仅在本机显示这个窗口的实况。请避开敏感内容或自动发送的表单。'),
          ),
        );
        box.replaceChildren(
          text,
          btn(
            lease.desktop ? '允许此窗口和整屏实况' : '允许此窗口',
            'check',
            () => apply(lease, 'allow'),
            'primary',
          ),
          stop,
        );
        return;
      }
      const web = lease.target === 'browser';
      const title =
        (web
          ? '网页操作'
          : lease.onWindow
            ? '窗口 ' + lease.onWindow.position + '/' + lease.onWindow.total
            : lease.desktop
              ? '整屏操作'
              : '电脑操作') +
        ' · ' +
        (lease.replacing
          ? '正在改口'
          : lease.help
            ? '等你核对'
            : lease.paused
              ? '已暂停'
              : '已核实 ' + lease.count + ' 步');
      const info = element(
        'button',
        'opInfo',
        svg(web ? 'link' : 'computer'),
        element('span', 'opLines', span(title, 'ell'), element('small', 'ell', note)),
      );
      info.title = [title, note, lease.goal].join('\n');
      info.onclick = safely(() => openPanel('detail', { id: lease.id }));
      const pause = btn(lease.paused ? '继续' : '暂停', lease.paused ? 'play' : 'pause', () =>
        apply(lease, lease.paused ? 'resume' : 'pause'),
      );
      const correct = btn('改口', 'edit', () => change(lease));
      if (lease.selecting) {
        box.replaceChildren(info, stop);
        return;
      }
      pause.disabled = correct.disabled = lease.replacing;
      for (const button of [pause, correct]) {
        button.dataset.previous = '';
        button.hidden = !!editing;
      }
      box.replaceChildren(info, pause, correct, stop);
    },
    send: ({ operation, goal }) => apply(current, operation, goal),
  };
}
