import { previewTable } from './format.js';
import { act } from './bridge.js';
import { element, svg, actions, btn, row, dateStamp, size, toast } from './dom.js';
const jobIcon = {
  session: 'code',
  assignment: 'code',
  routine: 'time',
  compose: 'file',
  computer: 'computer',
  report: 'activity',
  document: 'file',
  research: 'search',
  launch: 'computer',
  link: 'link',
  search: 'search',
  watch: 'activity',
  reminder: 'bell',
  schedule: 'time',
  turn: 'chat',
};
import { stateLabel, ongoing, scheduled } from '../shared/labels.mjs';
function verifyInfo(j, first) {
  const wrap = element('div', 'summary approval');
  const fact = (label, value) =>
    element('div', 'riskLine', element('span', '', label), element('strong', '', value));
  const details = (label, text) =>
    element('details', '', element('summary', '', label), element('div', '', text));
  const a = j.approval;
  if (j.resumeInfo) {
    const r = j.resumeInfo;
    wrap.append(
      element('div', 'commonScope', '已核实 ' + r.count + ' 步，剩余 ' + r.steps.length + ' 步'),
      ...r.steps.map((step, i) => fact(i ? '第 ' + (r.count + i + 1) + ' 步' : '下一步', step)),
      fact(j.web ? '重新打开' : '再次确认', r.target),
      fact('模型可见', r.visible),
      element(
        'div',
        'reviewCost',
        (j.web ? '仅限同站公开页面' : '仅限原窗口') +
          '，操作总计不超过 ' +
          (r.budget + r.count) +
          ' 步。画面仅在本机显示。',
      ),
      details('查看原始要求', j.web?.goal || j.target),
    );
  } else if (a && a.original === j.note) {
    if (first)
      wrap.append(element('div', 'commonScope', '只读项目副本 · 筛选后的文本交给模型，每项单独确认。'));
    const title = element('strong', '', '项目「' + a.project + '」');
    title.title = a.path;
    const cost = [
      a.limit ? '报告可重读 ' + a.limit + ' 次' : '',
      a.compose ? '汇总可修订 ' + a.compose + ' 次' : '',
    ].filter(Boolean);
    wrap.append(
      element('div', 'scopePath', title, element('small', '', a.path)),
      j.target ? element('div', '', j.target) : '',
      element('div', 'reviewCost', cost.length ? cost.join(' · ') + '，可能增加费用。' : '使用模型额度。'),
    );
  } else if (j.web) {
    const w = j.web;
    const pages = w.pages || [w.url];
    const host = pages.map(u => new URL(u).hostname);
    wrap.append(
      fact(
        '访问网站',
        [...new Set(host)].join('、') + (pages.length > 1 ? ' · ' + pages.length + ' 个标签页' : ''),
      ),
      fact('站内搜索词', w.terms.length ? w.terms.join('、') : '不发送搜索词'),
      fact('模型可见', '相关网页文字，画面只在本机显示'),
      element('div', '', j.note),
      details('网址与原始要求', pages.join('\n') + '\n' + (w.goal || '')),
    );
  } else if (j.instructions && j.kind === 'session') {
    wrap.append(
      element('div', '', j.target),
      element('div', '', j.note),
      details('附带的工具说明', j.instructions),
    );
  } else wrap.textContent = [j.target, j.at ? dateStamp(j.at) : '', j.note].filter(Boolean).join('\n');
  return wrap;
}
const jobIconOf = j =>
  jobIcon[j.kind] ||
  { browse: 'link', forget: 'memory', manage: 'time', digest: 'file' }[j.kind] ||
  'activity';

function createCards({ openPanel, jobAction, quote, sid, nearBottom, end, refresh, closePanel }) {
  // Request details on demand. Never put command text in the transcript,
  // pending count, model prompt or notification.
  function promptControls(j, compact) {
    const target = { space: j.space, job: j.id, rev: j.rev };
    const run = (op, args) => act('sessions', { ...target, op, ...args });
    const box = element('div', 'taskPrompt');
    const review = btn(
      j.nativePrompt === 'permission' ? '更多选项' : '查看请求',
      'list',
      async e => {
        if (!e.isTrusted || !box.isConnected || review.disabled) return;
        review.disabled = true;
        try {
          await run('nativeReview');
        } finally {
          review.disabled = false;
        }
      },
      j.nativePrompt === 'native' ? 'primary' : 'pill',
    );
    const fallback = btn('查看原任务', 'arrow', () => run('openPending'), 'linkButton');
    if (j.nativePrompt === 'question') {
      box.append(
        actions(
          btn(
            '回答原任务',
            'reply',
            () => openPanel('sessions', { mode: 'question', job: j.id, rev: j.rev, title: j.title }),
            'primary',
          ),
          review,
        ),
      );
    } else if (j.nativePrompt === 'permission') {
      box.append(element('small', '', '正在核对请求…'));
      run('prompt')
        .then(({ stamp, tool, detail, scope }) => {
          if (!box.isConnected || sid() !== j.space) return;
          const follow = nearBottom() && box.closest('#thread');
          const js = tool === 'mcp__node_repl__js' && typeof detail.code === 'string';
          const title = js ? '运行 JavaScript' : tool;
          const source = element('strong', '', title);
          const input = element(
            'pre',
            'operation',
            js ? detail.code : Object.keys(detail).length ? JSON.stringify(detail, null, 2) : '无附加参数',
          );
          input.tabIndex = 0;
          input.setAttribute('aria-label', '申请执行的操作');
          const tools = element('div', 'promptScope', source, element('small', '', scope));
          const info = element('div', 'promptBody', tools);
          if (js && typeof detail.title === 'string')
            info.append(element('div', 'promptCaption', detail.title));
          info.append(input);
          if (js) {
            const { code, ...args } = detail;
            info.append(
              element(
                'details',
                'rawTool',
                element('summary', '', '工具与其他参数'),
                element('small', '', tool),
                element('pre', 'operation', JSON.stringify(args, null, 2)),
              ),
            );
          }
          const decide = decision => async event => {
            if (!event.isTrusted || !box.isConnected || allow.disabled || sid() !== j.space) return;
            allow.disabled = deny.disabled = review.disabled = true;
            try {
              await run('answer', { stamp, decision, confirm: true });
              if (box.closest('dialog')) closePanel();
              toast(decision === 'deny' ? '已拒绝本次操作。' : '仅允许了这一次。');
            } finally {
              await refresh();
              if (box.isConnected) allow.disabled = deny.disabled = review.disabled = false;
            }
          };
          const allow = btn('仅允许这一次', 'check', decide('allowOnce'), 'primary');
          const deny = btn('拒绝', null, decide('deny'));
          box.replaceChildren(info, actions(allow, deny, review));
          if (follow) end();
        })
        .catch(() => {
          box.replaceChildren(actions(review, fallback));
        });
    } else box.append(actions(review, fallback));
    if (compact) return box;
    return element(
      'div',
      'taskReview',
      box,
      actions(btn('结束跟进', 'stop', () => jobAction(j, 'stop'), 'linkButton')),
    );
  }

  function fileCard(f) {
    const isSheet = f.format === 'sheet' || /\.xlsx$/i.test(f.title);
    const open = () => openPanel('preview', { id: f.id });
    const sub = [f.applied ? '已写回' : f.canApply ? '待写回' : f.imported ? '旧版文件' : '', size(f.size)]
      .filter(Boolean)
      .join(' · ');
    const r = row(isSheet ? 'sheet' : 'file', f.title, sub, open, isSheet ? 'sheet' : 'file', svg('right'));
    const n = element('div', 'card fileCard', r);
    n.dataset.file = f.id;
    if (f.snippet) {
      const snippet =
        f.format === 'sheet'
          ? previewTable(f.snippet, true)
          : element('div', 'snippet', f.snippet.slice(0, 230));
      snippet.onclick = () => {
        if (!getSelection()?.toString()) open();
      };
      n.append(snippet);
    }
    return n;
  }
  function controls(j, compact = false) {
    const opts = [];
    const button = (name, label, icon, cls = 'pill') => btn(label, icon, () => jobAction(j, name), cls);
    if (j.successor)
      return actions(btn('查看接续任务', 'right', () => openPanel('detail', { id: j.successor }), 'pill'));
    if (j.kind === 'session' && j.state !== 'waiting') {
      if (j.session && j.tracking && j.nativePrompt) {
        if (j.space !== sid())
          return compact ? actions(btn('查看待办', 'chat', () => openPanel('detail', { id: j.id }))) : null;
        return promptControls(j, compact);
      }
      if (j.session && j.tracking && j.state === 'attention')
        opts.push(
          btn(
            '去原任务处理',
            'arrow',
            () => act('sessions', { space: j.space, op: 'openPending', job: j.id, rev: j.rev }),
            'primary',
          ),
        );
      const active = j.tracking && compact;
      if (j.canReconnect) opts.push(button('retry', '重新跟进', 'rotate', 'primary'));
      if (j.session && !(j.tracking && j.state === 'attention')) {
        opts.push(
          btn(active ? '原任务' : '原生任务', active ? null : 'code', () => openPanel('sessions', j.session)),
        );
        if (j.state !== 'archived' && quote)
          opts.push(
            btn(active ? '补充' : j.canReconnect ? '补充要求' : '继续这项任务', 'reply', () =>
              quote({ job: j.id }),
            ),
          );
      }
      if (j.canInterrupt) {
        const stop = button('stopTracked', '停止本轮', 'stop');
        stop.title = '核对后停止原任务正在执行的这一轮';
        opts.push(stop);
      }
      if (j.tracking) {
        const unfollow = button('stop', '结束跟进');
        unfollow.title = '只停止跟进，原任务继续运行';
        opts.push(unfollow);
      }
      if (!j.tracking && ['attention', 'interrupted'].includes(j.state))
        opts.push(button('dismiss', '已查看'));
      if (opts.length) return actions(...opts);
      return;
    }
    if (j.state === 'waiting') {
      opts.push(button('approve', j.kind === 'schedule' ? '按计划查询' : '确认执行', 'check', 'primary'));
      opts.push(button('stop', '取消'));
    } else if (ongoing(j)) {
      if (j.obstacle)
        opts.push(btn('查看前一步', 'activity', () => openPanel('detail', { id: j.obstacle }), 'primary'));
      if (j.kind === 'assignment' && !j.obstacle) opts.push(button('pause', '暂停', 'pause'));
      opts.push(button('stop', '停止', 'stop'));
    } else if (scheduled(j)) {
      opts.push(j.state === 'paused' ? button('continue', '继续', 'play') : button('pause', '暂停', 'pause'));
      if (!compact)
        opts.push(button('stop', j.kind === 'assignment' ? '停止任务' : '结束跟进', null, 'danger'));
    } else if (j.operation) {
      if (j.operation === 'resume') opts.push(button('retry', '从下一步继续', 'play', 'primary'));
      else if (quote) opts.push(btn('说明剩余步骤', 'reply', () => quote({ job: j.id }, j.space)));
    } else if (['failed', 'interrupted', 'stopped'].includes(j.state) && j.kind !== 'legacy') {
      opts.push(
        j.recoverDraft
          ? button('recoverTurn', '恢复到输入框', 'rotate')
          : button('retry', j.draftCount ? '从草稿继续' : '重试', 'rotate'),
      );
    }
    if (j.canRecheck) opts.unshift(button('recheck', '单独复核', 'check', 'primary'));
    if (
      !j.operation &&
      !j.question &&
      j.state === 'attention' &&
      ['assignment', 'computer', 'browse'].includes(j.kind)
    )
      opts.push(button('retry', '重新派发', 'rotate'));
    if (j.state === 'attention' && j.kind === 'compose') opts.push(button('retry', '重新汇总', 'rotate'));
    if (j.kind === 'reminder' && ['scheduled', 'done'].includes(j.state))
      opts.push(button('snooze', '15 分钟后提醒', 'time'));
    if (j.kind === 'assignment' && j.question)
      opts.unshift(btn('回答问题', 'reply', () => openPanel('handoff', { job: j }), 'primary'));
    else if (
      !compact &&
      j.kind === 'assignment' &&
      ['running', 'checking', 'queued', 'paused', 'blocked', 'attention', 'interrupted', 'failed'].includes(
        j.state,
      )
    )
      opts.push(btn('换任务接手', 'reply', () => openPanel('handoff', { job: j }), 'pill'));
    if (opts.length) return actions(...opts);
  }
  function jobTitle(j) {
    if (j.livePaused || j.tracking) return j.note;
    const extra =
      scheduled(j) && j.at
        ? dateStamp(j.at)
        : ongoing(j) && j.state !== 'blocked'
          ? j.note
          : j.obstacle
            ? j.note
            : '';
    return [stateLabel(j), extra].filter(Boolean).join(' · ');
  }
  function jobCard(j, first = true) {
    const n = element(
      'div',
      'card workCard',
      row(jobIconOf(j), j.title, jobTitle(j), () => openPanel('detail', { id: j.id }), j.kind, svg('right')),
    );
    if (j.state === 'waiting') n.append(verifyInfo(j, first));
    if (j.nativePrompt === 'permission') n.classList.add('permissionCard');
    const c = j.kind === 'computer' && j.state === 'running' ? null : controls(j, true);
    if (c) n.append(c);
    return n;
  }

  return { fileCard, jobCard, controls, jobTitle };
}

export { jobIconOf, createCards, verifyInfo };
