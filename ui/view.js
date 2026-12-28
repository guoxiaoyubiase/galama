// galama view. The ZCode bridge initialization follows the Jarvis host fixture.
// All model text is inserted as text nodes. No model output becomes markup or a tool call.
(() => {
  'use strict';
  const host = window.zcode;
  const $ = id => document.getElementById(id);
  const main = $('main'), modal = $('modal'), goal = $('goal');
  const statuses = {
    draft: '草稿', queued: '排队中', sending: '派发中', running: '进行中', attention: '待处理',
    unknown: '待核对', stopping: '停止中', stopped: '已停止', failed: '失败',
    review: '待验收', passed: '检查通过', changes: '需修改', accepted: '已验收', idle: '就绪',
  };
  const rules = { file_exists: '文件存在', contains: '包含文字', not_contains: '不含文字', heading: '标题包含' };
  const active = job => ['sending', 'running', 'attention', 'unknown', 'stopping'].includes(job.status);
  const needsReview = job => ['review', 'passed', 'changes'].includes(job.status);
  const symbols = {
    refresh: 'M3 12a9 9 0 0 1 15-6l2 2M20 3v5h-5M21 12a9 9 0 0 1-15 6l-2-2M4 21v-5h5',
    settings: 'M4 7h7M17 7h3M4 17h3M13 17h7M11 7a3 3 0 1 0 6 0 3 3 0 1 0-6 0M7 17a3 3 0 1 0 6 0 3 3 0 1 0-6 0',
    chat: 'M20.5 11.4a8.5 8.5 0 0 1-8.6 8.3 9.8 9.8 0 0 1-4.2-.9l-4.4 1.4L4.6 16a8.1 8.1 0 0 1-1.4-4.6 8.7 8.7 0 0 1 17.3 0ZM8 10h8M8 14h5',
    list: 'M3 6l1.8 1.8L8 4M11 6h10M3 13l1.8 1.8L8 11M11 13h10M4 20h2M11 20h10',
    box: 'M3 7l9-5 9 5v10l-9 5-9-5ZM3 7l9 5 9-5M12 12v10M7.5 4.5l9 5',
    add: 'M5 12h14M12 5v14',
    close: 'M6 6l12 12M18 6L6 18',
    send: 'M12 20V4m-7 7 7-7 7 7',
    open: 'M8 4H5q-2 0-2 2v13q0 2 2 2h13q2 0 2-2v-4M13 3h8v8M21 3 10 14',
    pause: 'M8 5v14M16 5v14',
    play: 'M6 4l14 8-14 8Z',
    arrow: 'M4 12h16M14 6l6 6-6 6',
    edit: 'M3 21l4.5-1 13-13-3.5-3.5-13 13ZM14 6.5l3.5 3.5',
    note: 'M5 3h14v14l-4 4H5ZM8 7h8M8 11h8M8 15h4M15 21v-5h4',
    branch: 'M5 3v12M5 21a3 3 0 1 0 0-6 3 3 0 1 0 0 6M18 9a3 3 0 1 0 0-6 3 3 0 1 0 0 6M18 9q0 9-10 9',
    folder: 'M3 6q0-2 2-2h5l3 3h6q2 0 2 2v9q0 2-2 2H5q-2 0-2-2Z',
    check: 'M4 12l5 5L20 6',
    stop: 'M5 5h14v14H5Z',
    alert: 'M12 8v5M12 17h.01M12 3 2 21h20Z',
    filter: 'M4 5h16l-6 8v6l-4 2v-8Z',
    bell: 'M18 9a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9ZM10 21a3 3 0 0 0 4 0',
    clock: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM12 7v5l3 2',
    pc: 'M5 4h14a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2ZM12 17v4M8 21h8',
    table: 'M4 4h16v16H4ZM4 9h16M4 14h16M10 9v11',
    globe: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0ZM3 12h18M12 3c5 5 5 13 0 18-5-5-5-13 0-18Z',
    pointer: 'M4 4l15 6-6 2 5 6-2 2-6-6-2 6Z',
  };
  function icon(id) {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg'), path = document.createElementNS(ns, 'path');
    const attrs = { viewBox: '0 0 24 24', stroke: 'currentColor', 'stroke-width': 1.8,
      'stroke-linecap': 'round', 'stroke-linejoin': 'round', fill: 'none', 'aria-hidden': true };
    for (const [k, v] of Object.entries(attrs)) svg.setAttribute(k, v);
    path.setAttribute('d', symbols[id]);
    svg.append(path);
    return svg;
  }
  function el(tag, cls, ...children) {
    const node = document.createElement(tag);
    if (cls) node.className = cls;
    for (const child of children.flat()) {
      if (child !== null && child !== undefined && child !== false) node.append(child);
    }
    return node;
  }
  const div = (cls, ...kids) => el('div', cls, ...kids);
  const sub = s => el('span', 'sub', s);
  const label = (title, input, note) => el('label', 'field', el('b', '', title), input, note && sub(note));
  const gap = () => el('span', 'grow');
  const title = s => el('h3', '', s);
  const tag = job => el('span', 'tag ' + job.status, statuses[job.status] || '待核对');
  function btn(s, fn, cls = 'line', symbol, tooltip) {
    const b = el('button', cls, symbol && icon(symbol), s);
    b.type = 'button';
    if (tooltip) {
      b.title = tooltip;
      b.setAttribute('aria-label', tooltip);
    }
    b.addEventListener('click', () => {
      if (changing) return;
      Promise.resolve().then(fn).catch(showError);
    });
    return b;
  }
  const mini = (id, hint, fn) => btn('', fn, 'icon', id, hint);
  function field(value, limit = 80, rows = 0, placeholder = '') {
    const input = el(rows ? 'textarea' : 'input');
    input.value = value || '';
    input.maxLength = limit;
    input.placeholder = placeholder;
    if (rows) input.rows = rows;
    return input;
  }
  function select(items, current, name) {
    const box = el('select');
    box.setAttribute('aria-label', name);
    for (const [id, caption] of items) box.append(new Option(caption, id));
    if (items.some(([id]) => String(id) === String(current))) box.value = current;
    return box;
  }
  function check(description, checked) {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = !!checked;
    return { input, view: el('label', 'check', input, description) };
  }
  function date(ms) {
    return new Date(ms).toLocaleString('zh-CN', { month: 'numeric', day: 'numeric', hour: '2-digit', minute: '2-digit' });
  }

  let data, topic = '', tab = 'chat', filter = 'all', changing = false, initialized = false;
  let toastTimer, readId = 0;
  const drafts = new Map();
  const artwork = { glm: '迎接', study: '读书', focus: '专注', success: '点赞' };
  const loaded = new Map();
  let resources;
  function listResources() {
    if (!resources) resources = host.listResources().then(r => r.resources).catch(e => {
      resources = null;
      throw e;
    });
    return resources;
  }
  async function loadPortrait(name) {
    const uri = (await listResources()).find(r => r.uri.endsWith('/home#art-' + name))?.uri;
    if (!uri) throw new Error('未找到小狐娘插画');
    const result = await host.readResource(uri);
    const png = result.contents?.[0]?.text;
    if (typeof png !== 'string' || png.length > 4 * 1024 * 1024 || !png.startsWith('iVBORw0KGgo') ||
        /[^a-zA-Z0-9+/=]/.test(png)) throw new Error('无法加载小狐娘插画');
    const image = new Image();
    image.src = 'data:image/png;base64,' + png;
    await image.decode();
    const sheet = document.createElement('style');
    document.head.append(sheet);
    sheet.sheet.insertRule(':root[data-portrait="' + name + '"] :is(.illustration,.portrait),.sample-' + name +
      '{background-image:url("' + image.src + '")}');
  }
  function cachePortrait(name) {
    if (!loaded.has(name)) loaded.set(name, loadPortrait(name).catch(e => { loaded.delete(name); throw e; }));
    return loaded.get(name);
  }
  async function showPortrait(name) {
    if (!Object.hasOwn(artwork, name)) return;
    await cachePortrait(name);
    if (name !== data?.portrait) return; // A slower read must not undo a newer change.
    document.documentElement.dataset.portrait = name;
    $('next-art').title = '当前形象「' + artwork[name] + '」 · 点击切换';
  }
  function nextPortrait() {
    if (!data || changing || modal.open) return;
    return change('nextPortrait', {}, result => {
      const caption = artwork[result.portrait];
      toast(data.settings.portrait === 'auto' ? caption + ' · 设置中可固定形象' : '已固定为「' + caption + '」');
    });
  }
  $('next-art').addEventListener('click', () => Promise.resolve(nextPortrait()).catch(showError));
  function toast(message) {
    clearTimeout(toastTimer);
    const target = $('toast');
    target.textContent = message;
    target.hidden = false;
    toastTimer = setTimeout(() => { target.hidden = true; }, 3900);
  }
  function showError(error) {
    const message = error?.message || '加载失败，请重试';
    if (!data) {
      main.replaceChildren(div('empty', icon('alert'), message, div('row', btn('重试', init, 'line'))));
    } else if (modal.open) {
      $('dialog-error').textContent = message;
      $('dialog-error').hidden = false;
    } else toast(message);
  }
  async function call(name, args = {}) {
    if (!host) throw new Error('请从 ZCode 的「小狐娘」入口打开此面板。');
    const response = await host.callTool(name, args);
    const result = response?.structuredContent;
    if (response?.isError || !result) throw new Error('面板连接已中断，请刷新。');
    if (result.error) throw new Error(result.error);
    return result;
  }
  async function update(force = false) {
    const seq = ++readId;
    const result = await call('snapshot', { topic, stamp: force ? '' : data?.stamp || '' });
    if (seq !== readId || result.same) return;
    const old = data;
    data = result;
    topic = data.topic.id;
    if (old?.topic.id !== topic) goal.value = drafts.get(topic) || '';
    const focus = data.focus && data.focus.token !== old?.focus?.token && data.focus.until > Date.now();
    if (focus && !modal.open) tab = data.focus.tab === 'desk' ? 'desk' : 'chat';
    render(focus || old?.topic.id !== topic || old?.topic.messages.length !== data.topic.messages.length ||
      tab === 'desk' && old?.computer.version !== data.computer.version);
    if (focus && data.focus.tab === 'activity' && !modal.open) activityDialog();
    else if (activityOpen()) refreshActivity();
    document.body.dataset.ready = 'true';
  }
  async function change(action, args = {}, after) {
    if (changing) return;
    changing = true;
    document.body.setAttribute('aria-busy', 'true');
    try {
      const result = await call('change', { action, ...args });
      if (modal.open) modal.close();
      after?.(result);
      await update(true);
    } finally {
      changing = false;
      document.body.removeAttribute('aria-busy');
    }
  }
  function showDialog(heading, content, actions) {
    delete modal.dataset.activity;
    const headingEl = el('h2', 'grow', heading);
    headingEl.id = 'dialog-title';
    const warning = div('alert');
    warning.id = 'dialog-error';
    warning.hidden = true;
    modal.replaceChildren(div('panel-title', headingEl, mini('close', '关闭', () => modal.close())),
      div('panel-body', ...content), div('panel-actions column', warning, div('row wrap right', ...actions)));
    if (!modal.open) modal.showModal();
    modal.scrollTop = 0;
  }
  const cancel = () => btn('取消', () => modal.close(), '');
  function confirm(heading, copy, action, callback, danger = false) {
    showDialog(heading, [el('p', 'small pre', copy)], [cancel(), btn(action, callback, danger ? 'line danger' : 'solid')]);
  }

  function switchTab(next, choice = 'all') {
    tab = next; filter = choice;
    render(true);
  }
  function jump(id, next) {
    drafts.set(topic, goal.value);
    topic = id;
    if (next) tab = next;
    filter = 'all';
    return update(true);
  }
  const jobs = () => data.tasks.filter(t => t.topic === topic).sort((a, b) => b.updated - a.updated);
  const fileJobs = () => jobs().filter(t => needsReview(t) || t.status === 'accepted');
  const projectName = p => data.projects.filter(r => r.title === p.title).length > 1 ?
    p.title + ' · ' + p.id : p.title;
  const projectBox = key => select([['', '请选择 ZCode 项目'], ...data.projects.map(p => [p.key, projectName(p)])],
    key || '', '选择 ZCode 项目');
  const ref = job => ({ id: job.id, version: job.version });

  /* PANEL_FEATURES */

  function render(scroll) {
    const current = jobs(), lastY = main.scrollTop;
    const { counts, settings, brain } = data;
    showPortrait(data.portrait).catch(() => toast('插画加载失败，请刷新或重新安装插件。'));
    $('quick').replaceChildren(
      bellButton(),
      mini(settings.paused ? 'play' : 'pause', settings.paused ? '恢复派发' : '暂停新派发',
        () => change('pause', { paused: !settings.paused })),
      mini('refresh', '刷新项目与会话', () => change('refresh')),
      mini('settings', '设置', settingsDialog));
    $('tabs').replaceChildren(...[
      ['chat', '管家', 'chat', 0], ['tasks', '任务', 'list', current.length],
      ['delivery', '交付', 'box', current.filter(needsReview).length],
      ['desk', '电脑', 'pc', data.computer.proposal ? 1 : 0],
    ].map(([id, caption, sym, count]) => {
      const b = btn(caption, () => switchTab(id), tab === id ? 'current' : '', sym);
      if (count) b.append(el('span', 'counter', String(count)));
      if (tab === id) b.setAttribute('aria-current', 'page');
      return b;
    }));
    const topics = select(data.topics.map(t => [t.id, t.title]), topic, '当前话题');
    topics.onchange = () => jump(topics.value).catch(showError);
    $('context').replaceChildren(icon('folder'), topics, mini('edit', '编辑话题与备忘', () => topicDialog(data.topic)),
      gap(), mini('add', '新建话题', () => topicDialog()));
    const banner = $('banner');
    banner.replaceChildren();
    function alert(copy, button) {
      banner.append(div('alert', el('span', 'grow', copy), button));
    }
    if (tab === 'desk') { /* The local tools also work without a project. */ }
    else if (data.access === 'checking') alert('正在连接 ZCode…');
    else if (data.access === 'denied') alert('授权后才能规划、派发和跟进任务。', btn('授权', () => change('grant'), 'compact line'));
    else if (data.warning) alert(data.warning, btn('刷新', () => change('refresh'), 'compact'));
    else if (!data.projects.length) alert('请在 ZCode 打开本地项目后刷新，即可派发。', btn('刷新', () => change('refresh'), 'compact'));
    if (settings.paused && tab !== 'desk' && (!counts.waiting || tab !== 'chat'))
      alert('队列已暂停，已发出的会话继续运行。', btn('恢复', () => change('pause', { paused: false }), 'compact'));
    $('desktop-input').hidden = true;
    if (tab === 'chat') drawChat(current);
    else if (tab === 'tasks') drawTasks(current);
    else if (tab === 'desk') drawComputer();
    else drawDelivery();
    $('composer').hidden = tab !== 'chat';
    drawActivity();
    $('shortcuts').replaceChildren(
      btn('新建任务', () => editDraft(), 'compact', 'add'),
      btn('进度小结', () => confirm('汇总当前话题', '将最近 24 项任务的状态、摘要和项目名称交给管家会话总结，使用一次模型调用。',
        '生成小结', () => change('digest', { topic })), 'compact', 'note'),
      brain.canOpen && btn('主会话', () => openJob(brain), 'compact', 'open') || gap());
    sendBar();
    main.scrollTop = scroll ? (tab === 'chat' && data.topic.messages.length ? main.scrollHeight : 0) : lastY;
  }
  function sendGoal() {
    if (!goal.value.trim()) { goal.focus(); return; }
    const local = localGoal();
    if (local) return local.run();
    if (active(data.brain) || data.access !== 'ready') return;
    const original = goal.value;
    return change('plan', { topic, goal: original }, () => {
      if (goal.value === original) {
        goal.value = ''; goal.style.height = ''; drafts.delete(topic);
      }
    });
  }
  function drawChat(current) {
    const messages = data.topic.messages;
    const brain = data.brain;
    main.replaceChildren();
    if (!messages.length) {
      const suggest = (name, symbol, request) => {
        const b = btn('', () => { goal.value = request; goal.dispatchEvent(new Event('input')); goal.focus(); },
          'suggest line', symbol);
        b.append(el('span', 'grow', name), icon('arrow'));
        return b;
      };
      const art = btn('', nextPortrait, 'illustration art-switch', null, '换一张小狐娘插画');
      main.append(div('intro', art, el('h1', '', '今天想完成什么？'),
        el('p', '', '我会跟进任务，遇到需要你决定的事就提醒你。也可以让我做表格、写文档。'),
        div('suggestions', suggest('设个提醒', 'clock', '15分钟后提醒我核对安装包签名'),
          suggest('做张表格', 'table', 'Excel：项目|状态\n安装测试|已完成\n签名复核|待确认'),
          suggest('审查最近的改动', 'branch', '请规划一次代码审查，检查最近的改动和潜在回归。只做分析，不修改文件。'),
          suggest('补齐安装文档', 'note', '请梳理项目的安装和运行步骤，补齐 README.md 中的安装与验证说明。'))));
    }
    for (const item of messages) {
      const node = div('msg' + (item.role === 'user' ? ' me' : ''));
      if (item.role !== 'user') node.append(div('byline', div('portrait'), el('strong', '', '小狐娘'), date(item.at)));
      if (item.role === 'document') {
        const file = data.computer.files.find(f => f.name === item.body);
        node.append(file ? fileCard(file) : div('small', '已创建本地文档 · ' + item.body));
      } else if (item.role === 'report') {
        const job = current.find(t => t.id === item.task);
        node.append(div('card column', div('pre small', item.body), job && div('row', tag(job), gap(),
          btn('查看任务', () => detail(job), 'soft compact', 'arrow'))));
      } else node.append(div('pre', item.body));
      main.append(node);
    }
    if (brain.topic === topic && (active(brain) || brain.note)) {
      main.append(div('card column', div('row', tag(brain), sub(brain.note || '正在处理你的消息…')),
        div('row wrap', jobActions(brain))));
    } else if (active(brain)) {
      main.append(div('note', '管家正在处理另一个话题，完成后可继续发送。'));
    }
    const pending = current.filter(j => j.status === 'draft');
    if (pending.length) main.append(div('card column', div('row', title('待确认的任务'), gap(), sub(pending.length + ' 项')),
      ...pending.slice(0, 6).map(j => btn(j.title, () => detail(j), 'line', 'edit')),
      div('row wrap', btn('查看全部', () => switchTab('tasks'), 'compact'),
        gap(), btn('选择项目并派发', () => dispatchDialog(pending), 'solid', 'play'))));
  }

  function openJob(job) { return change('open', { id: job.id }); }
  function jobActions(job) {
    const actions = [];
    if (job.canOpen) actions.push(btn(job.status === 'attention' ? '去 ZCode 处理' : '打开会话',
      () => openJob(job), job.status === 'attention' ? 'solid compact' : 'line compact', 'open'));
    if (job.canStop || job.status === 'queued') {
      const queued = job.status === 'queued';
      actions.push(btn(queued ? '取消排队' : '停止', () =>
        confirm(queued ? '取消排队' : '停止这一轮', queued ? '任务将从待派发队列中移除。' :
          '向原会话请求中断本轮执行，已发生的文件改动会保留。',
        queued ? '取消排队' : '请求停止', () => change('stop', ref(job)), true), 'danger compact', 'stop'));
    }
    if (job.status === 'unknown') actions.push(btn('解除跟踪', () =>
      confirm('确认已在 ZCode 中核对', '只在确认原会话已经结束后解除跟踪。这会释放并发名额，无法替你中断原会话。',
        '已核对，解除跟踪', () => change('release', { ...ref(job), confirm: true }), true), 'danger compact'));
    return actions;
  }
  function drawTasks(list) {
    const drafts = list.filter(j => j.status === 'draft');
    const categories = [
      ['all', '全部任务', () => true], ['draft', '草稿', j => j.status === 'draft'],
      ['working', '排队与执行', j => active(j) || j.status === 'queued'],
      ['attention', '需处理', j => ['attention', 'unknown', 'failed'].includes(j.status)],
      ['review', '待验收', needsReview], ['done', '已验收', j => j.status === 'accepted'],
    ];
    const selectFilter = select(categories.map(([id, name, fn]) => [id, name + ' · ' + list.filter(fn).length]),
      filter, '筛选任务');
    selectFilter.onchange = () => switchTab('tasks', selectFilter.value);
    const selected = list.filter(categories.find(c => c[0] === filter)?.[2] || categories[0][2]);
    main.replaceChildren(div('row toolbar', selectFilter, btn('新建任务', () => editDraft(), 'solid', 'add')));
    if (drafts.length > 1 && ['draft', 'all'].includes(filter)) {
      main.append(div('row toolbar', sub('草稿需确认后才会执行'), btn('批量派发', () => dispatchDialog(drafts), 'compact soft', 'play')));
    }
    const grid = div('grid');
    for (const job of selected) {
      const isDraft = job.status === 'draft';
      const actions = [btn(isDraft ? '编辑' : needsReview(job) ? '查看验收' : '详情', () => detail(job), 'line compact')];
      if (isDraft) actions.push(btn('派发', () => dispatchDialog([job]), 'solid compact', 'play'));
      else actions.push(...jobActions(job));
      const detailLine = [job.projectTitle || '未指定项目', job.round ? '第 ' + job.round + ' 轮' : '',
        job.total ? job.passed + '/' + job.total + ' 项通过' : ''].filter(Boolean).join(' · ');
      grid.append(div('card task', div('row card-title', title(job.title), tag(job)),
        div('row wrap meta', sub(detailLine), el('time', 'sub', date(job.updated))),
        job.note && el('p', 'small muted', job.note),
        gap(), div('row wrap actions', ...actions)));
    }
    if (!selected.length) grid.append(div('empty', icon('list'), el('h2', '', list.length ? '暂无匹配任务' : '还没有任务'),
      list.length ? '切换筛选条件查看其他状态。' : '可直接新建任务，也可以先让管家拆分目标。'));
    main.append(grid);
  }
  function fileRows(job) {
    const list = div('');
    for (const item of job.files || []) {
      const path = el('span', 'file-name', item.file);
      path.title = joinPath(job.workspace, item.file);
      list.append(div('file', div('row', icon('note'), path),
        sub(item.verified ? '已核对存在 · ' + item.size.toLocaleString('zh-CN') + ' 字节' : '仅会话报告，尚未核实')));
    }
    return list;
  }
  function joinPath(root, name) {
    if (!root) return name;
    const sep = root.includes('\\') ? '\\' : '/';
    return root.replace(/[\\/]$/, '') + sep + name.replaceAll('/', sep);
  }
  function drawDelivery() {
    const list = fileJobs();
    main.replaceChildren(div('row toolbar', title('交付记录'), sub(list.length + ' 项任务')));
    if (!list.length) {
      main.append(div('empty', icon('box'), el('h2', '', '还没有交付'),
        '会话完成后，结果摘要、文件路径和检查记录会出现在这里。'));
      return;
    }
    const area = div('grid');
    for (const job of list) {
      area.append(div('card task', div('row card-title', title(job.title), tag(job)), el('p', 'sub', job.projectTitle),
        job.files?.length ? fileRows(job) : el('p', 'muted', '本轮未报告文件，请查看会话摘要。'),
        gap(),
        div('row wrap actions', sub(job.total ? job.passed + ' / ' + job.total + ' 项检查通过' : '人工验收'),
          gap(), btn(job.status === 'accepted' ? '查看记录' : '查看验收', () => detail(job), 'soft compact', 'arrow'))));
    }
    main.append(area);
  }
  function topicDialog(t) {
    const name = field(t?.title, 48), memory = field(t?.memory, 2400, 5, '例如，文档用简体中文，代码示例兼容 Windows 7。');
    showDialog(t ? '话题与备忘' : '新建话题', [
      label('话题名称', name), label('话题备忘', memory, '规划和小结时会发给主会话，不会自动写到任务提示词里。'),
      div('note', '话题用于整理任务，共用同一管家主会话。需要独立上下文时，可在设置中更换主会话。'),
    ], [
      t && data.topics.length > 1 && !jobs().length && btn('移除话题', () =>
        confirm('移除话题', '将移除此话题的本地备忘和消息，ZCode 原会话保留。', '移除',
          () => change('deleteTopic', { id: t.id }), true), 'danger'),
      gap(), cancel(), btn('保存', () => change('topic', { id: t?.id, title: name.value, memory: memory.value },
        res => { if (res.topic) { drafts.set(topic, goal.value); topic = res.topic; tab = 'chat'; } }), 'solid'),
    ]);
    name.focus();
  }
  function portraitPicker(current) {
    const field = el('fieldset', 'field appearance');
    const options = div('samples');
    function radio(name, caption) {
      const input = el('input');
      input.type = 'radio'; input.name = 'portrait'; input.value = name; input.checked = current === name;
      return el('label', name === 'auto' ? 'auto' : 'choice',
        name !== 'auto' && el('span', 'sample sample-' + name), el('span', 'row', input, caption));
    }
    field.append(el('legend', '', '小狐娘形象'), radio('auto', '自动轮换'), options,
      sub('自动跟随任务状态，空闲时每分钟换一张。选中插画即可固定。'));
    for (const [name, caption] of Object.entries(artwork)) {
      options.append(radio(name, caption));
      cachePortrait(name).catch(() => { options.querySelector('.sample-' + name).textContent = '未加载'; });
    }
    return field;
  }
  function settingsDialog() {
    const s = data.settings;
    const parallel = select([1, 2, 3].map(n => [n, n + ' 个项目']), s.parallel, '项目并发数');
    const models = [['', '跟随 ZCode 当前模型'], ...data.models.map(m => [m.id, m.label])];
    if (s.model && !models.find(m => m[0] === s.model)) models.push([s.model, s.model + '（需刷新）']);
    const model = select(models, s.model, '选择模型');
    const portrait = portraitPicker(s.portrait);
    const paused = check('暂停新的派发，继续跟踪已发出的会话', s.paused);
    const notify = check('用系统通知提醒我，仅显示汇总数量', s.notify);
    const cadence = select([0, 5, 15, 30, 60, 120].map(n => [n, n ? n + ' 分钟' : '关闭追加跟进']),
      s.cadence, '主动跟进间隔');
    const start = field(s.quietStart, 5), end = field(s.quietEnd, 5);
    start.type = end.type = 'time';
    const follow = el('details', 'follow-settings', el('summary', '', '主动跟进与免打扰'),
      label('主动跟进间隔', cadence, '长时间执行或排队时提示一次。审批和验收仍未处理时再提醒一次。'),
      div('row', label('免打扰开始', start), label('免打扰结束', end)),
      sub('按本机时间暂停系统通知，动态仍会更新。同时留空可取消。'));
    const monitor = check('生成桌面悬浮窗状态文件', s.monitor);
    const info = div('column monitor-info',
      div('note', '悬浮窗显示汇总状态。可请求打开动态或电脑面板，不会批准操作。保存后手动运行启动文件，关闭小窗即可退出。'),
      data.monitorPath && label('状态文件', copyPath(data.monitorPath)),
      data.launcherPath && label('悬浮窗启动文件', copyPath(data.launcherPath)));
    info.hidden = !monitor.input.checked;
    monitor.input.addEventListener('change', () => { info.hidden = !monitor.input.checked; });
    const content = [
      portrait,
      label('模型', model, '应用于下一轮规划及新派发的任务。返工沿用原模型。'),
      label('项目并发数', parallel, '同一项目按顺序执行。管家主会话独立运行。'),
      paused.view, notify.view, follow, monitor.view, info,
    ];
    content.push(div('row wrap', btn('请求权限', () => change('grant'), 'compact line'),
      data.brain.canOpen && btn('打开主会话', () => openJob(data.brain), 'compact line'),
      !active(data.brain) && data.brain.canOpen && btn('更换主会话', () => confirm('更换管家主会话',
        '下次发送时新建管家会话。原会话、备忘和任务记录保留。', '更换', () => change('reset')), 'compact line')),
      div('sub', '小狐娘 {{VERSION}} · 社区插件。GLM 娘角色原案来自 B 站 ZipZipPipe，插画由 GPT Image 生成。'));
    showDialog('设置', content, [cancel(), btn('保存', () => change('settings', {
      parallel: Number(parallel.value), model: model.value, paused: paused.input.checked,
      cadence: Number(cadence.value), quietStart: start.value, quietEnd: end.value,
      notify: notify.input.checked, monitor: monitor.input.checked, portrait: portrait.querySelector(':checked').value,
    }, () => toast('设置已保存')), 'solid')]);
  }
  function copyPath(s) {
    const input = field(s, 4096);
    input.readOnly = true;
    input.onfocus = () => input.select();
    return input;
  }
  function editDraft(job) {
    const existing = job?.status === 'draft';
    const name = field(job?.title), prompt = field(job?.prompt, 6000, 5, '描述要完成的工作、约束及交付要求。');
    const project = projectBox(job?.projectKey);
    const items = [];
    const container = div('');
    const repair = check('文字或标题检查未通过时，自动返工一次', existing && job.autoRepair);
    const visibility = () => {
      const enabled = items.some(r => r.kind.value !== 'file_exists');
      repair.view.hidden = !enabled;
      if (!enabled) repair.input.checked = false;
    };
    function addRule(value = {}) {
      if (items.length >= 8) throw new Error('最多添加 8 条规则');
      const kind = select(Object.entries(rules), value.kind || 'file_exists', '规则类型');
      const path = field(value.file, 240, 0, '例如 docs/guide.md');
      path.setAttribute('aria-label', '相对文件路径');
      const words = field((value.all || value.any || []).join('\n'), 1031, 2, '每行一个关键词，最多 8 个');
      words.setAttribute('aria-label', '检查关键词');
      const item = { kind, path, words };
      const node = div('rule column',
        div('row', kind, gap(), mini('close', '移除此规则', () => {
          items.splice(items.indexOf(item), 1); node.remove(); visibility();
        })), path, words);
      items.push(item);
      kind.onchange = () => { words.hidden = kind.value === 'file_exists'; visibility(); };
      kind.onchange();
      container.append(node);
    }
    for (const rule of job?.checks || []) addRule(rule);
    visibility();
    if (existing) repair.input.checked = !!job.autoRepair;
    function save() {
      const checks = items.map(({ kind, path, words }) => {
        const rule = { kind: kind.value, file: path.value };
        if (kind.value !== 'file_exists') {
          rule[kind.value === 'not_contains' ? 'any' : 'all'] = words.value.split(/\r?\n/).map(s => s.trim()).filter(Boolean);
        }
        return rule;
      });
      return change('draft', {
        topic, ...(existing ? ref(job) : {}), title: name.value, prompt: prompt.value,
        projectKey: project.value, checks, autoRepair: repair.input.checked,
      }, () => { tab = 'tasks'; filter = 'all'; main.scrollTop = 0; toast('草稿已保存，尚未派发'); });
    }
    showDialog(existing ? '编辑任务草稿' : '新建任务', [
      label('任务标题', name), label('工作项目', project, '可稍后选择。仅列出 ZCode 本地项目。'),
      label('任务说明', prompt), div('row', title('文件检查'), gap(), btn('添加规则', () => addRule(), 'compact soft', 'add')),
      container, sub('仅检查任务回报中同名的项目内文件。不加规则时由你手工验收。'), repair.view,
    ], [existing && removeBtn(job), gap(), cancel(), btn('保存草稿', save, 'solid')]);
    if (!existing) name.focus();
  }
  function ruleText(rule) {
    const terms = rule.all || rule.any || [];
    return rule.file + ' · ' + rules[rule.kind] + (terms.length ? '「' + terms.join('」「') + '」' : '');
  }
  async function dispatchDialog(list) {
    const subset = list.slice(0, 12);
    if (data.access !== 'ready' || !data.projects.length) {
      showDialog('选择本地项目', [el('p', '', '请授权小狐娘，并在 ZCode 中打开要工作的项目后刷新。')],
        [cancel(), btn('刷新', () => change('refresh')), btn('请求权限', () => change('grant'), 'solid')]);
      return;
    }
    const specs = await Promise.all(subset.map(j => call('detail', { id: j.id })));
    const fields = [];
    const model = data.settings.model;
    const content = [div('note', '请核对每项任务及目标项目。确认后会调用 ZCode 模型，可能修改文件并消耗额度。'
      + '新会话使用变更前确认。'
      + (data.settings.paused ? '当前已暂停，任务会先排队。' : '')
      + (list.length > 12 ? '本次最多派发 12 项。' : ''))];
    for (const job of specs) {
      if (job.status !== 'draft') throw new Error('任务已更新，请刷新后重试');
      const selected = check(job.title, true), project = projectBox(job.projectKey);
      const field = div('item column', selected.view, el('p', 'pre small', job.prompt),
        ...job.checks.map(rule => sub(ruleText(rule))),
        job.autoRepair && el('span', 'caution small', '允许文字或标题检查失败后自动返工一次'),
        project);
      content.push(field);
      selected.input.onchange = () => { project.disabled = !selected.input.checked; };
      fields.push({ selected, job, project });
    }
    showDialog('确认派发', content, [cancel(), btn('确认派发', () => {
      const items = fields.filter(f => f.selected.input.checked).map(f => {
        const target = data.projects.find(p => p.key === f.project.value);
        if (!target) throw new Error('请为勾选的每项任务选择项目。');
        return { ...ref(f.job), projectKey: target.key, projectTitle: target.title };
      });
      if (!items.length) throw new Error('请至少勾选一项任务。');
      return change('dispatch', { items, model }, () => { tab = 'tasks'; filter = 'all'; main.scrollTop = 0; });
    }, 'solid', 'play')]);
  }

  function removeBtn(job) {
    return btn('移除', () => confirm('移除任务记录', '仅移除小狐娘里的这项记录。ZCode 会话和项目文件均保留。', '移除',
      () => change('remove', ref(job)), true), 'compact danger');
  }
  function reviseDialog(job, initial = '') {
    const feedback = field(initial, 1800, 4, '还需修改什么？请描述预期结果。');
    const content = [label('返工要求', feedback, '将再次调用模型。原有检查会保留，文字描述需你自行核对。')];
    const paths = [...new Set(job.checks.map(check => check.file))];
    const include = check('新增“必须包含”检查', false);
    const file = select(paths.map(path => [path, path]), paths[0], '检查文件');
    const terms = field('', 1031, 3, '例如：核对签名');
    if (paths.length && job.checks.length < 8) {
      const rule = div('item column', label('检查文件', file),
        label('必须包含的原文', terms, '每行一条，最多 8 条。逐字匹配，后续返工也会保留。'));
      rule.hidden = true;
      include.input.addEventListener('change', () => { rule.hidden = !include.input.checked; });
      content.push(include.view, rule);
    } else if (paths.length) {
      content.push(sub('已有 8 条检查。若要调整规则，可以复制为新草稿。'));
    }
    showDialog('发回原会话', content, [cancel(), btn('确认返工', () => {
      const input = { ...ref(job), feedback: feedback.value };
      if (include.input.checked) input.requireText = {
        file: file.value, all: terms.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean),
      };
      return change('revise', input, () => { tab = 'tasks'; filter = 'all'; });
    }, 'solid')]);
    feedback.focus();
  }
  async function detail(item) {
    const job = await call('detail', { id: item.id });
    if (job.status === 'draft') return editDraft(job);
    const sections = [
      div('row card-title', title(job.title), tag(job)), sub([job.projectTitle, '第 ' + job.round + ' 轮', date(job.updated)].join(' · ')),
      job.note && div('note', job.note),
      el('details', '', el('summary', '', '任务说明'), el('p', 'pre small', job.prompt)),
    ];
    if (job.feedback) sections.push(el('details', '', el('summary', '', '返工要求'), el('p', 'pre small', job.feedback)));
    if (job.previous) sections.push(el('details', '', el('summary', '', '上轮摘要'), el('p', 'pre small', job.previous.summary)));
    if (job.history?.length) {
      sections.push(el('details', '', el('summary', '', '任务时间线'),
        ...job.history.map(entry => div('event', el('time', 'sub', date(entry.at)),
          div('column', title(statuses[entry.status]), entry.note && sub(entry.note))))));
    }
    if (job.summary) sections.push(title('会话摘要'), div('pre small', job.summary));
    if (job.files?.length) {
      sections.push(title('交付文件'), fileRows(job));
      for (const entry of job.files) {
        sections.push(label('完整路径 · ' + entry.file, copyPath(joinPath(job.workspace, entry.file))));
      }
    }
    if (job.checks.length) {
      sections.push(title('检查规则'));
      const checks = div('item');
      job.checks.forEach((rule, i) => {
        const result = job.results?.[i];
        const cls = !result ? 'muted' : result.unchecked ? 'caution' : result.passed ? 'positive' : 'negative';
        const value = !result ? '未执行' : result.unchecked ? '未检查' : result.passed ? '通过' : '未通过';
        checks.append(div('rule-result', div('', ruleText(rule)), el('span', cls, value + (result?.detail ? ' · ' + result.detail : ''))));
      });
      sections.push(checks);
    }
    const controls = jobActions(job);
    if (!active(job) && job.status !== 'queued') {
      controls.push(btn('复制为草稿', () => editDraft(job), 'compact line'), removeBtn(job));
    }
    sections.push(div('row wrap', ...controls));
    const actions = [];
    if (needsReview(job) && job.checks.length) actions.push(btn('重新检查', async () => {
      await change('recheck', ref(job));
      await detail(job);
    }, 'line compact', 'refresh'));
    if (job.canOpen && !active(job) && job.status !== 'queued')
      actions.push(btn('返工', () => reviseDialog(job), 'line compact'));
    if (needsReview(job)) actions.push(btn('验收', () => confirm('确认验收',
      job.status === 'passed' ? '已通过设定的文件检查，请确认实际工作也符合预期。' :
      '仍有需要人工判断的内容。请先打开原会话和文件核实，再确认验收。', '确认验收',
      () => change('accept', ref(job))), 'solid', 'check'));
    if (!actions.length) actions.push(btn('关闭', () => modal.close()));
    showDialog('任务详情', sections, actions);
  }
  goal.addEventListener('input', () => {
    if (data) sendBar();
    goal.style.height = 'auto';
    goal.style.height = Math.min(goal.scrollHeight + 2, 145) + 'px';
    drafts.set(topic, goal.value);
  });
  goal.addEventListener('keydown', event => {
    if ((event.ctrlKey || event.metaKey) && event.key === 'Enter' && !event.isComposing && data) {
      event.preventDefault();
      Promise.resolve(sendGoal()).catch(showError);
    }
  });
  const applyHostStyles = () => {
    const variables = host?.hostContext?.styles?.variables ?? {};
    for (const [name, value] of Object.entries(variables)) {
      if ((name.startsWith('--color-') || name === '--font-sans') && typeof value === 'string') {
        document.documentElement.style.setProperty(name, value);
      }
    }
    document.documentElement.dataset.theme = host?.theme ?? '';
    document.documentElement.dataset.native = String(!!variables['--color-background-primary']);
  };
  let pushEnabled = false;
  let pendingUpdate;
  const canUpdate = () => initialized && !document.hidden && !changing && (!modal.open || activityOpen()) &&
    document.activeElement?.tagName !== 'SELECT';
  function refreshVisible() {
    clearTimeout(pendingUpdate);
    pendingUpdate = setTimeout(() => {
      if (canUpdate()) update().catch(showError);
    }, 75);
  }
  async function subscribe() {
    if (!host.listResources || !host.onResourceUpdated || !host.subscribeResource) return;
    const list = await listResources();
    const uri = list.find(item => item.uri.endsWith('/home#state'))?.uri;
    if (!uri) return;
    host.onResourceUpdated(changed => { if (changed === uri) refreshVisible(); });
    await host.subscribeResource(uri);
    pushEnabled = true;
  }
  async function init() {
    if (!host) return showError(new Error('请从 ZCode 的「小狐娘」入口打开此面板。'));
    if (!initialized) {
      host.subscribe(applyHostStyles);
      await host.ready();
      initialized = true;
      applyHostStyles();
      subscribe().catch(() => {});
    }
    await update(true);
  }
  init().catch(showError);
  async function poll() {
    if (canUpdate()) {
      try { await update(); } catch (e) { showError(e); }
    }
    setTimeout(poll, pushEnabled ? 12000 : data?.counts.active || data?.access === 'checking' ? 1550 : 3200);
  }
  document.addEventListener('visibilitychange', () => {
    if (canUpdate()) update().catch(showError);
  });
  modal.addEventListener('close', refreshVisible);
  document.addEventListener('focusout', e => { if (e.target.tagName === 'SELECT') refreshVisible(); });
  setTimeout(poll, 500);
})();
