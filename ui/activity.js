  // Included inside the view closure. No activity or reminder runs a model.
  function bellButton() {
    const button = mini('bell', '查看动态', activityDialog);
    const count = data.feed.active.length;
    if (count) {
      button.classList.add('ringing');
      button.append(el('span', 'bubble', count > 99 ? '99+' : String(count)));
      button.title = '动态 · ' + count + ' 项待跟进';
    }
    return button;
  }

  function localGoal() {
    const value = goal.value.trim();
    const timed = /^(?:请)?(\d{1,4})\s*(分钟|小时)后提醒我[，,：:\s]*(.+)$/u.exec(value);
    if (timed && Number(timed[1]) > 0) {
      return { name: '设提醒', run: () => reminderDialog(timed[3], Number(timed[1]) *
        (timed[2] === '小时' ? 60 : 1), goal.value) };
    }
    if (/^(?:打开|查看)?(?:管家动态|我的提醒|当前进度)$/.test(value)) {
      return { name: '查看', run: activityDialog };
    }
    if (/^(?:电脑[：:]|(?:用)?(?:记事本|笔记|便签|Word|Excel|表格)(?:写下|写入|填写)?[：:]|(?:用浏览器)?打开\s*https?:\/\/|(?:浏览器)?搜索[：:])/i.test(value)) {
      return { name: '本机预览', run: () => {
        if (data.computer.proposal || data.computer.pick || active(data.writer)) {
          switchTab('desk');
          toast('请先处理当前电脑操作。原指令仍保留在管家输入框。');
          return;
        }
        const original = goal.value;
        const request = original.trimStart().replace(/^电脑[：:]\s*/, '');
        if (!request) { switchTab('desk'); return; }
        return previewCommand(request, () => {
          clearGoal(original);
          instruction.value = request;
          tab = 'desk';
        });
      } };
    }
    return null;
  }
  function clearGoal(original) {
    if (goal.value !== original) return;
    goal.value = '';
    goal.style.height = '';
    drafts.delete(topic);
    sendBar();
  }
  function sendBar() {
    const local = localGoal();
    const send = btn(local?.name || '发送', sendGoal, 'solid', local ? 'arrow' : 'send');
    const { settings, brain, access } = data;
    send.disabled = !local && (access !== 'ready' || active(brain));
    const model = data.models.find(m => m.id === settings.model)?.label || settings.model || '跟随 ZCode';
    $('sendbar').replaceChildren(sub(local ? '仅在本机处理' : active(brain) ?
      '管家 · ' + statuses[brain.status] : model), gap(), send);
  }

  function reminderDialog(description = '', minutes = 15, original) {
    const what = field(description, 120, 2, '例如，核对安装包的签名');
    const when = field('', 24);
    when.type = 'datetime-local';
    function setTime(delay) {
      const d = new Date(Math.ceil((Date.now() + delay * 60000) / 60000) * 60000);
      when.value = new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
    }
    setTime(minutes);
    showDialog('新建提醒', [
      label('提醒内容', what), label('本机时间', when),
      div('row wrap', ...[15, 60, 180].map(n =>
        btn(n === 15 ? '15 分钟后' : n / 60 + ' 小时后', () => setTime(n), 'compact line'))),
      div('note', '归入「' + data.topic.title + '」。在 ZCode 和插件运行时提醒，错过的提醒启动后补上。' +
        (!data.settings.notify ? '系统通知已关闭，请在动态里查看。' : '免打扰期间只更新动态。')),
    ], [cancel(), btn('保存提醒', () => change('remind', { topic, title: what.value, at: new Date(when.value).getTime() },
      () => { if (original) clearGoal(original); toast('已加入动态 · ' + date(new Date(when.value).getTime())); }), 'solid', 'clock')]);
    if (!description) what.focus();
  }
  const getJob = id => [data.brain, data.writer, ...data.tasks].find(j => j.id === id);
  const topicName = id => data.topics.find(t => t.id === id)?.title || '全部话题';
  const actionsByReason = {
    computer: '看预览',
    attention: '去处理', unknown: '核对会话', offline: '重新连接', failed: '查看原因', changes: '看检查',
    review: '去验收', running: '看进度', queued: '查看任务', paused: '恢复派发', due: '完成提醒',
  };
  function followAction(item) {
    const job = getJob(item.id);
    if (item.reason === 'offline') return change(data.access === 'denied' ? 'grant' : 'refresh');
    if (item.reason === 'paused') return change('pause', { paused: false });
    if (item.reminder) return change('finishReminder', { id: item.reminder }, () => toast('提醒已完成'));
    if (!job) return activityDialog();
    if (job.canOpen && ['attention', 'running'].includes(item.reason)) return openJob(job);
    if (['brain', 'writer'].includes(job.id)) {
      modal.close();
      return jump(job.topic || topic, job.id === 'writer' ? 'desk' : 'chat');
    }
    return detail(job);
  }
  function later(item, minutes = 15) {
    return change('mark', { key: item.key, mode: 'snooze', minutes }, () => toast(minutes + ' 分钟后再提醒'));
  }
  function actionButton(item) {
    const caption = item.reason === 'computer' && data.writer.note ? '去补充' : actionsByReason[item.reason];
    return btn(caption, () => followAction(item), 'solid compact');
  }
  function nextCard(item, compact = false) {
    const body = div('follow-card column ' + item.reason,
      div('row', el('strong', 'reason', item.label), gap(), sub(date(item.when))),
      title(item.title), div('small muted', item.note));
    body.dataset.row = item.key;
    if (item.topic) body.append(sub(topicName(item.topic)));
    const actions = div('row wrap tight');
    if (item.until || item.hidden) {
      actions.append(sub(item.until ? date(item.until) + ' 再提醒' : '本次已忽略'), gap(),
        btn('恢复', () => change('mark', { key: item.key, mode: 'restore' }), 'compact line'));
    } else {
      actions.append(actionButton(item));
      if (!compact && item.reason === 'changes' && getJob(item.id)?.canOpen) {
        actions.append(btn('拟好返工要求', async () => {
          const job = await call('detail', { id: item.id });
          if (job.status !== 'changes') throw new Error('交付状态已变化，请重新打开。');
          const problems = job.results.flatMap((r, i) => r.passed ? [] :
            ['第 ' + (i + 1) + ' 条 · ' + ruleText(job.checks[i]) + '。' + r.detail]);
          reviseDialog(job, ('请核对以下未通过的检查，按原要求修正，保留已有成果并重新列出交付文件。\n' + problems.join('\n')).slice(0, 1800));
        }, 'compact soft', 'edit'));
      }
      actions.append(btn('15 分钟后', () => later(item), 'compact', 'clock'));
      if (!compact) {
        actions.append(btn('1 小时后', () => later(item, 60), 'compact'));
        if (!item.reminder) actions.append(btn('本次忽略', () =>
          change('mark', { key: item.key, mode: 'hide' }), 'compact'));
      }
    }
    body.append(actions);
    return body;
  }

  function activityRows(list, limit) {
    return list.slice(0, limit).map(job => {
      const button = btn('', () => {
        if (job.id === 'writer' || job.id === 'brain') {
          modal.close();
          return jump(job.topic || topic, job.id === 'writer' ? 'desk' : 'chat');
        }
        return detail(job);
      }, 'timeline-row');
      button.dataset.row = job.id;
      const name = job.title || (job.id === 'writer' ? '电脑 · 模型规划' : '管家主会话');
      const elapsed = Math.max(0, Math.floor((Date.now() - job.updated) / 60000));
      const meta = (job.projectTitle || topicName(job.topic)) + ' · ' + (elapsed < 1 ? '刚刚' :
        elapsed <= 59 ? elapsed + ' 分钟前' : date(job.updated));
      button.append(div('column grow', title(name), sub(meta)), tag(job));
      return button;
    });
  }
  function activityBody(compact = false) {
    const feed = data.feed, n = data.counts;
    const tasks = [...data.tasks].sort((a, b) => b.updated - a.updated);
    const shown = new Set(feed.active.slice(0, compact ? 2 : feed.active.length).map(item => item.id));
    const moving = [data.brain, data.writer, ...tasks].filter(j => !shown.has(j.id) && (active(j) || j.status === 'queued'));
    const done = tasks.filter(j => !shown.has(j.id) && !active(j) && !['queued', 'draft'].includes(j.status));
    const body = [div('totals', ...[[n.active, '执行中'], [n.waiting, '排队'], [n.review, '待验收'], [n.accepted, '已验收']]
      .map(([num, caption]) => div('', el('b', '', String(num)), sub(caption))))];
    if (feed.quiet || !data.settings.notify) body.push(sub(feed.quiet ? '免打扰中 · 仍会更新动态' : '系统通知已关闭'));
    if (feed.active.length) body.push(div('row', title('需要你决定'), gap(), sub(feed.active.length + ' 项')),
      ...feed.active.slice(0, compact ? 2 : feed.active.length).map(item => nextCard(item, compact)));
    else body.push(div('row calm', icon('check'), sub('目前没有需要你决定的事')));
    if (moving.length) body.push(title('正在跟进'), div('timeline', activityRows(moving, compact ? 3 : 125)));
    if (feed.upcoming.length) {
      body.push(title('接下来'));
      for (const item of feed.upcoming.slice(0, compact ? 2 : 40)) {
        const future = div('row', div('column grow brief', title(item.title), sub(date(item.at) + ' · ' + topicName(item.topic))),
          mini('close', '取消这条提醒', () => confirm('取消提醒', item.title, '取消提醒',
            () => change('finishReminder', { id: item.id }))));
        future.dataset.row = item.id;
        body.push(future);
      }
    }
    if (done.length) body.push(title('最近结果'), div('timeline', activityRows(done, compact ? 3 : 12)));
    if (!compact) {
      const dormant = feed.items.filter(item => item.hidden || item.until);
      if (dormant.length) body.push(el('details', '', el('summary', '', '已推迟或忽略 · ' + dormant.length),
        div('column snoozed', ...dormant.map(i => nextCard(i)))));
    }
    return body;
  }
  function progressSheet() {
    const clean = value => String(value || '—').replace(/[\r\n\t]+/g, ' ');
    const rows = [['话题', '项目', '任务', '状态', '通过检查', '最后更新'], ...data.tasks.slice()
      .sort((a, b) => b.updated - a.updated).slice(0, 99).map(j => [topicName(j.topic), j.projectTitle,
        j.title, statuses[j.status], j.total ? j.passed + '/' + j.total : '—', date(j.updated)])];
    const body = rows.map(row => row.map(clean).join('\t')).join('\n');
    if (body.length > 11988) throw new Error('任务文字过长，请先整理旧记录。');
    return previewCommand('Excel：' + body, () => { tab = 'desk'; });
  }
  function activityActions() {
    const canReport = data.tasks.length && !data.computer.pick && !data.computer.proposal && !active(data.writer);
    return [
      canReport ? btn(data.tasks.length > 99 ? '最近 99 项' : '进度表预览', progressSheet, 'compact line', 'table') : null, gap(),
      btn('新建提醒', () => reminderDialog(), 'solid compact', 'add'),
    ];
  }
  const activityOpen = () => modal.open && modal.dataset.activity === 'live';
  function activityDialog() {
    showDialog('管家动态', activityBody(), activityActions());
    modal.dataset.activity = 'live';
  }
  function refreshActivity() {
    // The inbox is live, but a form or a confirmation opened from it stays frozen.
    const list = modal.querySelector('.panel-body');
    const top = list.scrollTop;
    const expanded = list.querySelector('details')?.open;
    const focus = document.activeElement;
    const rowKey = focus?.closest('[data-row]')?.dataset.row;
    const caption = node => node.getAttribute('aria-label') || node.textContent;
    list.replaceChildren(...activityBody());
    modal.querySelector('.panel-actions .row').replaceChildren(...activityActions().filter(Boolean));
    const archive = list.querySelector('details');
    if (expanded && archive) archive.open = true;
    if (focus && !focus.isConnected) {
      const button = [...modal.querySelectorAll('button,summary')].find(node =>
        node.closest('[data-row]')?.dataset.row === rowKey && caption(node) === caption(focus));
      (button || modal.querySelector('.panel-title button')).focus({ preventScroll: true });
    }
    list.scrollTop = top;
  }
  function drawActivity() {
    const first = data.feed.active[0];
    const nudge = $('nudge'), rail = $('rail');
    nudge.replaceChildren();
    rail.hidden = tab !== 'chat' || !(data.tasks.length || active(data.writer) || data.feed.items.length || data.feed.upcoming.length);
    if (rail.hidden) rail.replaceChildren();
    else {
      const oldY = rail.scrollTop;
      rail.replaceChildren(div('row', el('h2', '', '管家动态'), gap(), btn('查看全部', activityDialog, 'compact', 'arrow')),
        ...activityBody(true), btn('新建提醒', () => reminderDialog(), 'line compact', 'add'));
      rail.scrollTop = oldY;
    }
    if (tab !== 'chat') return;
    if (!first) {
      const pending = data.tasks.filter(job => ['running', 'stopping', 'sending'].includes(job.status));
      if (['running', 'stopping', 'sending'].includes(data.writer.status)) pending.push(data.writer);
      if (pending.length) {
        const indicator = btn('', activityDialog, 'inflight', 'clock');
        const queued = data.counts.waiting ? ' · ' + data.counts.waiting + ' 项排队' : '';
        indicator.append(el('span', 'grow', '正在跟进 ' + pending.length + ' 项' + queued), '看进度', icon('arrow'));
        nudge.append(indicator);
      }
      return;
    }
    const open = btn('', activityDialog, 'peek grow');
    open.append(icon('bell'), div('column grow', el('strong', '', first.label +
      (data.feed.active.length > 1 ? ' · 另有 ' + (data.feed.active.length - 1) + ' 项' : '')),
    el('span', 'ellipsis', first.title)));
    nudge.append(div('row nudge', open, actionButton(first), mini('clock', '15 分钟后再提醒', () => later(first))));
  }
