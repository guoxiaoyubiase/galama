import { forWorker } from '../shared/attachments.mjs';
import { periodText, nextOccurrence } from './schedule.mjs';
import { basename } from 'node:path';
import { ensure } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';
import { bindLine } from './worklines.mjs';
import { remoteProject } from '../shared/scope.mjs';
import { directLaunch, fmt } from './actions.mjs';
import { windowScope, requestText } from './control-policy.mjs';
import { approvedPages, exploreSite } from '../shared/web-policy.mjs';

const verifyText = {
  'node-test': '将在临时副本执行原有 Node 测试及引用的新代码。仅限可信项目，测试代码可能访问网络或本机资源。',
  'node-check': '在临时副本中检查 JS 语法，不运行脚本。',
  'csharp-build': '在临时副本编译 C# 类库，不运行编译产物。',
};
const controls = {
  browser:
    '在隔离标签中浏览列出的网站，各标签内只跟随同站链接，合计最多 12 步。站内搜索仅发送指定词。相关文字交给模型，不使用你的账号。',
  window:
    '确认后请在 5 秒内把鼠标移到目标窗口。仅限此窗口，最多 12 步。支持普通输入框、标签页、浏览按钮和显示选项。控件名称及操作结果将交给模型。',
  notepad: '打开新的空白记事本，写入指定文字并回读核对。不会保存或发送。',
};
function approval(p, settings, input, scope) {
  const prefix = p.root ? '项目「' + basename(p.root) + '」　' : '';
  const routine = settings.permission === 'bypassPermissions';
  if (p.kind === 'assignment') {
    const needs =
      p.verify ||
      p.repairLimit ||
      (!routine && scope.roots.length > 1) ||
      settings.review ||
      remoteProject(p.root);
    if (!needs) return '';
    return (
      prefix +
      [
        verifyText[p.verify] || '只在工作副本中处理，写回需要另行确认。',
        p.repairLimit ? '未通过时最多再派发 ' + p.repairLimit + ' 次返工并复验，可能增加模型费用。' : '',
      ].join(' ')
    );
  }
  if (p.kind === 'routine')
    return (
      prefix +
      '按计划读取项目并运行后台任务。相关材料发给模型，会使用额度。只在副本中工作，每次写回都要另行确认。' +
      (p.repairLimit ? '每次交付未通过时最多返工并复核 ' + p.repairLimit + ' 次，可能增加模型费用。' : '')
    );
  if (p.kind === 'watch' && (p.explain || p.onFailure || scope.roots.length > 1 || remoteProject(p.root))) {
    return (
      prefix +
      (p.ongoing ? '持续' : '下次') +
      '跟进。' +
      (p.explain ? '变化前后的文本片段会交给模型分析。' : '') +
      (p.onFailure
        ? '构建失败时派发 ZCode 在项目副本中处理，使用模型额度。要求为「' + p.onFailure + '」。'
        : '')
    );
  }
  if (p.kind === 'computer') {
    const video =
      (p.readText
        ? requestText(p.goal)
          ? '本次还会将可见的标签和状态文字交给模型，跳过输入框内容。'
          : '在本机比对指定的状态文字，只报告匹配结果。'
        : '') + '实况仅在本机显示，画面不传给模型。';
    if (p.target === 'window' && p.desktop) {
      const list =
        p.windows?.map(w => '「' + w.label + '」').join('、') ||
        (p.windowTitle ? '「' + p.windowTitle + '」' : '用鼠标指向的窗口');
      if (p.transfer)
        return (
          '将在本机显示所在的整块屏幕，逐个核对' +
          list +
          '。只从第一个窗口匹配以「' +
          p.transfer.prefix +
          '」开头的一行可见文字。你核对原文后，才会填入第二个窗口的空白「' +
          p.transfer.field +
          '」输入框。原文不交给模型，不使用剪贴板。'
        );
      return (
        '会将选定窗口移到前面，并在本机显示它所在的整块屏幕，包括其他可见内容。请先收起私人信息。仅操作' +
        list +
        '，开始前逐个核对，共最多 12 步。模型会收到可用控件名称和操作结果。' +
        video
      );
    }
    if (p.target === 'window' && p.windowTitle)
      return (
        '只匹配标题完整等于「' +
        p.windowTitle +
        '」的窗口。核对应用后才可操作，最多 12 步。可用控件名称和操作结果会交给模型。' +
        video
      );
    if (p.carry)
      return (
        '继续使用已保留的隔离网页。当前页 ' +
        p.url +
        (p.tabList?.length > 1 ? '  可切换的标签页 ' + p.tabList.join('、') : '') +
        '。' +
        controls.browser +
        video
      );
    return (
      controls[p.target] +
      (p.target === 'browser' && exploreSite(p.goal) ? '找不到资料时可返回已读的上层页面继续查找。' : '') +
      video
    );
  }
  if (p.kind === 'research' && p.confirmQuery) return '请核对要发送给公开搜索服务的问题。确认后联网查询。';
  if (p.kind === 'schedule') return '确认后会按计划查询公开资料，使用模型额度。';
  if (p.kind === 'browse')
    return '使用独立浏览器，最多阅读 4 个同站公开网页。相关文字将交给模型，画面只在本机显示。';
  if (
    settings.review ||
    ['link', 'search', 'manage', 'forget'].includes(p.kind) ||
    (p.kind === 'launch' && !directLaunch(p, input)) ||
    (p.kind === 'research' &&
      !routine &&
      !/搜索|搜一下|查[询查找一]|调研|上网|联网|检索|最新|research|search/i.test(input))
  )
    return '请核对本次操作。';
  return '';
}
export function dispatchPayload(engine, turn, step, info, jobs) {
  const { input, thread, settings, activities, cited, scope, context, prior, ref, upload } = info;
  const db = engine.db;
  const parent = step.continueItem ? activities[step.continueItem - 1] : undefined;
  if (step.continueItem)
    ensure(
      parent?.kind === 'assignment' && (!cited || parent.id === cited.id),
      '找不到要继续的任务，请引用对应的工作。',
    );
  const ongoing =
    cited?.kind === 'assignment' &&
    ['running', 'queued', 'waiting', 'checking', 'blocked', 'paused'].includes(cited.state)
      ? cited
      : undefined;
  const previous = parent ? db.job(parent.id) : step.kind === 'assignment' ? ongoing : null;
  const priorJob = step.continueLast && context.previousWork ? db.job(prior.id) : null;
  const target = cited || previous || priorJob;
  const proposal = { ...step };
  if (scope.pinned && !turn.payload.pin && !target) proposal.lineIndex = 1;
  if (
    !proposal.lineIndex &&
    !proposal.lineName &&
    ['assignment', 'routine', 'watch', 'compose', 'document', 'research', 'browse'].includes(step.kind)
  ) {
    proposal.lineName = step.title.slice(0, 58);
  }
  const bound = bindLine(db, thread.id, turn.payload, proposal, scope, target);
  const p = { ...step, ...bound, n: turn.payload.n };
  delete p.lineIndex;
  delete p.lineName;
  delete p.lineGoal;
  delete p.project;
  delete p.after;
  if (step.after) p.depends = step.after.map(i => jobs[i - 1].id);
  if (['assignment', 'routine', 'watch'].includes(step.kind)) {
    if (step.kind !== 'assignment' || step.verify) ensure(bound.root, '请先关联要处理的项目并明确项目名称。');
    if (remoteProject(bound.root))
      ensure(
        !step.verify || step.verify === 'node-check',
        '远程项目仅支持只读副本和 JS 语法检查，请在本地运行构建与测试。',
      );
    p.workerModel = settings.workerModel;
    p.workerEffort = settings.workerEffort;
  }
  if (step.kind === 'routine') {
    p.original = input;
    p.repairLimit = step.mode === 'produce' ? settings.repairLimit : 0;
  }
  if (step.kind === 'assignment') {
    p.original = input;
    if (previous) {
      ensure(
        !['stopped', 'failed', 'archived', 'interrupted'].includes(previous.state),
        '原任务未交付，请先重试或重新派发。',
      );
      p.following = previous.id;
      if (previous.state === 'attention' && db.get('SELECT 1 FROM files WHERE job=?', previous.id))
        p.previous = previous.id;
      else p.depends = [...new Set([...(p.depends || []), previous.id])];
    } else if (priorJob) {
      ensure(priorJob.payload.root === bound.root, '引用的项目与新任务不同。');
      p.previous = priorJob.id;
      p.previousFile = ref?.file;
    }
    // A cited read-only report has no file version to stage. Its original
    // private session may still be continued within the exact same scope.
    if (ref?.file) p.previousFile = ref.file;
    else if (
      cited?.kind === 'assignment' &&
      !previous &&
      !priorJob &&
      cited.payload.root === p.root &&
      cited.state === 'done'
    )
      p.continueSession = cited.id;
    p.repairLimit = bound.root && step.mode === 'produce' ? settings.repairLimit : 0;
    // Live briefs and optional memory are resolved at launch, never copied
    // into queued jobs, retries, recurring rules or persisted handoffs.
    p.usePreferences = true;
    p.inputAttachment = forWorker(upload);
  }
  ensure(
    !sensitive(
      [p.prompt, p.goal, p.question, p.onFailure, p.title, p.url, ...(p.onlyFields || [])]
        .filter(Boolean)
        .join('\n'),
    ),
    '任务可能含有凭证，请去除后再试。',
  );
  if (p.kind === 'computer' && p.target === 'window') {
    Object.assign(p, windowScope(p.goal, turn.payload.tools?.desktop));
  }
  if (p.kind === 'computer' && p.target === 'browser') {
    p.pages = approvedPages(p.url, p.goal);
  }
  if (
    !p.carry &&
    turn.payload.tools?.mobile &&
    (p.kind === 'browse' || (p.kind === 'computer' && p.target === 'browser'))
  )
    p.mobile = true;
  let warning = approval(p, settings, input, scope);
  if (p.mobile) warning = '按手机宽度预览（390 × 844）。' + warning;
  // Only extend an existing, explicit approval. A simple inspection keeps
  // its original cost and never silently acquires paid retry permission.
  if (
    warning &&
    p.kind === 'assignment' &&
    p.mode === 'inspect' &&
    p.root &&
    !p.verify &&
    !remoteProject(p.root) &&
    settings.repairLimit
  ) {
    p.repairLimit = settings.repairLimit;
    warning += ' 只读报告未通过时，最多重新读取并复核 ' + p.repairLimit + ' 次，可能增加费用。不会修改文件。';
  }
  // A composition retry can only be charged if disclosed on its own approval
  // or explicitly covered by each approved input of a dependent document.
  if (p.kind === 'compose' && settings.repairLimit && p.depends?.length) {
    const covered = p.depends.every(id => jobs.find(j => j.id === id)?.payload.includesComposition);
    if (covered || warning) {
      p.repairLimit = settings.repairLimit;
      if (warning) warning += ' 汇总未通过时最多修订并复核 ' + p.repairLimit + ' 次，可能增加费用。';
    }
  }
  if (
    warning &&
    settings.repairLimit &&
    info.steps?.some(s => s.kind === 'compose' && s.after?.includes(jobs.length + 1))
  ) {
    p.includesComposition = true;
    warning += ' 后续汇总未通过时最多修订并复核 ' + settings.repairLimit + ' 次，可能增加费用。';
  }
  if (remoteProject(p.root))
    warning = [
      warning,
      '通过 ZCode 已连接的远程项目读取筛选后的文本，按任务需要交给模型。仅交付本地文件，不能写回远端。',
    ]
      .filter(Boolean)
      .join('\n');
  if (p.repeat && p.repeat !== 'once' && (warning || p.repeat === 'cron' || p.maxRuns)) {
    const next = nextOccurrence(p, p.at);
    warning = [warning, '频率　' + periodText(p), '本机时间　' + fmt(p.at) + (next ? '、' + fmt(next) : '')]
      .filter(Boolean)
      .join('\n');
  }
  if (warning) {
    p.needsApproval = true;
    p.approval = warning;
    if (p.kind === 'assignment' && p.mode === 'inspect' && p.root && !p.verify && !remoteProject(p.root)) {
      p.disclosure = {
        turn: p.n,
        project: basename(p.root),
        path: p.root,
        limit: p.repairLimit || 0,
        compose: p.includesComposition ? settings.repairLimit : 0,
        original: warning,
      };
    }
  }
  return p;
}
