// Interpret only the user's approved text. Nothing here relies on page
// instructions, model claims or an ambient selection on the desktop.
import { sensitive, unquoted, affirmative } from '../shared/content.mjs';
import { webInputs, pageActions, requestedTabs, exploreSite } from '../shared/web-policy.mjs';
import { ensure, text } from '../shared/spec.mjs';
// A route can only come from unquoted user clauses. An ordinal asks the
// user to point to a window; no list of open applications is collected.
function locations(goal) {
  const mask = unquoted(goal);
  const pattern =
    /(?:窗口(?:标题)?(?:为|是)?|window(?: named)?)\s*[「“"]([^「」“”"\n]{1,150})[」”"]|[「“"]([^「」“”"\n]{1,150})[」”"]\s*(?:的)?(?:窗口|window)|第([一二三四1-4])个窗口|窗口([一二三四1-4])(?![\d一二三四])/giu;
  const points = [];
  for (const m of mask.matchAll(
    /第([\d〇零一二三四五六七八九十两]+)个窗口|窗口(\d+|[〇零一二三四五六七八九十两]+)(?![\d〇零一二三四五六七八九十两])/gu,
  )) {
    if (affirmative(mask, m.index))
      ensure(/^[1234一二三四]$/.test(m[1] || m[2]), '请用第一到第四个窗口指定目标。');
  }
  // Never attach commands following a denied target to the previous
  // window (even across punctuation or a long quoted caption).
  let denied;
  function endDenied(end) {
    if (denied === undefined) return;
    ensure(
      !/(?:点击|点|选择|选中|切换|填写|填入|输入|写入|勾选|展开|折叠|滚动|复制|转填|转录|读取|查看|检查|核对|click|select|check|fill|read)/iu.test(
        mask.slice(denied, end),
      ),
      '请把允许操作的窗口和动作写在一起，省略不操作的窗口。',
    );
    denied = undefined;
  }
  for (const m of goal.matchAll(pattern)) {
    const at = m.index + (m[2] ? m[0].length - 1 : 0);
    if (!mask[at]?.trim()) continue;
    endDenied(m.index);
    if (!affirmative(mask, at)) {
      denied = m.index + m[0].length;
      continue;
    }
    const title = (m[1] || m[2])?.trim();
    const ordinal = m[3] || m[4];
    if (!title && !ordinal) continue;
    const num = ordinal && (Number(ordinal) || '零一二三四'.indexOf(ordinal));
    points.push({
      index: m.index,
      end: m.index + m[0].length,
      title: title || null,
      key: title ? 'title:' + title : 'pick:' + num,
      label: title || '第' + num + '个窗口',
    });
  }
  endDenied(goal.length);
  return points;
}
export function namedWindow(goal) {
  const points = locations(goal);
  ensure(new Set(points.map(p => p.key)).size <= 1, '改口只能操作同一个窗口，跨窗口请重新发起。');
  return points[0]?.title || undefined;
}
export function windowScope(goal, preferDesktop = false) {
  const mask = unquoted(goal);
  const explicit = [
    ...mask.matchAll(
      /整个桌面|全桌面|整块屏幕|(?:全|整)屏(?:幕)?(?:实况|显示|预览|模式)?|跨(?:应用|软件|窗口|程序)|full[ -]?(?:screen|desktop)|across (?:windows|apps)/giu,
    ),
  ];
  const deny =
    explicit.some(m => !affirmative(mask, m.index)) ||
    /仅(?:限|显示|预览|操作)(?:这个|当前|一个|此)?窗口|只(?:看|显示|预览|操作)(?:这个|当前|一个|此)?窗口/u.test(
      mask,
    );
  const points = locations(goal);
  const windows = [...new Map(points.map(({ title, key, label }) => [key, { title, label }])).values()];
  ensure(windows.length <= 4, '一次最多核对 4 个窗口。');
  const multi = windows.length > 1;
  ensure(!multi || !deny, '当前要求限制为单个窗口。请只指定一个窗口，或允许跨应用操作。');
  const desktop = !deny && (preferDesktop === true || multi || explicit.length > 0);
  const plan = points.length > 1 ? readbackPlan({ target: 'window', goal }, points) : undefined;
  if (plan) ensure(plan.named.length <= 12, '跨应用任务最多 12 步，请分开发送。');
  return {
    ...(plan?.window.transfer ? { transfer: plan.window.transfer } : {}),
    ...(desktop ? { desktop: true } : {}),
    ...(multi ? { windows } : windows[0]?.title ? { windowTitle: windows[0].title } : {}),
    ...(!plan?.window.transfer && needsVisibleText(goal) ? { readText: true } : {}),
  };
}
const risky =
  /(?:密码|秘钥|口令|密钥|验证码|凭据|令牌|个人身份|身份证|银行卡|支付|付款|转账|交易|下单|购买|登录|登陆|注册|授权|删除|卸载|安装|重置|下载|上传|提交|转发|发送|群发|发帖|发布到|粘贴板|剪贴板|快捷键|改注册表|终端|命令行|运行脚本|执行命令|powershell|api[_ -]?key|sign[ -]?in|log[ -]?in|sign[ -]?up|\b(?:password|secret|credential|token|pin|otp|payment|pay|submit|share|send|publish|post|upload|download|install|delete|remove|checkout|purchase|transfer|clipboard|terminal|cmd|shell|runas)\b)/iu;
const prohibited = s => sensitive(s) || risky.test(s.normalize('NFKC').replace(/[\u200b-\u200f\ufeff]/g, ''));

// Only extend an explicit control verb. Never split a field value, use page
// text as an instruction, or scan past a new clause to find another name.
function controlList(source, match, label, quoted, target) {
  const names = !quoted && target === 'window' ? label.split(/\s*(?:以及|和)\s*/u) : [label];
  const tail = source.slice(match.index + match[0].length);
  const more =
    /\s*(?:按钮|标签页|复选框|单选项|链接)?\s*(?:、|以及|和|及|\band\b)\s*(?:[「“"‘]([^」”"’\n]+)[」”"’]|([\p{L} ]{1,32}?)(?:按钮|标签页|复选框|单选项)?(?=[、。，,;；\n]|$))/giuy;
  for (const item of tail.matchAll(more)) {
    // A new verb starts its own clause. Bare names only apply to the
    // restricted native controls, never to arbitrary link text.
    if (
      !item[1] &&
      (target !== 'window' || /点击|切换|展开|勾选|选中|填写|输入|^(?:再|点|不|别)/u.test(item[2]))
    )
      break;
    const name = (item[1] || item[2]).trim();
    if (!name) break;
    names.push(name);
  }
  return names.filter(Boolean);
}

// Waiting is literal and local. A visible string in a page, quoted user
// content or a negated clause cannot insert a step into the sequence.
function statusChecks(goal) {
  const mask = unquoted(goal),
    result = [];
  const pattern =
    /(?:等待|等到|等)(?:窗口|界面|屏幕|状态栏|状态)?(?:中|上|里)?(?:出现|显示|变为|变成)\s*[「“"]([^」”"\r\n]{2,80})[」”"]|(?:等待|等到|等)\s*[「“"]([^」”"\r\n]{2,80})[」”"]\s*(?:出现|显示)/gu;
  for (const m of goal.matchAll(pattern)) {
    if (!affirmative(mask, m.index)) continue;
    const label = (m[1] || m[2]).trim();
    if (label.length >= 2 && !prohibited(label)) result.push({ kind: 'wait', label, index: m.index });
  }
  return result;
}
export function needsVisibleText(goal) {
  return requestText(goal) || statusChecks(goal).length > 0;
}

export function requestText(goal) {
  const mask = unquoted(goal);
  const reads =
    /(?:读取|读出|念出|查看|核对|告诉我|检查)(?:一下)?(?:当前|这个|该)?(?:窗口|界面|屏幕|状态栏|状态)(?:上|中|里|的|内|可见|显示)*?(?:显示了什么|文字|文本|状态|内容|提示)|\bread (?:the )?(?:visible |window |status )+text\b/giu;
  return [...mask.matchAll(reads)].some(m => affirmative(mask, m.index));
}

// Derive checks only from the approved text. Page content can never add an
// action or increase a budget. Unknown phrasings still go to the operator.
// Copying is intentionally a narrow, separately reviewed operation. It
// carries one visible static line, never the current value of an input.
function transferPlan(goal, points) {
  const [a, b] = points;
  if (!b) return;
  const middle = goal.slice(a.end, b.index);
  if (!/(?:复制|抄写|转填|转录)|(?:开头|状态栏).*(?:填入|写入)/u.test(unquoted(middle))) return;
  const lead = goal.slice(0, a.index).trim();
  const from = middle.match(
    /^\s*(?:的|上|中|里|内)?\s*以\s*[「“"]([^「」“”"\n]{2,48})[」”"]\s*开头的(?:那|一)?(?:行)?(?:可见)?(?:状态栏?|标签|普通)?(?:文字|内容|文本)?\s*[，,]?\s*(?:复制|抄写|转填|转录|填入|写入)(?:到|至|进|入)?\s*$/u,
  );
  const to = goal
    .slice(b.end)
    .match(
      /^\s*(?:里|中|内|上)?的?\s*(?:空白)?[「“"]([^「」“”"\n]{1,64})[」”"]\s*(?:输入框|文本框|字段|框)(?:里|中|内)?[。.!！]?\s*$/u,
    );
  ensure(
    points.length === 2 &&
      a.key !== b.key &&
      /^(?:@computer-use\s*)?(?:请|麻烦)?(?:帮我)?(?:跨应用|跨窗口)?\s*(?:把|将|从)$/iu.test(lead) &&
      from &&
      to &&
      from[1].trim().length >= 2 &&
      to[1].trim() &&
      !prohibited(from[1]) &&
      !prohibited(to[1]),
    '请单独说“把第一个窗口中以「进度」开头的状态文字复制到第二个窗口的「备注」输入框”。',
  );
  return { prefix: from[1].trim(), field: to[1].trim() };
}
function readbackPlan({ target, goal }, locationsForGoal) {
  if (target !== 'window') return parseActions(target, goal);
  const points = locationsForGoal ?? locations(goal);
  const transfer = transferPlan(goal, points);
  if (transfer) return { named: [], window: { multi: true, freeFill: false, transfer } };
  const keys = [...new Set(points.map(p => p.key))];
  if (keys.length < 2) return parseActions(target, goal);
  const named = [];
  const intro = parseActions(target, goal.slice(0, points[0].index));
  ensure(!intro.named.length && !intro.window.freeFill, '请先指定窗口，再说明各自要做的操作。');
  for (let i = 0; i < points.length; i++) {
    const point = points[i],
      part = goal.slice(point.end, points[i + 1]?.index);
    const actions = parseActions(target, part);
    ensure(
      !actions.window.freeFill && actions.named.length && (!requestText(part) || i === points.length - 1),
      '请分别写出每个窗口内的控件名称和操作，填写内容放在引号内。最后一步可以核对界面文字。',
    );
    for (const action of actions.named) named.push({ ...action, surface: keys.indexOf(point.key) });
  }
  return { named, window: { freeFill: false, multi: true } };
}
function parseActions(target, goal) {
  const named = [];
  if (target === 'notepad') return { named };
  const source = goal.replace(/https?:\/\/[^\s，。；、！]+/gi, part => ' '.repeat(part.length));
  const countText = unquoted(source);
  const upper = /(?:最多|至多|不超过|at most|up to)/iu.test(countText);
  const numeric =
    target !== 'window' && !/(?:至少|不用|无需|不要|不必|禁止|at least|do not|don't)/iu.test(countText)
      ? countText.match(
          /([一两二三四五六七八九十]|\d+)\s*(?:次|个)\s*点击|点击\s*([一两二三四五六七八九十]|\d+)\s*次|\b(\d+)\s+clicks?\b/iu,
        )
      : null;
  const raw = numeric?.slice(1).find(Boolean);
  const clicks =
    raw === undefined
      ? undefined
      : /^\d+$/.test(raw)
        ? Number(raw)
        : '零一二三四五六七八九十'.indexOf(raw.replace('两', '二'));
  // Read literal fields, quoted controls and explicitly named links. Never
  // treat text to be filled into a field as a second command.
  const actions =
    /(填写|填入|输入(?!框)|填|写入?|切换到?|点击|展开(?!树?节点|目录项)|(?<!节|焦|要|地|起|终|网|时|特|重|观|标)点|click(?: on)?)\s*(?:一下|该页的|页面上的|the )?\s*(?:[「“"‘]([^」”"’\n]+)[」”"’]|([^，。；、\n「“"‘]{1,130}?)\s*(?:页内链接|链接|按钮|标签页|link\b)|([\p{L} ]{1,30})(?=[、。，,;；\n]|$))/giu;
  for (const m of source.matchAll(actions)) {
    if (!affirmative(countText, m.index)) continue;
    const kind = /^(?:填|输入|写)/.test(m[1]) ? 'fill' : m[1].startsWith('切换') ? 'tab' : 'click';
    if (target !== 'window' && kind !== 'click') continue;
    if (m[4] && (target !== 'window' || kind === 'fill')) continue;
    const label = (m[2] || m[3] || m[4]).trim();
    const explicitField = source
      .slice(0, m.index)
      .match(
        /(?:输入框|文本框|栏位|字段)\s*[「“"‘]([^」”"’\n]{1,80})[」”"’]\s*(?:中|内|里)?\s*$|[「“"‘]([^」”"’\n]{1,80})[」”"’]\s*(?:输入框|文本框|栏位|字段)\s*(?:中|内|里)?\s*$/u,
      );
    const field =
      kind === 'fill' &&
      (explicitField?.[1] ||
        explicitField?.[2] ||
        source
          .slice(0, m.index)
          .match(
            /(标题|主题|关键词|关键字|筛选|搜索|查找内容|查找|描述|摘要|备注|正文|内容|名称|title|subject|keywords?|filter|search|find|description|summary|notes?|body|content|name)[」”"’]?\s*(?:输入框|文本框|框|栏|字段)?(?:中|内|里)?\s*$/iu,
          )?.[1]);
    if (!label) continue;
    if (kind === 'fill') named.push({ kind, label, index: m.index, ...(field ? { field } : {}) });
    else
      for (const name of controlList(source, m, label, m[2], target))
        named.push({ kind, label: name, index: m.index });
  }
  if (target === 'window') {
    named.push(...statusChecks(source));
    const scroll =
      /(?:列表|面板|树|区域)\s*[「“"]([^」”"\n]{1,80})[」”"]\s*(?:滚动|滚|滑动|翻|定位)?到(?:最)?(顶端|顶部|开头|底部|底端|末尾)/gu;
    for (const m of source.matchAll(scroll)) {
      if (!affirmative(countText, m.index)) continue;
      named.push({
        kind: /^(顶|开)/.test(m[2]) ? 'scrollTop' : 'scrollBottom',
        label: m[1].trim(),
        index: m.index,
      });
    }
    const items =
      /(选择|选中|展开|折叠|收起)\s*(?:列表项|列表中的|树节点|节点|目录项)\s*[「“"]([^」”"\n]{1,80})[」”"]/gu;
    for (const m of source.matchAll(items)) {
      if (!affirmative(countText, m.index)) continue;
      const kind = m[1] === '展开' ? 'openNode' : /^选/u.test(m[1]) ? 'item' : 'closeNode';
      named.push({ kind, label: m[2].trim(), index: m.index });
    }
    const combos =
      /(?:下拉框|下拉列表|组合框)\s*[「“"]([^」”"\n]{1,36})[」”"]\s*(?:中|里|内)?\s*(?:选择|选为|设为|切换为)\s*[「“"]([^」”"\n]{1,36})[」”"]/gu;
    for (const m of source.matchAll(combos)) {
      if (!affirmative(countText, m.index)) continue;
      named.push({ kind: 'combo', label: m[1].trim() + ' → ' + m[2].trim(), index: m.index });
    }
    const switches =
      /(取消勾选|取消选中|勾选|选中(?!了|的|哪|什么|列表项)|选择单选项|uncheck|check|select)\s*(?:复选框|单选项)?\s*(?:[「“"]([^」”"\n]+)[」”"]|([\p{L} ]{1,32})(?=[、。，,;；\n]|$))/giu;
    for (const m of source.matchAll(switches)) {
      if (!affirmative(countText, m.index)) continue;
      const kind = /^(?:取消|uncheck)/i.test(m[1])
        ? 'uncheck'
        : /^(?:选中|选择单选项|select)$/i.test(m[1])
          ? 'select'
          : 'check';
      for (const name of controlList(source, m, (m[2] || m[3]).trim(), m[2], target))
        named.push({ kind, label: name, index: m.index });
    }
  }
  if (target === 'browser') {
    named.push(...webInputs(source), ...pageActions(goal));
    const tabs = requestedTabs(goal);
    for (let i = 1; i < tabs.length; i++) {
      if (new URL(tabs[i]).href === new URL(tabs[0]).href) continue;
      named.push({ kind: 'page', label: '标签页 ' + (i + 1), index: goal.indexOf(tabs[i]) });
    }
  }
  const ordered = named.sort((a, b) => a.index - b.index).map(({ index: _index, ...entry }) => entry);
  if (target === 'window') {
    const freeFill =
      !ordered.some(r => r.kind === 'fill') &&
      [...countText.matchAll(/填写|填入|输入(?!框)|填|写|改成|设为|\b(?:fill|type|enter|write)\b/giu)].some(
        m => affirmative(countText, m.index),
      );
    return { named: ordered, window: { freeFill } };
  }
  // Do not expose extra links after a literal sequence, or when asked
  // to stay on this page. An explicit click budget remains independent.
  const here =
    /(?:只(?:能|要|需)?(?:读|看|浏览|总结)(?:取)?(?:此页|本页|这一页|当前页)|(?:不(?:许|要|用|得|必|需|能)?|禁止|无需|(?<![分识区个])别)(?:再)?(?:点|打开(?:其他|其它)|离开(?:本页|此页))|(?:do not|don't|never) (?:click|follow|leave)|only (?:read )?this page)/iu.test(
      countText,
    );
  if (here) return { max: ordered.filter(s => s.kind === 'click').length, named: ordered };
  return upper ? { max: clicks, named: ordered } : { clicks, named: ordered };
}
const normalize = s => s.replace(/\s+/gu, ' ').trim().toLowerCase();
const matchesField = (choice, step) =>
  !step.field || normalize(choice.label).replace(/\s*[:：]$/u, '') === normalize(step.field);
function isReceipt(row, expected) {
  if (expected.kind === 'fill')
    return row.kind === 'fill' && matchesField(row, expected) && expected.label === row.value;
  const kind = ['section', 'expand', 'follow'].includes(row.kind) ? 'click' : row.kind;
  return kind === expected.kind && normalize(row.label) === normalize(expected.label);
}
function remaining(plan, history) {
  let n = 0;
  const clicks = history.filter(row => ['follow', 'expand', 'section'].includes(row.kind)).length;
  for (const row of history)
    if (
      plan.named[n] &&
      (plan.named[n].surface === undefined || plan.named[n].surface === row.surface) &&
      isReceipt(row, plan.named[n])
    )
      n++;
  const literalDone =
    !plan.window &&
    plan.clicks === undefined &&
    n === plan.named.length &&
    plan.named.some(s => s.kind === 'click');
  return {
    clicks: plan.clicks === undefined ? undefined : plan.clicks - clicks,
    max: literalDone ? 0 : plan.max === undefined ? undefined : plan.max - clicks,
    named: plan.named.slice(n),
    ...(plan.window ? { window: plan.window } : {}),
  };
}

const explicit = new Set(['check', 'uncheck', 'select', 'siteSearch', 'find', 'scroll', 'history', 'page']);
function eligible(choice, checks) {
  const next = checks.named[0];
  if (checks.window) {
    if (next?.kind === 'wait') return false;
    if (choice.kind === 'fill')
      return checks.window.freeFill || (next?.kind === 'fill' && matchesField(choice, next));
    return !!next && isReceipt(choice, next);
  }
  if (choice.kind === 'backtrack') return !next && checks.clicks === undefined && checks.max !== 0;
  if (explicit.has(choice.kind) || explicit.has(next?.kind)) return !!next && isReceipt(choice, next);
  if (checks.clicks <= 0 || checks.max <= 0) return false;
  if (!next) return true;
  if (isReceipt(choice, next)) return true;
  if (checks.named.slice(1).some(step => isReceipt(choice, step))) return false;
  return checks.clicks > checks.named.length && choice.kind !== next.kind;
}

const description = {
  wait: '等待显示',
  write: '写入新记事本',
  fill: '填写',
  click: '点击',
  tab: '切换标签页',
  check: '勾选',
  uncheck: '取消勾选',
  select: '选中',
  section: '定位',
  expand: '展开',
  follow: '打开',
  siteSearch: '站内搜索',
  find: '页内查找',
  history: '浏览历史',
  backtrack: '选择',
  scroll: '滚动到',
  page: '切换到',
  item: '选择列表项',
  combo: '选择下拉项',
  scrollTop: '滚到顶部',
  scrollBottom: '滚到底部',
  openNode: '展开节点',
  closeNode: '折叠节点',
};
function content(choice, plan, goal) {
  const { kind } = choice;
  ensure(Object.hasOwn(description, kind), '窗口操作不在许可范围内。');
  if (kind === 'backtrack') ensure(exploreSite(goal), '本次没有确认自主查找。');
  if (kind === 'find' || kind === 'siteSearch')
    ensure(
      webInputs(goal).some(i => i.kind === kind && i.label === choice.label),
      '查找词没有明确的用户授权。',
    );
  if (kind === 'click' || kind === 'tab')
    ensure(goal.toLowerCase().includes(choice.label.toLowerCase()), '请在目标中明确指定按钮或标签名称。');
  if (kind !== 'fill' && kind !== 'write') {
    ensure(plan.value === '', '本次控件不能接收文字。');
    return '';
  }
  const value = text(plan.value, kind === 'write' ? 1800 : 240, '输入内容').replaceAll('\r\n', '\n');
  ensure(
    !prohibited(value) && !/[\u0000-\u0009\u000b-\u001f\u007f\u202a-\u202e\u2066-\u2069]/u.test(value),
    '输入可能含敏感内容或控制字符，已停止。',
  );
  if (kind === 'fill')
    ensure(!value.includes('\n') && goal.includes(value), '普通窗口只能填写已确认目标中的单行原文。');
  return value;
}

export const namedControls = new Set([
  'click',
  'fill',
  'combo',
  'check',
  'uncheck',
  'select',
  'item',
  'openNode',
  'closeNode',
  'tab',
  'scrollTop',
  'scrollBottom',
]);
export { prohibited, description, eligible, readbackPlan, remaining, content };
