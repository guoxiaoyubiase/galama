import { poses as poseNames } from '../shared.mjs';
import { setting } from './dom.js';
import { art } from './art.js';
import { jobIconOf } from './work.js';
import { states, ongoing, needed, scheduled } from '../shared.mjs';
import { act } from './bridge.js';
import { element, svg, span, para, section, rule, actions, safely, btn, row, dateStamp } from './dom.js';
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
  const jobs = state.jobs.filter(j => j.kind !== 'turn');
  const groupJobs = (label, rows, limit = Infinity) => {
    if (!rows.length) return;
    add(section(label));
    for (const j of rows.slice(0, limit)) {
      const place = j.space !== sid() ? state.spaces.find(t => t.id === j.space)?.title : '';
      const pending = needed(j) || j.state === 'failed';
      const info = scheduled(j) && j.at ? dateStamp(j.at) : j.note || states[j.state];
      const text = [
        place,
        pending ? (j.state === 'waiting' ? '等你确认' : '需要关注') : j.state === 'paused' ? '已暂停' : '',
        info,
      ]
        .filter(Boolean)
        .join(' · ')
        .replace(/\s+/g, ' ');
      const status = element(
        'span',
        'jobMark ' + (pending ? 'decision' : j.state),
        pending ? '−' : j.state === 'done' ? svg('check') : null,
      );
      const line = row(null, j.title, text, () => showRail('activity', j.id));
      line.prepend(status);
      line.classList.add('jobLine');
      line.setAttribute('aria-label', j.title + '，' + (states[j.state] || '查看详情'));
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
  const sorted = jobs.filter(j => ongoing(j) || scheduled(j) || needed(j) || j.state === 'failed');
  const priority = j =>
    needed(j) ? 0 : ongoing(j) ? 1 : j.state === 'scheduled' ? 2 : j.state === 'paused' ? 3 : 4;
  sorted.sort((a, b) => priority(a) - priority(b) || (a.at || Infinity) - (b.at || Infinity));
  groupJobs('进行中', sorted);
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
  if (!['turn', 'legacy', 'digest', 'forget'].includes(j.kind))
    add(btn('引用这项工作', 'reply', () => quote({ job: j.id }, j.space), 'pill citeWork'));
  if (j.state === 'waiting' && j.note) add(para(j.note, 'alert'));
  if (j.goal) add(para(j.goal, 'ink'));
  if (j.project) add(para(j.project));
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
    add(para('重复频率　' + ({ daily: '每天', weekdays: '工作日', weekly: '每周' }[j.repeat] || '')));
  const c = controls(j);
  if (j.state === 'attention' || j.state === 'interrupted') {
    const done = btn('已查看，归档', null, () => jobAction(j, 'dismiss'), 'pill');
    add(c ? element('div', 'actions', ...c.childNodes, done) : actions(done));
  } else add(c);
  if (j.files.length) add(section('交付'), ...j.files.map(fileCard));
  if (j.review)
    add(
      section(j.review.pass ? (j.use?.sampled ? '抽查通过' : '复核通过') : '复核意见'),
      para(j.review.note, 'ink'),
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
          status + ' · ' + what + ' ' + terms.join('、'),
          null,
          result?.passed ? 'done' : 'file',
        ),
      );
      if (result?.detail) add(para(result.detail));
    }
  }
  if (j.use?.calls) {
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
  const files = [...state.files, ...(state.uploads || []).map(u => ({ ...u, sent: true }))].sort(
    (a, b) => b.ts - a.ts,
  );
  add(section('文件'));
  for (const f of files.slice(0, showFiles)) {
    const sub = [
      dateStamp(f.ts).replace(/ (\d{2}:\d{2})$/, ' · $1'),
      f.applied ? '已写回' : f.canApply ? '待写回' : f.imported ? '旧版文件' : f.sent ? '附件' : '',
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
      img.src = art(key);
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
    setting(s, updateSettings, 'mini', '迷你界面', '切到其他 ZCode 页面后显示', 'chat'),
    row(
      'edit',
      '我的偏好',
      s.instructions || '称呼、语气和工作习惯',
      showPanel('preferences'),
      null,
      svg('right'),
    ),
    row('memory', '记忆', s.memory ? '已开启' : '已暂停', showPanel('memory'), null, svg('right')),
    rule(),
    section('后台与提醒'),
    setting(s, updateSettings, 'proactive', '主动跟进', '提醒、计划查询、文件变化和待确认事项', 'activity'),
    setting(s, updateSettings, 'notify', '桌面通知', '只提示有新消息，不显示对话内容', 'bell'),
    row(
      'time',
      '免打扰',
      s.quietStart ? s.quietStart + ' 至 ' + s.quietEnd : '未设置',
      showPanel('quiet'),
      null,
      svg('right'),
    ),
    choice('文件检查间隔', 'watchInterval', { 5: '5 秒', 15: '15 秒', 30: '30 秒', 60: '60 秒' }),
    setting(s, updateSettings, 'review', '每次执行前都确认', '包括打开程序、生成文件与后台工作', 'check'),
    setting(s, updateSettings, 'pause', '暂停后台', '暂停新工作和提醒，仍可对话', 'pause'),
    rule(),
    section('模型与数据'),
    row('chat', 'gpt-6-luna', state.modelReady ? '已读取当前用户的 OpenAI 密钥' : '未找到 OPENAI_API_KEY'),
    para(
      state.modelReady
        ? '消息、相关记忆、附件和必要的项目文本会通过 OpenAI API 处理，使用你的额度。对话与交付保存在本机。'
        : '请设置当前 Windows 用户环境变量 OPENAI_API_KEY，完全退出 ZCode 后重新启动。请勿把密钥发到聊天里。',
    ),
    para(
      '小狐娘 0.3.0　·　ZCode Desktop\n切到普通会话后会继续工作。完全退出 ZCode 后暂停，下次启动再处理到期提醒。',
    ),
  );
}

export const panes = { activity, detail, files, settings };
