import { loadArt } from './art.js';
import { createMini } from './mini.js';
import { createThread } from './thread.js';
import { updateProfile } from './profile.js';
import { panes } from './panels.js';
import { dialogContents } from './dialogs.js';
import { createCards } from './work.js';
import { act, bridge } from './bridge.js';
import { $, element, svg, span, toast, safely, btn, icon } from './dom.js';
function referenceLink(ref) {
  const b = btn(
    ref.title,
    'reply',
    () => {
      if (ref.file) return openPanel('preview', { id: ref.file });
      if (ref.job) return openPanel('detail', { id: ref.job });
      const target = $('thread').querySelector('[data-n="' + ref.message + '"]');
      if (!target) return toast('请从菜单里搜索这条较早的消息。');
      target.scrollIntoView({ block: 'center' });
      target.animate([{ opacity: 0.4 }, { opacity: 1 }], { duration: 400 });
    },
    'reference',
  );
  b.title = ref.title;
  return b;
}
async function jobAction(j, name) {
  await act(name, { id: j.id, rev: j.rev });
  if (name === 'retry') {
    closePanel();
    toast('已重新安排，请查看对话。');
  }
  if (name === 'snooze') toast('15 分钟后再提醒你。');
  await refresh();
}
const mini = location.hash === '#mini' ? createMini() : null;
const area = $('text'),
  sheet = $('sheet'),
  body = $('panelBody'),
  hist = $('history');
let state,
  attachment,
  panel = null,
  pick = null,
  activePose = 0,
  poseUntil = 0,
  lastSpace = '',
  queued = false,
  fetching = false,
  page = 90;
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
  if (!sheet.open && (!mini || mini.isWriting())) area.focus({ preventScroll: true });
};
function resize() {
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
  if (attachment.thumbnail) {
    const img = element('img', 'thumbnail');
    img.src = attachment.thumbnail;
    img.alt = attachment.name;
    $('selected').append(img);
  }
  const caption = attachment.thumbnail
    ? attachment.width + ' × ' + attachment.height
    : attachment.chars + ' 字';
  const remove = btn(
    attachment.name + ' · ' + caption,
    'x',
    () => {
      act('dropAttachment', { space: sid(), id: attachment.id }).catch(() => {});
      attachment = null;
      attach();
      setFocus();
    },
    'chip',
  );
  remove.title = '移除附件';
  $('selected').append(remove);
}
function nearBottom() {
  return hist.scrollHeight - hist.clientHeight - hist.scrollTop < 58;
}
function end() {
  hist.scrollTop = hist.scrollHeight;
  $('jump').hidden = true;
}
const railTabs = { activity: '活动', files: '文件', settings: '自定义' };
function railOpen() {
  if (mini) return false;
  const full = wide.matches && (docked ?? state?.panelVisible ?? true);
  const shown = full || (!wide.matches && expanded);
  document.body.classList.toggle('docked', full);
  document.body.classList.toggle('overlay', shown && !full);
  rail.hidden = !shown;
  $('veil').hidden = !shown || full;
  $('chat').inert = shown && !full;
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
  if (!wide.matches) $('railDismiss').focus({ preventScroll: true });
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
  setFocus();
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
    state.memories.length,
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
  const { space, settings: s } = state;
  const items = [];
  if (space.title !== '小狐娘') items.push(btn(space.title, 'chat', () => openPanel('menu'), 'chip'));
  if (space.root) items.push(btn(space.root, 'folder', () => openPanel('project'), 'chip'));
  if (s.pause) items.push(btn('恢复后台', 'play', () => updateSettings({ pause: false }), 'chip'));
  if (!s.proactive && !s.pause)
    items.push(btn('开启跟进', 'bell', () => updateSettings({ proactive: true }), 'chip'));
  $('context').replaceChildren(...items);
  const ref = state.reference;
  $('replying').hidden = !ref;
  $('replying').replaceChildren(...(ref ? [referenceLink(ref), icon('x', '取消引用', () => quote({}))] : []));
  const a = $('alert');
  a.hidden = !state.warning && state.modelReady;
  if (!a.hidden)
    a.replaceChildren(
      state.warning || '未找到模型密钥。',
      btn('查看设置', null, () => openPanel('settings'), 'linkButton'),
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
      const data = await act('snapshot', { count: page });
      const changed = data.space.id !== lastSpace;
      if (changed) {
        lastSpace = data.space.id;
        area.value = data.draft ?? '';
        page = 90;
      }
      if (changed || data.attachment?.id !== attachment?.id) {
        attachment = data.attachment;
        attach();
      }
      state = data;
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
      railOpen();
      context();
      conversation(ui, changed);
      profile();
      resize();
      if (data.openDetail)
        await showRail('activity', data.openDetail === 'activity' ? undefined : data.openDetail);
      await refreshRail();
      if (changed && !sheet.open) setFocus();
      if (panel && sheet.open) {
        if (['detail', 'memory'].includes(panel.name)) await renderPanel(panel, true);
      }
    } while (queued);
  } finally {
    fetching = false;
  }
}
async function send() {
  if (!state || sending || composing) return;
  const goal = area.value.trim(),
    space = sid(),
    message = area.value;
  if (!goal) {
    if (myTurns().length) await jobAction(myTurns()[0], 'stop');
    return;
  }
  sending = true;
  resize();
  try {
    const a = attachment;
    await act('send', { goal, space, attachment: a?.id, reference: state.reference });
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
  editMem: '记忆',
  settings: '设置',
  preferences: '我的偏好',
  quiet: '免打扰',
  add: '添加',
  project: '关联项目',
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
  const closeRail = icon('pane', '收起资料栏', hideRail);
  closeRail.id = 'railDismiss';
  $('railCorner').append(closeRail);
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
  $('jump').onclick = end;
  $('plus').append(svg('plus'));
  $('plus').onclick = mini ? safely(() => act('attach', { space: sid() })) : showPanel('add');
  $('send').onclick = safely(send);
  hist.onscroll = () => ($('jump').hidden = nearBottom());
  function draft() {
    if (state && !composing) act('draft', { space: sid(), text: area.value }).catch(() => {});
  }
  area.oninput = () => {
    resize();
    draft();
  };
  bridge.onDraft(({ space, text }) => {
    if (state && space === sid() && !composing && area.value !== text) {
      area.value = text;
      resize();
    }
  });
  bridge.onTheme?.(() => profile());
  async function addImage(file) {
    if (!file || !['image/jpeg', 'image/png'].includes(file.type) || file.size > 5242880)
      return toast('请添加不超过 5 MiB 的 PNG 或 JPEG 图片。');
    const space = sid();
    const f = await bridge.image(space, new Uint8Array(await file.arrayBuffer()), file.name);
    if (space === sid()) {
      attachment = f;
      attach();
      mini?.write();
      setFocus();
    }
  }
  area.onpaste = safely(e => {
    const file = e.clipboardData?.files?.[0];
    if (file) {
      e.preventDefault();
      return addImage(file);
    }
  });
  document.ondragover = e => {
    if (e.dataTransfer.types.includes('Files')) e.preventDefault();
  };
  document.ondrop = safely(e => {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    if (!sheet.open) return addImage(e.dataTransfer.files[0]);
  });
  area.oncompositionstart = () => (composing = true);
  area.oncompositionend = () => {
    composing = false;
    draft();
  };
  area.onkeydown = safely(e => {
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
    if (e.isComposing || sheet.open) return;
    if (mini) {
      if (e.key === 'Escape') mini.escape();
      return;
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
const { fileCard, jobCard, controls, jobTitle } = createCards({ openPanel, jobAction });
function profile() {
  updateProfile(state, theme, activePose, poseUntil, myTurns);
}
const ui = {
  get state() {
    return state;
  },
  get panel() {
    return panel;
  },
  get page() {
    return page;
  },
  set page(n) {
    page = n;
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
    return refreshRail();
  },
  moreFiles() {
    showFiles += 24;
    return refreshRail();
  },
  more() {
    page = Math.min(400, page + 80);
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
safely(async () => {
  await loadArt();
  setup();
})();
