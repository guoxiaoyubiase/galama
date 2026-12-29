import { showArt } from './art.js';
import { jobIconOf, verifyInfo } from './work.js';
import {
  petScales,
  poses as poseNames,
  stateLabel,
  ongoing,
  needed,
  scheduled,
  effortLabels,
  modelProfiles,
} from '../shared/labels.mjs';
import { act } from './bridge.js';
import {
  element,
  svg,
  span,
  para,
  section,
  rule,
  actions,
  safely,
  btn,
  row,
  dateStamp,
  setting,
} from './dom.js';
function activity(ui, { add }) {
  const { state, sid, updateSettings, showRail, showPast, morePast } = ui;
  const s = ui.state.settings;
  if (s.pause || !s.proactive)
    add(
      para(s.pause ? '已暂停派发新任务和提醒。已开始的工作仍会继续。' : '主动跟进已关闭。', 'alert'),
      btn(s.pause ? '恢复后台' : '恢复跟进', 'play', () =>
        updateSettings(s.pause ? { pause: false } : { proactive: true }),
      ),
    );
  const current = state.lines.find(x => x.id === state.pinned);
  const count = state.lines.filter(x => !x.archived).length;
  const filter = state.pinned;
  const jobs = state.jobs.filter(j => j.kind !== 'turn' && (!filter || j.line === filter || needed(j)));
  add(
    row(
      'folder',
      current?.name || '我的事项',
      current ? current.objective : count ? count + ' 个事项' : '',
      ui.showPanel('lines'),
      null,
      svg('right'),
    ),
  );
  add(row('code', 'ZCode 任务', '', ui.showPanel('sessions'), null, svg('right')));
  const groupJobs = (label, rows, limit = Infinity) => {
    if (!rows.length) return;
    add(section(label));
    for (const j of rows.slice(0, limit)) {
      const duplicate = rows.some(t => t.id !== j.id && t.title === j.title);
      const place =
        j.space !== sid()
          ? state.spaces.find(t => t.id === j.space)?.title
          : duplicate
            ? [state.lines.find(l => l.id === j.line)?.name, dateStamp(j.ts), j.id.slice(-4)]
                .filter(Boolean)
                .join(' · ')
            : '';
      const pending = needed(j) || j.state === 'failed';
      const info = scheduled(j) && j.at ? dateStamp(j.at) : j.note || stateLabel(j);
      const text = [
        place,
        pending
          ? j.question
            ? '等你回答'
            : j.state === 'waiting'
              ? '等你确认'
              : '需要关注'
          : j.state === 'paused' || j.livePaused
            ? '已暂停'
            : '',
        info,
      ]
        .filter(Boolean)
        .join(' · ')
        .replace(/\s+/g, ' ');
      const status = element(
        'span',
        'jobMark ' + (pending ? 'decision' : j.livePaused ? 'paused' : j.state),
        pending ? '−' : j.state === 'done' ? svg('check') : null,
      );
      const line = row(null, j.title, text, () => showRail('activity', j.id));
      const preview = line.querySelector('small');
      if (preview)
        preview.replaceChildren(
          ...text.split(/([vV]?\d+(?:[.,:/-]\d+)*%?)/u).map((s, i) => (i % 2 ? span(s, 'amount') : s)),
        );
      line.prepend(status);
      line.classList.add('jobLine');
      line.setAttribute(
        'aria-label',
        [j.title, j.livePaused ? '已暂停' : stateLabel(j) || '查看详情', text].join('，'),
      );
      add(line);
    }
    if (rows.length > limit)
      add(
        btn(
          '查看更多',
          'down',
          () => {
            return morePast();
          },
          'moreRows',
        ),
      );
  };
  const sorted = jobs.filter(j => ongoing(j) || scheduled(j) || needed(j));
  const priority = j =>
    needed(j) ? 0 : ongoing(j) ? 1 : j.state === 'scheduled' ? 2 : j.state === 'paused' ? 3 : 4;
  sorted.sort((a, b) => priority(a) - priority(b) || (a.at || Infinity) - (b.at || Infinity));
  groupJobs('进行中', sorted);
  groupJobs(
    '未完成',
    jobs.filter(j => j.state === 'failed' && !needed(j)),
    showPast,
  );
  groupJobs(
    '已完成',
    jobs.filter(j => j.state === 'done'),
    showPast,
  );
  groupJobs(
    '已停止',
    jobs.filter(j => j.state === 'stopped'),
    showPast,
  );
  groupJobs(
    '已归档',
    jobs.filter(j => j.state === 'archived'),
    showPast,
  );
  if (!jobs.length) add(para('还没有活动', 'railEmpty'));
}
async function detail(ui, { add, a, go }) {
  const { sid, quote, jobAction, fileCard, controls, jobTitle } = ui;
  const j = await act('detail', { id: a.id });
  const title = j.title;
  add(row(jobIconOf(j), jobTitle(j), dateStamp(j.ts), null, j.kind));
  if (j.space !== sid()) add(btn('回到这段对话', 'chat', () => go(j.space)));
  if (!['turn', 'legacy', 'digest', 'forget', 'session'].includes(j.kind))
    add(btn('引用这项工作', 'reply', () => quote({ job: j.id }, j.space), 'pill citeWork'));
  const approval = j.state === 'waiting' && (j.kind === 'session' || j.resumeInfo);
  if (approval) add(verifyInfo(j, true));
  else if (j.state === 'waiting' && j.note) add(para(j.note, 'alert'));
  if (j.note && !j.tracking && !ongoing(j) && j.state !== 'waiting') add(para(j.note, 'ink'));
  if (j.receipts?.length && !j.observation)
    add(
      section('已核实 · ' + j.receipts.length + ' 步'),
      ...j.receipts.map((s, i) => para(i + 1 + '　' + s, 'ink')),
    );
  if (j.observation) {
    const { title, url, body, controls, available, receipts, pages, viewport } = j.observation;
    const live = element('div', 'opView', section(url ? '当前网页' : '当前窗口'));
    if (pages)
      live.append(
        element(
          'div',
          'opLabels',
          ...pages.map(p =>
            element(
              'span',
              p.active ? 'ink' : '',
              (p.active ? '当前 · ' : '') +
                p.label +
                ' · ' +
                (p.title || new URL(p.url).hostname) +
                (p.loaded ? '' : ' · 待打开'),
            ),
          ),
        ),
      );
    if (title) live.append(element('strong', '', title));
    if (url) live.append(element('small', '', url));
    if (viewport?.bottom)
      live.append(
        element('small', '', '滚动位置 ' + Math.round((viewport.top / viewport.bottom) * 100) + '%'),
      );
    if (body) live.append(element('pre', 'readout', body));
    if (receipts.length)
      live.append(section('已核实 · ' + receipts.length), ...receipts.map(item => para(item, 'ink')));
    if (available)
      live.append(
        section('本步可用 · ' + available),
        element('div', 'opLabels', ...controls.map(label => element('span', '', label))),
        available > controls.length ? para('显示前 ' + controls.length + ' 项') : document.createTextNode(''),
      );
    add(live);
  }
  if (j.goal && !approval)
    add(
      j.nativePrompt
        ? element('details', 'taskGoal', element('summary', '', '查看任务要求'), para(j.goal))
        : para(j.goal),
    );
  if (j.line && j.space === sid())
    add(
      row(
        'folder',
        ui.state.lines.find(x => x.id === j.line)?.name || '所属事项',
        null,
        ui.showPanel('line', { id: j.line }),
      ),
    );
  if (j.space === sid() && j.canFile && ui.state.lines.some(l => !l.archived && l.id !== j.line))
    add(btn('调整所属事项', 'folder', ui.showPanel('moveDelivery', { job: j }), 'linkButton'));
  if (j.project) add(para(j.project));
  if (j.buildTrigger)
    add(
      row(
        'activity',
        j.buildTrigger.file + ' · 构建失败',
        dateStamp(j.buildTrigger.detected) + ' · ' + j.buildTrigger.evidence,
        ui.showPanel('detail', { id: j.origin }),
      ),
    );
  if (j.scheduledRun) {
    const r = j.scheduledRun;
    add(
      row(
        'time',
        '第 ' + r.run + ' 次执行 · ' + r.frequency,
        '计划 ' + r.dueLocal + ' · 实际触发 ' + r.firedLocal,
        ui.showPanel('detail', { id: j.origin }),
      ),
    );
  }
  if (j.model) add(para('执行模型　' + j.model + (j.effort ? ' · 推理强度 ' + effortLabels[j.effort] : '')));
  if (j.predecessor) add(btn('查看交接前的工作', 'back', ui.showPanel('detail', { id: j.predecessor })));
  if (j.depends?.length) {
    add(section('前序工作'));
    for (const item of j.depends)
      add(row(jobIconOf(item), item.title, stateLabel(item), ui.showPanel('detail', { id: item.id })));
  }
  if (j.attempts?.length) {
    add(section('执行与复核'));
    for (const attempt of j.attempts) {
      const d = element(
        'details',
        '',
        element(
          'summary',
          'note',
          (attempt.reviewOnly ? '单独复核' : '第 ' + attempt.round + ' 轮') +
            ' · ' +
            (attempt.passed ? '通过' : '未通过'),
        ),
      );
      const info = [attempt.reason, attempt.review?.note, attempt.build?.summary, attempt.build?.output]
        .filter(Boolean)
        .join('\n');
      d.append(element('pre', 'readout', info || '已检查交付文件'));
      add(d);
    }
  }
  if (j.build) add(para(j.build.summary, 'ink'));
  if (j.kind === 'routine') add(para('到期后在项目的临时副本中独立执行，再将交付带回当前对话。'));
  if (j.kind === 'schedule') add(para('每次查询会调用模型和网页搜索，可能产生费用。'));
  if (j.kind === 'watch')
    add(
      para(
        [
          j.ongoing ? '持续跟进' : '跟进一次',
          j.explain ? '变化后由模型核对并解释，连续变化在两分钟内合并。' : '直接在本机检测。',
        ].join(' · '),
      ),
    );
  if (j.repeat && j.repeat !== 'once')
    add(para('重复频率　' + j.period + (j.runs ? ' · 已触发 ' + j.runs + ' 次' : '')));
  const c = controls(j);
  if (!j.tracking && (j.state === 'attention' || j.state === 'interrupted')) {
    const done = btn('已查看，归档', null, () => jobAction(j, 'dismiss'), 'pill');
    add(c ? element('div', 'actions', ...c.childNodes, done) : actions(done));
  } else if (c) add(c);
  if (j.files.length) add(section('交付'), ...j.files.map(fileCard));
  if (j.review)
    add(
      section(j.review.pass ? (j.use?.sampled ? '抽查通过' : '复核通过') : '复核意见'),
      para(j.review.note, 'ink'),
    );
  if (j.review?.references?.length) {
    const locations = j.review.references.map(
      r =>
        r.file +
        '　' +
        (r.first === r.last ? '第 ' + r.first + ' 行' : '第 ' + r.first + '–' + r.last + ' 行'),
    );
    add(section('复核原文位置'), ...[...new Set(locations)].map(s => para(s)));
  }
  if (j.unverifiedReport)
    add(
      element(
        'details',
        '',
        element('summary', 'note', '查看未通过复核的原始回报'),
        para(j.unverifiedReport),
      ),
    );
  if (j.checks?.length) {
    add(section('文件检查'));
    for (const [i, check] of j.checks.entries()) {
      const result = j.results?.[i],
        status = result?.passed ? '通过' : result ? '未通过' : '尚未核对';
      const terms = check.all || check.any || [];
      const what =
        { file_exists: '文件存在', contains: '包含', not_contains: '不包含', heading: '标题' }[check.kind] ||
        '检查';
      add(
        row(
          result?.passed ? 'check' : 'file',
          check.file,
          (check.initial ? '首版 · ' : '') + status + ' · ' + what + ' ' + terms.join('、'),
          null,
          result?.passed ? 'done' : 'file',
        ),
      );
      if (result?.detail) add(para(result.detail));
    }
  }
  const originals = j.changes?.isolation?.originalPathsVerifiedUnchanged;
  if (originals?.length || j.reads?.length) {
    add(section('项目核对'));
    if (j.reads?.length) add(para('已回读原文　' + j.reads.join('、')));
    if (originals?.length) add(para('交付时确认原项目未改动　' + originals.join('、')));
  }
  if (j.use?.calls) {
    if (j.use.continuation)
      add(
        para(
          {
            resumed: '沿用原 ZCode 后台会话',
            handoff: '按要求换新会话接手',
            fresh: '原会话不可用或范围有变，已开启新会话',
            new: '独立 ZCode 后台会话',
          }[j.use.continuation] + (j.use.session ? ' · ' + j.use.session : ''),
        ),
      );
    add(
      section('后台 ZCode'),
      para(j.use.calls + ' 次模型调用 · ' + Number(j.use.tokens).toLocaleString('zh-CN') + ' tokens'),
    );
    const req = j.use.requests || [];
    if (req.length) {
      const d = element('details', '', element('summary', 'note', '操作范围'));
      d.append(
        element(
          'pre',
          'readout',
          req.map(r => [r.tool, r.target, r.glob].filter(Boolean).join('  ')).join('\n'),
        ),
      );
      add(d);
    }
  }
  const line = element('div', 'timeline');
  for (const ev of j.history)
    line.append(element('div', 'moment', element('small', '', dateStamp(ev.ts)), ev.label));
  add(section('进展'), line);

  return title;
}
function files(ui, { add }) {
  const { state, showPanel, showFiles, moreFiles } = ui;
  const files = [
    ...state.files.filter(f => !state.pinned || f.line === state.pinned),
    ...(state.pinned ? [] : state.uploads || []).map(u => ({ ...u, sent: true })),
  ].sort((a, b) => b.ts - a.ts);
  add(section('文件'));
  for (const f of files.slice(0, showFiles)) {
    const sub = [
      dateStamp(f.ts).replace(/ (\d{2}:\d{2})$/, ' · $1'),
      f.applied
        ? '已写回'
        : f.canApply
          ? '待写回'
          : f.imported
            ? '旧版文件'
            : f.sent
              ? f.saved
                ? '本机附件'
                : '附件'
              : '',
    ]
      .filter(Boolean)
      .join(' · ');
    const type = /\.(?:png|jpeg|jpg)$/i.test(f.title)
      ? 'image'
      : /\.xlsx$/i.test(f.title)
        ? 'sheet'
        : /\.(?:js|jsx|ts|tsx|py|css|html|cpp|c|json|mjs)$/i.test(f.title)
          ? 'code'
          : /\.zip$/i.test(f.title)
            ? 'folder'
            : 'file';
    const line = row(type, f.title, sub, showPanel(f.sent ? 'sent' : 'preview', { id: f.id }));
    line.classList.add('fileLine');
    add(line);
  }
  if (files.length > showFiles)
    add(
      btn(
        '查看更多',
        'down',
        () => {
          return moreFiles();
        },
        'moreRows',
      ),
    );
  if (!files.length) add(para('这段对话还没有文件。', 'railEmpty'));
}
function settings(ui, { add }) {
  const { state, showPanel, updateSettings } = ui;
  const s = ui.state.settings;
  function choice(name, key, choices) {
    const select = element('select');
    for (const [value, title] of Object.entries(choices)) select.add(new Option(title, value));
    select.value = String(s[key]);
    select.onchange = safely(() =>
      updateSettings({ [key]: typeof s[key] === 'number' ? Number(select.value) : select.value }),
    );
    return element('label', 'config', span(name), select);
  }
  const poses = element('div', 'poses');
  for (const [key, label] of Object.entries(poseNames)) {
    const img = key === 'auto' ? svg('rotate') : element('img');
    if (key !== 'auto') {
      showArt(img, key);
      img.alt = '';
      img.draggable = false;
    }
    const change = element('button', key === s.pose ? 'on' : '', img, span(label, ''));
    change.onclick = safely(() => updateSettings({ pose: key }));
    poses.append(change);
  }
  add(
    poses,
    choice('外观', 'theme', { system: '跟随 ZCode', light: '浅色', dark: '深色' }),
    setting(
      s,
      updateSettings,
      'petMotion',
      '角色动画',
      '眨眼、动耳和摆尾，跟随系统的减少动态效果设置',
      'react',
    ),
    setting(s, updateSettings, 'desktopPet', '桌面 PET', '跨屏拖动，最小化后仍能输入和停止', 'computer'),
    ...(s.desktopPet
      ? [
          choice('桌面形象大小', 'petScale', petScales),
          setting(
            s,
            updateSettings,
            'petRoam',
            '空闲漫步',
            '全身造型在当前屏幕内走动，悬停时停下',
            'computer',
          ),
          setting(s, updateSettings, 'petInertia', '拖动惯性', '快速松手时沿当前屏幕短距离滑动', 'computer'),
          setting(s, updateSettings, 'petQuiet', '安静模式', '暂停桌面动画，仅在操控时显示状态气泡', 'bell'),
        ]
      : []),
    setting(s, updateSettings, 'mini', '迷你界面', '只在其他 ZCode 页面显示，与桌面 PET 二选一', 'chat'),
    row(
      'edit',
      '我的偏好',
      s.instructions || '称呼、语气和习惯',
      showPanel('preferences'),
      null,
      svg('right'),
    ),
    row('memory', '记忆', s.memory ? '已开启' : '已暂停', showPanel('memory'), null, svg('right')),
    rule(),
    section('后台与提醒'),
    row('time', '定时任务', '提醒、查询和项目计划', showPanel('plans'), null, svg('right')),
    setting(s, updateSettings, 'proactive', '主动跟进', '到期、文件变化与待办', 'activity'),
    setting(s, updateSettings, 'notify', '桌面通知', '隐藏消息内容', 'bell'),
    row(
      'time',
      '免打扰',
      s.quietStart ? s.quietStart + ' 至 ' + s.quietEnd : '未设置',
      showPanel('quiet'),
      null,
      svg('right'),
    ),
    choice('后台并发上限', 'parallel', {
      1: '1',
      2: '2',
      3: '3',
      4: '4',
      6: '6',
      8: '8',
      12: '12',
      16: '16',
      20: '20',
    }),
    choice('项目自动返工', 'repairLimit', { 0: '关闭', 1: '最多 1 次', 2: '最多 2 次' }),
    choice('文件检查间隔', 'watchInterval', { 5: '5 秒', 15: '15 秒', 30: '30 秒', 60: '60 秒' }),
    setting(s, updateSettings, 'review', '每次执行前都确认', '程序、文件及后台任务', 'check'),
    setting(s, updateSettings, 'pause', '暂停后台', '暂停新任务和提醒', 'pause'),
    rule(),
    section('模型与数据'),
    row(
      'chat',
      '模型搭配',
      state.modelPresetId
        ? modelProfiles[state.modelPresetId].name + ' · ' + s.assistantModel
        : s.assistantModel === s.workerModel
          ? s.assistantModel
          : s.assistantModel + ' / ' + s.workerModel,
      showPanel('models'),
      null,
      svg('right'),
    ),
    row(
      'computer',
      '操作工具',
      state.tools.mobile
        ? '手机宽度预览 · 390 × 844'
        : state.tools.active === 'computer-use'
          ? '优先操作电脑'
          : state.tools.active === 'browser-use'
            ? '优先操作网页'
            : null,
      showPanel('tools'),
      null,
      svg('right'),
    ),
    row('activity', '模型用量', '最近 30 天', showPanel('usage'), null, svg('right')),
    row('folder', '备份与恢复', null, showPanel('storage'), null, svg('right')),
    row('help', '问题反馈', null, showPanel('feedback'), null, svg('right')),
    row(
      'chat',
      '远程协作',
      {
        off: '未启用',
        open: '等待私聊配对',
        request: '等你核对',
        linked: state.remote.channel + ' · ' + state.remote.title,
      }[state.remote.phase],
      showPanel('remote'),
      null,
      svg('right'),
    ),
  );
}

export const panes = { activity, detail, files, settings };
