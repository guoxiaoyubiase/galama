import { needed, permissions } from '../shared/labels.mjs';
import { desktopPet } from './bridge.js';
import { browserToolbar } from './desk.js';
import { createMini } from './mini.js';
import { createThread } from './thread.js';
import { trackReading } from './reading.js';
import { updateProfile } from './profile.js';
import { panes } from './panels.js';
import { dialogContents } from './dialogs.js';
import { command, controlBar } from './control.js';
import { completion } from './extensions.js';
import { createViewer } from './video.js';
import { createCards } from './work.js';
import { act, bridge } from './bridge.js';
import { $, element, svg, span, toast, safely, btn, icon } from './dom.js';
function referenceLink(ref) {
  const b = btn(
    ref.title,
    'reply',
    () => {
      if (mini)
        return bridge.mini({ kind: 'open', detail: ref.job || { space: sid(), message: ref.message } });
      if (ref.file) return openPanel('preview', { id: ref.file });
      if (ref.job) return openPanel('detail', { id: ref.job });
      const target = $('thread').querySelector('[data-n="' + ref.message + '"]');
      if (!target) {
        if (!ref.message) return toast('没有找到原消息。');
        ui.seek(sid(), ref.message);
        return refresh();
      }
      target.scrollIntoView({ block: 'center' });
      target.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 400 });
    },
    'reference',
  );
  b.title = ref.title;
  return b;
}
async function jobAction(j, name, confirmed = false) {
  if (name === 'recoverTurn') {
    if (
      j.space !== sid() ||
      composing ||
      sending ||
      area.value ||
      state.reference ||
      attachment ||
      readingFiles
    )
      return toast('请先处理输入框里的草稿或引用。');
    const restored = await act(name, { space: j.space, id: j.id, rev: j.rev });
    if (sid() !== j.space) return;
    if (!area.value) area.value = restored.goal;
    if (restored.reference) await quote(restored.reference, j.space);
    closePanel();
    await refresh();
    resize();
    setFocus();
    toast('草稿已恢复。请核对附件后发送。');
    return;
  }
  if (name === 'stopTracked') {
    await act('sessions', { op: 'stopTracked', space: j.space, job: j.id, rev: j.rev });
    closePanel();
    await refresh();
    end();
    return;
  }
  if (name === 'recheck' && !confirmed)
    return ask(
      '单独复核',
      '核对「' +
        j.title +
        '」原有文件和来源，再交给管家复核一次，会使用模型额度。不重新派发 ZCode，也不运行测试或自动返工。',
      () => jobAction(j, name, true),
      '开始复核',
    );
  await act(name, {
    id: j.id,
    rev: j.rev,
    confirm: confirmed || (j.kind === 'session' && name === 'approve'),
  });
  if (name === 'retry') {
    closePanel();
    toast(
      j.canReconnect
        ? '正在核对原回合，没有重发任务。'
        : j.operation === 'resume'
          ? '请在对话里核对剩余步骤。'
          : '已重新安排，请查看对话。',
    );
  }
  if (name === 'snooze') toast('15 分钟后再提醒你。');
  await refresh();
}
const mini = desktopPet || location.hash === '#mini' ? createMini(desktopPet) : null;
const area = $('text'),
  sheet = $('sheet'),
  body = $('panelBody'),
  hist = $('history');
let state,
  readingFiles = false,
  attachment,
  panel = null,
  pick = null,
  activePose = 0,
  poseUntil = 0,
  lastSpace = '',
  queued = false,
  fetching = false,
  firstRetry,
  cursor,
  scrollTo;
let sending = false,
  composing = false,
  pickCount = 0;
const rail = $('rail'),
  railBody = $('railBody'),
  railHead = $('railHeading'),
  wide = matchMedia('(min-width: 794px)');
let docked,
  expanded = false,
  railPanel,
  railKey = '',
  railTab = 'activity',
  showFiles = 8,
  showPast = 12;
const theme = matchMedia('(prefers-color-scheme: dark)');
const sid = () => state.space.id;
const myTurns = () => state.typing.filter(t => t.space === sid());
const setFocus = () => {
  if ($('amend').hidden && !sheet.open && (!mini || mini.isWriting())) area.focus({ preventScroll: true });
};
const live = controlBar({ refresh, openPanel, focus: setFocus });
const viewer = mini
  ? null
  : createViewer(jobAction, picture =>
      browserToolbar(picture, (words, local) => {
        const value =
          (local ? '关于本机网页中的「' : '关于当前网页的「') + words.replace(/[「」“”"‘’]/gu, ' ') + '」，';
        if (area.value.length + value.length + 1 > 7000) return toast('输入框文字太长，请缩短草稿后再引用。');
        area.value += (area.value ? '\n' : '') + value;
        area.oninput();
        area.focus();
      }),
    );
function resize() {
  $('firstUsage').hidden = !state?.welcome || !state.modelReady || !area.value.trim();
  $('starters').hidden = !state?.welcome || !!area.value || !!attachment || !!state.reference;
  area.style.height = '36px';
  area.style.height = Math.max(36, area.scrollHeight) + 'px';
  $('send').disabled = sending || (!area.value.trim() && !myTurns().length);
  const name = area.value.trim() || !myTurns().length ? 'send' : 'stop';
  if ($('send').dataset.op !== name) {
    $('send').dataset.op = name;
    $('send').replaceChildren(svg(name));
    $('send').title = name === 'send' ? '发送' : '停止本次回复';
    $('send').setAttribute('aria-label', $('send').title);
  }
}
function attach() {
  $('selected').hidden = !attachment;
  $('selected').replaceChildren();
  if (!attachment) return;
  const files = attachment.files;
  for (const [i, f] of files.entries()) {
    const caption = f.thumbnail ? f.width + ' × ' + f.height : f.chars + ' 字';
    const label = (files.length > 1 ? i + 1 + ' · ' : '') + (f.extracted || f.name) + ' · ' + caption;
    const discardFile = async () => {
      await act('dropAttachment', { space: sid(), id: f.id });
      await refresh();
      setFocus();
    };
    if (f.extracted) {
      const preview = btn(label, 'file', showPanel('extracted', { id: f.id }), 'chip');
      preview.title = '预览提取的文字 · ' + f.extracted;
      const discard = icon('x', '移除 ' + f.extracted, discardFile);
      $('selected').append(element('div', 'extractedFile', preview, discard));
      continue;
    }
    const remove = btn(label, 'x', discardFile, 'chip');
    remove.title = '移除 ' + label;
    remove.setAttribute('aria-label', remove.title);
    if (f.thumbnail) {
      const img = element('img', 'thumbnail');
      img.src = f.thumbnail;
      img.alt = f.name;
      remove.prepend(img);
    }
    $('selected').append(remove);
  }
}
function nearBottom() {
  return hist.scrollHeight - hist.clientHeight - hist.scrollTop < 58;
}
function end() {
  hist.scrollTop = hist.scrollHeight;
  $('jump').hidden = true;
}
const railTabs = { activity: '活动', files: '文件', settings: '自定义' };
let railTrigger;
function railOpen() {
  if (mini) return false;
  const full = wide.matches && (docked ?? state?.panelVisible ?? true);
  const shown = full || (!wide.matches && expanded);
  document.body.classList.toggle('docked', full);
  document.body.classList.toggle('overlay', shown && !full);
  rail.hidden = !shown;
  $('veil').hidden = !shown || full;
  $('chat').inert = shown && !full;
  $('railStop').hidden = !shown || full || !state?.control;
  const toggle = $('railButton');
  if (toggle) {
    toggle.hidden = full;
    toggle.setAttribute('aria-expanded', String(shown));
  }
  if (!shown) {
    railKey = '';
    railPanel = null;
  }
  return shown;
}
async function showRail(tab = railTab, detail) {
  if (!state) return;
  const entering = !wide.matches && !expanded;
  if (entering) railTrigger = document.activeElement;
  if (sheet.open) closePanel();
  const bottom = nearBottom();
  if (wide.matches) {
    if (docked === false || (!docked && !state.panelVisible)) {
      docked = true;
      await act('panel', { visible: true });
    }
  } else expanded = true;
  railTab = tab;
  railKey = '';
  railPanel = { name: detail ? 'detail' : tab, args: detail ? { id: detail } : {}, rail: true };
  railOpen();
  await refreshRail(true);
  if (bottom) end();
  if (entering && !wide.matches && expanded && !rail.contains(document.activeElement))
    $('railDismiss').focus({ preventScroll: true });
}
function hideRail() {
  const bottom = nearBottom();
  if (wide.matches) {
    docked = false;
    act('panel', { visible: false }).catch(() => {});
  }
  expanded = false;
  railOpen();
  if (bottom) end();
  reading?.();
  if (railTrigger?.isConnected && !railTrigger.closest('[hidden]') && railTrigger !== document.body)
    railTrigger.focus({ preventScroll: true });
  else setFocus();
  railTrigger = undefined;
}
async function refreshRail(force = false) {
  if (!state || !railOpen()) return;
  if (!railPanel) railPanel = { name: railTab, args: {}, rail: true };
  const key = JSON.stringify([
    sid(),
    railTab,
    railPanel.name,
    railPanel.args,
    showFiles,
    showPast,
    state.jobs.map(j => [j.id, j.rev]),
    state.files.map(f => [f.id, f.applied]),
    state.uploads?.map(f => f.id),
    state.settings,
    state.tools,
    state.memories.length,
    state.pinned,
    state.lines,
    state.projects,
    state.remote,
    state.permission,
  ]);
  if (!force && key === railKey) return;
  railKey = key;
  for (const tab of $('sections').children) {
    const active = tab.dataset.tab === railTab;
    tab.tabIndex = active ? 0 : -1;
    tab.setAttribute('aria-selected', String(active));
    if (active) railBody.setAttribute('aria-labelledby', tab.id);
  }
  await renderPanel(railPanel, !force);
}
async function quote(ref, space = sid()) {
  await act('reference', { space, ...ref });
  if (sheet.open) closePanel();
  if (!wide.matches) hideRail();
  await refresh();
  setFocus();
}
function context() {
  const ref = state.reference;
  $('replying').hidden = !ref;
  $('replying').replaceChildren(...(ref ? [referenceLink(ref), icon('x', '取消引用', () => quote({}))] : []));
  if (mini) return;
  const { space, settings: s } = state;
  const policy = $('permission');
  policy.hidden = false;
  policy.title = '授权模式 · ' + permissions[state.permission][0];
  policy.toggleAttribute('data-explicit', state.permission !== 'follow');
  const items = [];
  if (space.title !== '小狐娘') items.push(btn(space.title, 'chat', () => openPanel('menu'), 'chip'));
  const pinned = state.lines.find(x => x.id === state.pinned);
  if (pinned)
    items.push(
      btn(pinned.name, 'folder', () => openPanel('line', { id: pinned.id }), 'chip'),
      icon('x', '取消固定事项', async () => {
        await act('pin', { space: space.id, id: '' });
        await refresh();
      }),
    );
  if (space.root)
    items.push(
      btn(
        state.projects.length > 1 ? state.projects.length + ' 个项目' : space.root,
        'folder',
        () => openPanel('project'),
        'chip',
      ),
    );
  if (state.tools?.active || state.tools?.mobile || state.tools?.desktop) {
    const computer = state.tools.active === 'computer-use' || (!state.tools.active && state.tools.desktop);
    const label = computer ? '电脑' : state.tools.active ? '网页' : '';
    const caption = [label, state.tools.desktop ? '整屏实况' : '', state.tools.mobile ? '手机预览' : '']
      .filter(Boolean)
      .join(' · ');
    const chip = btn(caption, computer ? 'computer' : 'link', showPanel('tools'), 'chip');
    chip.title = '操作工具偏好，可随时更改';
    items.push(chip);
  }
  if (state.desk) {
    const d = state.desk;
    const send = op => async () => {
      await act('desk', { space: space.id, turn: d.turn, op });
      await refresh();
    };
    const link = btn(
      d.visible
        ? '收起网页'
        : d.local
          ? '本机网页'
          : d.tabs.length > 1
            ? d.tabs.length + ' 个标签页'
            : '继续浏览',
      'link',
      send(d.visible ? 'hide' : 'show'),
      'chip',
    );
    link.title = (d.title || '') + ' · 本机保留，空闲 15 分钟后关闭';
    items.push(link);
    if (!d.visible) items.push(icon('x', '关闭保留的网页', send('close')));
  }
  const pending = state.jobs.filter(needed);
  if (state.remote?.phase === 'request')
    items.push(btn('配对请求', 'bell', () => openPanel('remote'), 'chip decisionChip'));
  if (pending.length)
    items.push(btn(pending.length + ' 项待处理', 'bell', () => openPanel('decisions'), 'chip decisionChip'));
  if (s.pause) items.push(btn('恢复后台', 'play', () => updateSettings({ pause: false }), 'chip'));
  if (!s.proactive && !s.pause)
    items.push(btn('开启跟进', 'bell', () => updateSettings({ proactive: true }), 'chip'));
  $('context').replaceChildren(...items);
  const a = $('alert');
  a.hidden = !state.warning && state.modelReady;
  if (!a.hidden)
    a.replaceChildren(
      state.warning || '未找到模型密钥。',
      btn('查看设置', null, showPanel(state.modelReady ? 'settings' : 'models'), 'linkButton'),
    );
}
async function refresh() {
  if (fetching) {
    queued = true;
    return;
  }
  fetching = true;
  try {
    do {
      queued = false;
      const position = cursor;
      let data;
      try {
        data = await act('snapshot', {
          count: 90,
          cursor: position,
          fileCount: showFiles,
          pastCount: showPast,
        });
      } catch (error) {
        if (state) throw error;
        // The host may be restarting as the view mounts. Retry only the
        // first read, never a send. Keep the update listener and retry UI live.
        const alert = $('alert');
        alert.hidden = false;
        alert.replaceChildren('尚未连接到小狐娘。', btn('重新连接', null, refresh, 'linkButton'));
        firstRetry ??= setTimeout(safely(refresh), queued ? 0 : 900);
        return;
      }
      if (position !== cursor) {
        queued = true;
        continue;
      }
      const changed = data.space.id !== lastSpace;
      if (changed) {
        lastSpace = data.space.id;
        area.value = data.draft ?? '';
        if (cursor?.space !== lastSpace) cursor = null;
      }
      if (changed || data.attachment?.id !== attachment?.id) {
        attachment = data.attachment;
        attach();
      }
      if (!state) {
        clearTimeout(firstRetry);
        $('compose').inert = false;
      }
      state = data;
      live.render(state, !!mini);
      viewer?.(state);
      if (changed) {
        showFiles = 8;
        showPast = 12;
        railPanel = null;
        railKey = '';
      }
      if (mini) {
        context();
        profile();
        resize();
        mini.render(data);
        continue;
      }
      if (data.openDetail?.message) {
        if (data.openDetail.space === sid() && Number.isSafeInteger(data.openDetail.message)) {
          ui.seek(sid(), data.openDetail.message);
          queued = true;
          continue;
        }
        data.openDetail = null;
      }
      railOpen();
      context();
      conversation(ui, changed);
      if (scrollTo?.space === sid() && scrollTo === position) {
        const target = $('thread').querySelector('[data-n="' + scrollTo.n + '"]');
        if (target) {
          const match = scrollTo.where === 'match';
          target.scrollIntoView({ block: match ? 'center' : scrollTo.where === 'older' ? 'end' : 'start' });
          if (match) target.animate([{ opacity: 0.3 }, { opacity: 1 }], { duration: 480 });
        }
        scrollTo = null;
      }
      profile();
      resize();
      if (['plans', 'decisions'].includes(data.openDetail)) await openPanel(data.openDetail);
      else if (data.openDetail)
        await showRail('activity', data.openDetail === 'activity' ? undefined : data.openDetail);
      await refreshRail();
      reading?.();
      if (changed && !sheet.open) setFocus();
      if (panel && sheet.open) {
        if (['detail', 'memory', 'decisions', 'remote'].includes(panel.name)) await renderPanel(panel, true);
      }
    } while (queued);
  } finally {
    fetching = false;
  }
}
async function send() {
  slash.close();
  if (!state || sending || composing) return;
  if (readingFiles) return toast('文件还在读取，请稍后发送。');
  const goal = area.value.trim(),
    space = sid(),
    message = area.value;
  if (!goal) {
    const turn = myTurns()[0];
    if (turn) await jobAction(turn, mini ? 'stopReply' : 'stop');
    return;
  }
  sending = true;
  cursor = scrollTo = null;
  resize();
  try {
    const a = attachment;
    const steering = state.control && !a && !state.reference && command(goal);
    if (steering) {
      if (mini && state.control.space !== space && !['stop', 'pause'].includes(steering.operation))
        return toast('操作来自另一条对话，请点击进度气泡核对后继续。');
      await live.send(steering);
      if (sid() === space && area.value === message) await act('draft', { space, text: '' });
    } else if (!a && /^\/new-(bunny|galama)$/.test(goal)) {
      await act('reset', { space });
      await act('draft', { space, text: '' });
    } else await act('send', { goal, space, attachment: a?.id, reference: state.reference });
    if (sid() === space) {
      if (area.value === message) area.value = '';
      if (a === attachment) {
        attachment = null;
        attach();
      }
    }
    mini?.sent();
    await refresh();
    end();
  } finally {
    sending = false;
    resize();
    setFocus();
  }
}
async function updateSettings(values) {
  await act('settings', { values });
  await refresh();
}
const titles = {
  menu: '小狐娘',
  activity: '活动',
  detail: '工作详情',
  files: '文件',
  preview: '文件预览',
  memory: '记忆',
  sent: '本次会话的附件',
  extracted: '提取的文字',
  editMem: '记忆',
  settings: '设置',
  preferences: '我的偏好',
  quiet: '免打扰',
  add: '添加',
  project: '关联项目',
  catalog: '从 ZCode 选择',
  skills: '选择技能',
  extensions: '命令与扩展',
  permission: '授权模式',
  tools: '操作工具',
  feedback: '问题反馈',
  usage: '最近 30 天的模型用量',
  remote: '远程协作',
  decisions: '待处理',
  handoff: '交接任务',
  plans: '定时任务',
  moveDelivery: '调整所属事项',
  lines: '我的事项',
  line: '事项详情',
  editLine: '编辑事项',
  models: '模型搭配',
  conversation: '新对话',
  ask: '请确认',
  pick: '操作电脑',
};
const showPanel = (name, args) => () => openPanel(name, args);
function closePanel() {
  const old = panel;
  panel = null;
  if (sheet.open) sheet.close();
  // Do not leave the previous attachment or file preview in the next dialog.
  body.replaceChildren();
  delete sheet.dataset.file;
  $('panelHead').replaceChildren();
  if (old?.name === 'pick') {
    pickCount++;
    pick = null;
    act('cancelPick').catch(() => {});
  }
  setFocus();
}
function back() {
  if (panel?.parent) {
    panel = panel.parent;
    return renderPanel(panel);
  }
  closePanel();
}
function openPanel(name, args = {}) {
  if (mini) {
    bridge.mini({ kind: 'open' });
    return;
  }
  if (Object.hasOwn(railTabs, name)) return safely(showRail)(name);
  if (name === 'detail' && !sheet.open && !rail.hidden) return safely(showRail)('activity', args.id);
  const parent = sheet.open ? panel : null;
  panel = { name, args, parent };
  return safely(renderPanel)(panel, false);
}
function ask(title, text, action, yes = '确认', danger = false) {
  return openPanel('ask', { title, text, yes, danger, action });
}
async function renderPanel(p, update = false) {
  if (!p || p !== (p.rail ? railPanel : panel)) return;
  const dest = p.rail ? railBody : body;
  const { name, args: a } = p,
    scroll = update ? dest.scrollTop : 0;
  const head = [],
    content = [];
  const add = (...nodes) => content.push(...nodes.filter(Boolean));
  const go = async id => {
    await act('switch', { id });
    closePanel();
    if (!wide.matches) hideRail();
    await refresh();
  };
  const small = (i, t, fn) => head.push(icon(i, t, fn));
  let title = a.title || titles[name];
  if (Object.hasOwn(panes, name)) {
    title = (await panes[name](ui, { add, a, go })) || title;
  } else title = await dialogContents(ui, p, { add, go, small, title });
  if (p.rail) {
    if (p !== railPanel) return;
    railHead.hidden = name !== 'detail';
    if (!railHead.hidden) {
      const caption = span(title);
      caption.title = title;
      railHead.replaceChildren(
        icon('back', '返回活动', () => showRail('activity')),
        caption,
      );
    }
    dest.replaceChildren(...content);
    dest.scrollTop = scroll;
    dest.dataset.page = name;
    return;
  }
  if (panel !== p) return;
  if (p.parent) head.unshift(icon('back', '返回', back));
  const h = element('div', 'ell', title);
  h.id = 'panelTitle';
  h.title = title;
  head.splice(p.parent ? 1 : 0, 0, h);
  head.push(icon('x', '关闭', closePanel));
  sheet.className =
    { activity: 'floating', detail: 'floating', preview: 'preview', menu: 'menu', add: 'add' }[name] || '';
  $('panelHead').replaceChildren(...head);
  body.replaceChildren(...content);
  if (name === 'preview') sheet.dataset.file = a.id;
  else delete sheet.dataset.file;
  if (!sheet.open) sheet.showModal();
  body.scrollTop = scroll;
  if (!update) {
    if (['editMem', 'preferences', 'conversation'].includes(name))
      body.querySelector('input,textarea')?.focus();
    else sheet.focus({ preventScroll: true });
  }
}
function setup() {
  $('compose').inert = true;
  const closeRail = icon('pane', '收起资料栏', hideRail);
  closeRail.id = 'railDismiss';
  const stopRail = btn(
    'Esc 停止操作',
    'stop',
    () => state?.control && live.send({ operation: 'stop' }),
    'danger',
  );
  stopRail.id = 'railStop';
  stopRail.hidden = true;
  stopRail.setAttribute('aria-keyshortcuts', 'Escape');
  $('railCorner').append(stopRail, closeRail);
  $('veil').onclick = hideRail;
  $('identity').onclick = safely(() => showRail('settings'));
  for (const [id, label] of Object.entries(railTabs)) {
    const tab = btn(label, null, () => showRail(id), 'tab');
    tab.id = 'tab-' + id;
    tab.dataset.tab = id;
    tab.setAttribute('role', 'tab');
    tab.setAttribute('aria-controls', 'railBody');
    tab.onkeydown = e => {
      if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
      const keys = Object.keys(railTabs);
      const k =
        e.key === 'Home'
          ? 0
          : e.key === 'End'
            ? 2
            : (keys.indexOf(id) + (e.key === 'ArrowRight' ? 1 : 2)) % keys.length;
      e.preventDefault();
      const target = $('tab-' + keys[k]);
      target.click();
      target.focus();
    };
    $('sections').append(tab);
  }
  wide.addEventListener(
    'change',
    safely(async () => {
      expanded = false;
      railTrigger = undefined;
      railOpen();
      await refreshRail(true);
    }),
  );
  const more = icon('more', '菜单', showPanel('menu'), 'more');
  const toggle = icon('pane', '打开资料栏', () => showRail());
  toggle.id = 'railButton';
  $('right').append(more, toggle);
  if (!mini) $('profile').onclick = showPanel('activity');
  $('jump').append(svg('jump'));
  $('jump').onclick = safely(async () => {
    if (cursor) {
      cursor = scrollTo = null;
      await refresh();
    }
    end();
  });
  $('plus').append(svg('plus'));
  $('plus').onclick = mini ? safely(() => act('attach', { space: sid() })) : showPanel('add');
  $('permission').append(svg('shield'));
  $('permission').onclick = showPanel('permission');
  $('send').onclick = safely(send);
  $('firstUsage').onclick = showPanel('usage');
  hist.onscroll = () => ($('jump').hidden = nearBottom() && !state?.paging?.newer);
  function draft() {
    if (state && !composing) act('draft', { space: sid(), text: area.value }).catch(() => {});
  }
  if (!mini) {
    const choices = [
      ['查看左侧任务', 'code', '@zcode 列出左侧任务'],
      ['安排跟进', 'time', '请在明天上午 9 点提醒我'],
      ['整理简报', 'file', '把以下内容整理成一页 Word 简报，列出结论、依据和待办。\n'],
    ];
    for (const [label, glyph, prompt] of choices) {
      const fill = btn(label, glyph, () => {
        if (!state?.welcome || area.value || attachment || state.reference || composing) return;
        area.value = prompt;
        area.oninput();
        setFocus();
        area.setSelectionRange(prompt.length, prompt.length);
      });
      fill.title = '填入草稿，编辑后发送';
      $('starters').append(fill);
    }
  }
  area.oninput = () => {
    resize();
    draft();
    if (!mini && area.value === '@' && !composing && !sheet.open) openPanel('skills');
    if (!mini && !composing) slash.show();
  };
  bridge.onDraft(({ space, text }) => {
    if (state && space === sid() && !composing && area.value !== text) {
      area.value = text;
      resize();
    }
  });
  bridge.onTheme?.(() => profile());
  async function addFiles(list) {
    const entries = Array.from(list);
    if (!entries.length) return;
    if (readingFiles) return toast('请等上一组文件读取完成。');
    if (entries.length + (attachment?.files.length || 0) > 6) return toast('一条消息最多添加 6 份附件。');
    for (const f of entries) {
      const binary = /\.(png|jpe?g|pdf|docx|xlsx|pptx)$/i.test(f.name);
      if (f.size > (binary ? 5242880 : 98304))
        return toast('图片、PDF 和 Office 文档每份最多 5 MiB，文本每份最多 96 KiB。');
    }
    const space = sid();
    try {
      readingFiles = true;
      const files = await Promise.all(
        entries.map(async f => ({ name: f.name, bytes: new Uint8Array(await f.arrayBuffer()) })),
      );
      const staged = await bridge.files(space, files);
      if (space === sid()) {
        attachment = staged;
        attach();
        mini?.write();
        setFocus();
      }
    } finally {
      readingFiles = false;
    }
  }
  area.onpaste = safely(e => {
    if (e.clipboardData?.files?.length) {
      e.preventDefault();
      return addFiles(e.clipboardData.files);
    }
  });
  document.ondragover = e => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  };
  document.ondrop = safely(e => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!sheet.open) return addFiles(e.dataTransfer.files);
  });
  area.oncompositionstart = () => (composing = true);
  area.oncompositionend = () => {
    composing = false;
    draft();
    if (!mini) slash.show();
  };
  area.onkeydown = safely(e => {
    if (!e.isComposing && !composing && e.keyCode !== 229 && slash.keyboard(e)) return;
    if (e.key === 'Enter' && !e.isComposing && !composing && !e.shiftKey && e.keyCode !== 229) {
      e.preventDefault();
      if (area.value.trim()) return send();
    }
  });
  sheet.oncancel = e => {
    e.preventDefault();
    closePanel();
  };
  sheet.onpointerdown = e => {
    if (e.target !== sheet) return;
    const r = sheet.getBoundingClientRect();
    if (e.clientX < r.left || e.clientY < r.top || e.clientX > r.right || e.clientY > r.bottom) closePanel();
  };
  document.onkeydown = safely(e => {
    if (e.isComposing || composing || sheet.open || e.defaultPrevented) return;
    if (mini) {
      if (e.key === 'Escape') mini.escape();
      return;
    }
    if (state?.control && e.key === 'Escape') {
      e.preventDefault();
      return live.send({ operation: 'stop' });
    }
    if (e.ctrlKey && ['n', 'k', ',', 'f'].includes(e.key)) {
      e.preventDefault();
      return openPanel({ n: 'conversation', k: 'activity', ',': 'settings', f: 'menu' }[e.key]).then(() => {
        if (e.key === 'f') body.querySelector('input')?.focus();
      });
    }
    if (e.key === 'Escape') {
      if (expanded) return hideRail();
      if (railPanel?.name === 'detail') return showRail('activity');
      if (state.reference) return quote({});
    }
  });
  theme.addEventListener('change', profile);
  window.onresize = () => {
    if (state) resize();
  };
  bridge.onChange(safely(refresh));
  bridge.onPick(ms => {
    const now = Date.now(),
      id = pickCount;
    const tick = () => {
      if (pickCount !== id || !$('pickHint')) return;
      const left = Math.ceil((now + ms - Date.now()) / 1000);
      $('pickHint').textContent =
        left > 0 ? '把鼠标移到目标控件上，保持不动。还剩 ' + left + ' 秒' : '正在读取控件…';
      if (left > 0) setTimeout(tick, 250);
    };
    tick();
  });
  setInterval(() => {
    if (!document.hidden) {
      activePose++;
      profile();
    }
  }, 55000);
  document.addEventListener('visibilitychange', () => {
    if (!document.hidden) profile();
  });
  safely(refresh)();
}
const conversation = createThread();
const { fileCard, jobCard, controls, jobTitle } = createCards({
  openPanel,
  jobAction,
  quote,
  sid,
  nearBottom,
  end,
  refresh,
  closePanel,
});
function profile() {
  updateProfile(state, theme, activePose, poseUntil, myTurns);
}
const ui = {
  useSkill(name) {
    area.value =
      (name.startsWith('/') ? name : '@' + name) + ' ' + area.value.replace(/^(?:@[\w-]*|\/\S*)\s*/, '');
    area.oninput();
    closePanel();
    area.focus();
  },
  get state() {
    return state;
  },
  get panel() {
    return panel;
  },
  seek(space, n, where = 'match') {
    cursor = scrollTo = n ? { space, n, where } : null;
  },
  get pick() {
    return pick;
  },
  set pick(value) {
    pick = value;
  },
  get pickCount() {
    return pickCount;
  },
  set pickCount(n) {
    pickCount = n;
  },
  get showFiles() {
    return showFiles;
  },
  get showPast() {
    return showPast;
  },
  morePast() {
    showPast += 30;
    return refresh();
  },
  moreFiles() {
    showFiles += 24;
    return refresh();
  },
  more(later = false) {
    ui.seek(sid(), state.messages.at(later ? -1 : 0)?.n, later ? 'later' : 'older');
    return refresh();
  },
  celebrate() {
    poseUntil = Date.now() + 12000;
  },
  sid,
  myTurns,
  openPanel,
  showPanel,
  closePanel,
  updateSettings,
  ask,
  refresh,
  back,
  renderPanel,
  showRail,
  hideRail,
  wide,
  quote,
  referenceLink,
  jobAction,
  fileCard,
  jobCard,
  controls,
  jobTitle,
  nearBottom,
  end,
  hist,
};
const reading = mini ? null : trackReading(ui);
const slash = completion(area, ui);
safely(setup)();
