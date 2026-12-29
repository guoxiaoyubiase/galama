import { messageText } from './format.js';
import { jobIconOf } from './work.js';
import { stateLabel, scheduled, busy, networks } from '../shared/labels.mjs';
import { act } from './bridge.js';
import { $, element, svg, span, toast, btn, icon, dateStamp, timeOnly } from './dom.js';
function message(ui, m, prior, items, files) {
  const { state, openPanel, quote, referenceLink, fileCard, controls, jobCard, showPanel, sid } = ui;
  const j = items.get(m.job),
    related = items.get(m.extra.related);
  if (m.role === 'system') {
    return element(
      'div',
      'event',
      related ? btn(m.body, null, () => openPanel('detail', { id: related.id }), 'linkButton') : m.body,
    );
  }
  const user = m.role === 'user';
  const n = element('div', 'msg ' + (user ? 'user' : 'assistant'));
  const reference =
    m.extra.reference ||
    (j &&
    [
      'assignment',
      'session',
      'watch',
      'schedule',
      'research',
      'digest',
      'routine',
      'report',
      'compose',
      'computer',
    ].includes(j.kind)
      ? { job: j.id, title: j.title }
      : null);
  if (reference && !(j && busy(j) && !m.extra.reference)) n.append(referenceLink(reference));
  const meta = element('div', 'meta');
  if (!j || !busy(j)) {
    const bubble = messageText(m.body, user);
    if (user && m.extra.filename) {
      const uploads = state.uploads?.filter(v => v.n === m.n) || [];
      const files = m.extra.files || [{ id: uploads[0]?.id, name: m.extra.filename }];
      const links = [];
      for (const [i, f] of files.entries()) {
        const upload = uploads.find(v => v.id === f.id);
        const label = (files.length > 1 ? i + 1 + ' · ' : '') + f.name;
        if (upload?.thumbnail) {
          const img = element('img');
          img.src = upload.thumbnail;
          img.alt = label;
          const pic = element('button', 'sentPhoto', img);
          pic.onclick = showPanel('sent', { id: f.id });
          n.append(pic);
        } else {
          const file = element(upload ? 'button' : 'span', 'fileName', svg('paper'), span(label));
          if (upload) {
            file.title = '查看附件';
            file.onclick = showPanel('sent', { id: f.id });
          }
          links.push(file);
        }
      }
      bubble.prepend(...links);
    }
    n.append(bubble);
  }
  if (m.extra.choices) {
    for (const [i, item] of m.extra.choices.entries()) {
      const label = [i + 1 + ' · ' + item.title, item.matter, dateStamp(item.ts)].filter(Boolean).join(' · ');
      n.append(referenceLink({ ...item, title: label }));
    }
  }
  const citations = m.extra.links?.filter(link => link.quote);
  if (citations?.length > 1) {
    n.append(
      element(
        'details',
        'receiptList',
        element('summary', '', '逐页原文 · ' + citations.length + ' 页'),
        ...citations.map(link =>
          element(
            'div',
            '',
            element('strong', '', link.title || link.url),
            element('div', 'quotation', link.quote),
          ),
        ),
      ),
    );
  } else if (m.extra.quote) n.append(element('div', 'quotation', m.extra.quote));
  if (m.extra.receipts?.length) {
    n.append(
      element(
        'details',
        'receiptList',
        element('summary', '', '查看操作记录 · ' + m.extra.receipts.length + ' 步'),
        ...m.extra.receipts.map(t => element('div', '', t)),
      ),
    );
  }
  if (m.extra.history?.length)
    n.append(element('div', 'sources', ...m.extra.history.map(ref => referenceLink(ref))));
  if (m.extra.nativeLinks?.length) {
    const list = element('div', 'sources nativeLinks');
    for (const { label, args } of m.extra.nativeLinks) {
      const b = btn(label, 'code', () => openPanel('sessions', { ...args }), 'chip');
      b.title = label;
      list.append(b);
    }
    n.append(list);
  }
  if (m.extra.links?.length) {
    const list = element('div', 'sources');
    m.extra.links.forEach((l, i) => {
      let host;
      try {
        host = new URL(l.url).hostname.replace(/^www\./, '');
      } catch {
        return;
      }
      const b = btn(
        m.extra.links.length > 1 ? i + 1 + ' · ' + (l.title || host) : host,
        'arrow',
        () => act('link', { n: m.n, index: i, space: sid() }),
        'chip',
      );
      b.title = l.title + '\n' + l.url;
      list.append(b);
    });
    n.append(list);
  }
  if (j) {
    if (busy(j)) {
      const prev = items.get(prior?.job);
      const shared =
        j.approval && prev?.approval?.turn === j.approval.turn && prev.approval.original === prev.note;
      n.append(jobCard(j, !shared));
    } else {
      for (const f of files.get(j.id) || []) n.append(fileCard(f));
      if (
        j.question ||
        j.operation ||
        scheduled(j) ||
        j.kind === 'session' ||
        j.kind === 'reminder' ||
        ['interrupted', 'failed'].includes(j.state)
      ) {
        const actions = controls(j, true);
        if (actions) n.append(actions);
      }
      meta.append(
        btn(
          j.successor ? '查看接续任务' : stateLabel(j) || '查看详情',
          j.successor ? 'right' : j.state === 'done' ? 'check' : jobIconOf(j),
          () => openPanel('detail', { id: j.successor || j.id }),
          'linkButton',
        ),
      );
    }
  } else if (related) {
    if (m.extra.alarm || (m.extra.nudge && related.question)) {
      const c = controls(related, true);
      if (c) n.append(c);
    }
    meta.append(
      btn('查看活动', jobIconOf(related), () => openPanel('detail', { id: related.id }), 'linkButton'),
    );
  }
  if (m.extra.remembered > 0) meta.append(btn('已记住', 'memory', () => openPanel('memory'), 'linkButton'));
  if (m.extra.imported && !prior?.extra.imported) meta.append('旧版记录');
  if (networks[m.extra.provider]) meta.append('来自' + networks[m.extra.provider] + '私聊');
  if (!j || !busy(j)) {
    const copy = icon(
      'copy',
      '复制消息',
      async () => {
        await act('copy', { n: m.n, space: sid() });
        toast('已复制。');
      },
      'linkButton copy',
    );
    const tools = element('div', 'messageTools');
    if (!user && !m.extra.private) {
      const react = async emoji => {
        await act('react', { space: m.space, n: m.n, emoji });
        await ui.refresh();
      };
      if (m.emoji) {
        const badge = btn(m.emoji, null, () => react(''), 'reaction');
        badge.title = '撤回表情';
        meta.prepend(badge);
      }
      const picker = element('div', 'reactionPicker');
      picker.hidden = true;
      for (const face of ['👍', '❤️', '😄', '🎉', '🤔', '👎'])
        picker.append(btn(face, null, () => react(face === m.emoji ? '' : face), 'reaction'));
      const toggle = icon('react', '用表情回应', () => {
        picker.hidden = !picker.hidden;
      });
      tools.append(toggle, picker);
      tools.onfocusout = e => {
        if (!tools.contains(e.relatedTarget)) picker.hidden = true;
      };
      tools.onkeydown = e => {
        if (e.key === 'Escape') {
          picker.hidden = true;
          toggle.focus();
        }
      };
    }
    if (!m.extra.private && m.n > state.space.since)
      tools.append(
        icon('reply', '引用回复', () =>
          quote(
            j && !['turn', 'forget', 'legacy', 'digest'].includes(j.kind) ? { job: j.id } : { message: m.n },
          ),
        ),
      );
    tools.append(copy);
    if (user) tools.prepend(element('small', '', timeOnly(m.ts)));
    if (meta.childNodes.length) n.append(meta);
    n.append(tools);
  }
  return n;
}
export function createThread() {
  let lastItem = 0,
    rendered = '';
  return function conversation(ui, changed) {
    const { state, sid, myTurns, more, nearBottom, end, hist, celebrate } = ui;
    const msgs = state.messages.filter(m => !m.extra.folded || m.n === state.paging.match);
    const work = state.jobs.filter(j => j.space === sid());
    const turns = state.paging.newer ? [] : myTurns();
    const empty = !msgs.length && !turns.length && !state.paging.older && !state.paging.newer;
    $('shell').classList.toggle('empty', empty);
    const sig = JSON.stringify([
      sid(),
      state.paging,
      state.space.since,
      msgs.map(m => [m.n, m.ts, m.role, m.job, m.body.length, m.emoji]),
      work.map(j => [j.id, j.rev]),
      state.files.map(f => [f.id, f.applied]),
      state.uploads?.map(f => f.id),
      turns,
    ]);
    if (!changed && rendered === sig) return;
    rendered = sig;
    const atEnd = nearBottom(),
      offset = hist.scrollHeight - hist.scrollTop;
    const last = msgs.at(-1);
    if (
      !changed &&
      last?.n > lastItem &&
      last?.job &&
      work.some(j => j.id === last.job && j.state === 'done')
    )
      celebrate();
    const sent = last?.role === 'user' && last.n !== lastItem;
    lastItem = last?.n || 0;
    const map = new Map(work.map(j => [j.id, j])),
      files = new Map();
    for (const f of state.files) {
      if (!files.has(f.job)) files.set(f.job, []);
      files.get(f.job).push(f);
    }
    const list = [];
    if (state.paging.older)
      list.push(
        element(
          'div',
          'event',
          btn('查看更早的消息', null, () => more(false), 'linkButton'),
        ),
      );
    let previous;
    for (const m of msgs) {
      if (
        !previous ||
        m.ts - previous.ts > 12 * 60000 ||
        dateStamp(previous.ts, false) !== dateStamp(m.ts, false)
      )
        list.push(element('div', 'stamp', dateStamp(m.ts)));
      const node = message(ui, m, previous, map, files);
      node.dataset.n = m.n;
      list.push(node);
      previous = m;
    }
    if (state.paging.newer)
      list.push(
        element(
          'div',
          'event historyLater',
          btn('查看后续消息', null, () => more(true), 'linkButton'),
        ),
      );
    if (turns.length) {
      const dots = element('span', 'pulse', element('i'), element('i'), element('i'));
      const t = element('div', 'typing', element('div', 'bubble', dots));
      t.setAttribute('aria-label', '小狐娘正在回复');
      if (turns.length > 1) t.append(element('small', '', turns.length - 1 + ' 条排队中'));
      list.push(t);
    }
    $('thread').replaceChildren(...list);
    if (atEnd || changed || sent) end();
    else hist.scrollTop = hist.scrollHeight - offset;
    $('jump').hidden = nearBottom() && !state.paging.newer;
  };
}
