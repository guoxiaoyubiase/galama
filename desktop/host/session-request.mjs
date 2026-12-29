// Natural language can select a target or propose a change. It never grants
// permission. Only the user's own words go to the classifier. All catalog
// lookups, disambiguation, IDs and transcript previews stay on this machine.
import { ensure, text } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';
import { desktopAction } from './sessions.mjs';

const tagged = /^@zcode(?=$|\s|[，,。！？:：])/iu;
const browserRequest =
  /^(?:@browser-use\s+(?:动态网页|(?:ZCode\s*)?内置浏览器)|(?:@zcode\s+)?(?:请|帮我)?(?:使用|用|通过)\s*(?:ZCode\s*)?内置浏览器)\s*[，,：:]?\s*/iu;
const source =
  /左(?:侧|边|栏|面)|侧(?:栏|边栏)|原生|原(?:来|先)?(?:的)?(?:任务|会话)|刚才(?:的|那[个条])?(?:项目|会话|任务)|sidebar/iu;
const object = /项目|工程|会话|任务|对话|工作区|置顶|归档|派单|分支|project|session|task/iu;
// ZCode can also be the worker for ordinary project assignments. Require a
// catalog operation or direct reference before routing to the native picker.
const catalog =
  /ZCode\s*(?:[中里]?的|中|里)?\s*(?:所有|现有|正在运行的|已归档的)?(?:项目|工程|会话|任务|工作区|projects?\b|sessions?\b|tasks?\b)/iu;
const management =
  /置顶|归档|恢复任务|移到|重命名|改名|分支|追加|跟进|继续(?:执行)?(?:原|上次|之前|刚才|这个|该)?(?:任务|会话)|哪些|列出|查看|打开|接手|新建|添加|导入|停止|中断|暂停|取消|正在运行|进行中|进度|派单|\b(?:list|pin|rename|archive|interrupt)\b/iu;
export const nativeMention = input =>
  tagged.test(input) ||
  browserRequest.test(input) ||
  (!/^[@$]/.test(input) &&
    object.test(input) &&
    (source.test(input) || catalog.test(input) || (/\bZCode\b/i.test(input) && management.test(input))));

const actions = [
  'chat',
  'projects',
  'projectAdd',
  'projectName',
  'projectPin',
  'projectUnpin',
  'move',
  'list',
  'progress',
  'read',
  'create',
  'send',
  'watch',
  'interrupt',
  'rename',
  'pin',
  'unpin',
  'archive',
  'restore',
  'fork',
  'open',
];
const props = {
  action: { type: 'string', enum: actions },
  project: { type: 'string' },
  query: { type: 'string' },
  content: { type: 'string' },
  selector: { type: 'string', enum: ['named', 'last', 'running', 'all'] },
  archived: { type: 'boolean' },
};
const instructions = [
  '解析用户对本机 ZCode 侧栏项目和原生任务的单一意图，绝不执行或确认操作。',
  '用户只想让 ZCode 作为执行器读取文件、处理多个项目、做开发、搜索或汇总交付时，用 chat，保留原管家调度。除非明确操作原生项目或任务本身，否则不查找任务。',
  '添加项目或把已有文件夹加入左侧用 projectAdd。它只展示文件夹选择入口。新建代码或项目内任务请用 create。',
  '重命名项目用 projectName，content 是新名称；置顶项目用 projectPin，取消项目置顶用 projectUnpin。不要与任务改名或置顶混用。',
  '移动现有任务到另一项目用 move，project 指目标项目，query 是任务名。若只想移动项目内的文件用 chat。',
  '“ZCode”是软件名，“左侧”是位置，都不是项目名。若说“名为《某某项目》的原任务”，query 填某某项目，project 留空。任务名本身可能包括“项目”。',
  '只讨论设计、开发功能、代码问题或普通管家交流用 chat。列项目 projects，列任务 list，进度 progress，查看内容 read，打开 open，新建任务 create，原会话追加 send，持续跟进 watch，停止正在执行的一轮 interrupt，分支 fork。rename/pin/unpin/archive/restore 是改名、置顶、取消置顶、归档、恢复。',
  'project 填原文里的项目名，query 填任务名或明确给出的任务编号后缀。不要包含引号、项目名或描述词，未给出则空字符串。绝不猜测名称。selector 只有明确指代刚才操作过的原任务时用 last，指定正在执行的用 running，列全部用 all，其他用 named。archived 只在查归档或恢复时为真。',
  'content 仅为准备发给目标的具体要求（create/send）或新名字（rename），逐字摘录连续原文，未提供则留空。不得增加指令。目标不明、多项修改、含有否定或仅询问能否操作时，用 list，不发起修改。',
].join('\n');
const simple =
  /^(?:请|帮我)?(?:看看|列(?:出|一下)|查看|显示|查查)?(?:我的|所有|全部)?(?:左侧|左边|侧栏|原生|zcode)?(?:的)?(?:项目|任务|项目和任务|项目列表|任务列表)?[?？。!！]*$/iu;
const empty = { project: '', query: '', content: '', selector: 'all', archived: false };
async function parse(luna, input, signal) {
  const words = input.replace(tagged, '').trim();
  if (
    /^(?:请|帮我)?(?:在|给)?(?:左侧|左边|ZCode|侧栏)?(?:添加|加入|新建|导入)(?:一个|个)?(?:本机|本地)?项目[。！!]?$/iu.test(
      words,
    )
  )
    return { ...empty, action: 'projectAdd' };
  const move =
    /^(?:(?:请|帮我)\s*)?(?:把|将)?(?:左侧|ZCode|原生)?(?:的)?(?:任务|会话)\s*[「『“《"]([^」』”》"\n]{1,180})[」』”》"]\s*(?:移到|移动到|转到|归入)\s*(?:项目)?\s*[「『“《"]([^」』”》"\n]{1,180})[」』”》"](?:项目)?[。！!]?$/iu.exec(
      words,
    );
  if (move && !sensitive(words))
    return { ...empty, selector: 'named', action: 'move', query: move[1], project: move[2] };
  const append =
    /^(?:请|帮我)?(?:给|向|让)\s*(?:(?:ZCode|左侧|左边|原生|的|名为|任务|会话)\s*)*[「『“《"]([^」』”》"\n]{1,180})[」』”》"](?:的)?(?:原生|原)?(?:任务|会话)?(?:补充要求|补充|追加|继续做|继续执行)\s*[：:]\s*([^]+)$/iu.exec(
      words,
    );
  if (append) return { ...empty, selector: 'named', action: 'send', query: append[1], content: append[2] };
  if (simple.test(words) || !luna.ready)
    return { ...empty, action: /项目/.test(words) && !/任务/.test(words) ? 'projects' : 'list' };
  const { output } = await luna.request(
    {
      instructions,
      input: words,
      text: {
        format: {
          type: 'json_schema',
          name: 'galama_zcode_request',
          strict: true,
          schema: {
            type: 'object',
            properties: props,
            required: Object.keys(props),
            additionalProperties: false,
          },
        },
      },
    },
    signal,
    3300,
  );
  const v = JSON.parse(output);
  ensure(actions.includes(v.action), '暂时无法识别操作，请从活动栏选择 ZCode 任务。');
  if (v.action === 'chat') return { ...empty, action: 'chat' };
  const part = (value, limit) => {
    const s = text(value, limit, '任务条件', true);
    return s && words.toLowerCase().includes(s.toLowerCase()) && !sensitive(s) ? s : '';
  };
  const project = part(v.project, 180),
    query = part(v.query, 180),
    content = part(v.content, 6000);
  if ((v.project && !project) || (v.query && !query)) return { ...empty, action: 'list' };
  if (!props.selector.enum.includes(v.selector)) return { ...empty, action: 'list' };
  return { ...v, project, query, content, archived: v.action === 'restore' || v.archived === true };
}

const status = { idle: '空闲', running: '执行中', needs_attention: '等待处理', unknown: '状态待更新' };
const normalize = s =>
  String(s || '')
    .toLowerCase()
    .replace(/\s+/g, '');
const match = (all, hint) => {
  const key = normalize(hint);
  if (!key) return all;
  const exact = all.filter(
    t => normalize(t.title) === key || (key.length >= 6 && normalize(t.id).endsWith(key)),
  );
  return exact.length ? exact : all.filter(t => normalize(t.title).includes(key));
};
const requestOps = {
  pin: 'pin',
  unpin: 'pin',
  archive: 'archive',
  restore: 'archive',
  interrupt: 'interrupt',
  rename: 'rename',
  watch: 'watch',
  send: 'send',
};
export async function routeSession(engine, thread, job, input, signal) {
  const { db } = engine,
    p = job.payload;
  const plan = p.reference?.native
    ? { action: 'send' }
    : browserRequest.test(input)
      ? { action: 'browser' }
      : await parse(engine.luna, input, signal);
  if (plan.action === 'chat' && !tagged.test(input)) return false;
  const verify = () => {
    signal.throwIfAborted();
    ensure(
      !engine.closed &&
        db.pref('current') === thread.id &&
        db.thread(thread.id).since < p.n &&
        db.job(job.id).rev === job.rev,
      '对话已变化，请重试。',
    );
  };
  const request = async (op, data = {}) => {
    verify();
    const result = await engine.device.sessions(p.windowId, { op, ...data }, signal);
    verify();
    return result;
  };
  const respond = (body, buttons = []) => {
    verify();
    db.finish(job, 'done', body, { nativeLinks: buttons, private: true, noMemory: true });
    return true;
  };
  const propose = async data => {
    verify();
    await desktopAction(engine, thread, { ...data, windowId: p.windowId }, { job, signal, verify });
    return true;
  };
  const { action, content, selector, archived } = plan;
  if (action === 'browser') {
    return respond('先选一个本机项目。浏览器在后台运行，实况和许可请求会显示在这里。', [
      {
        label: '选择浏览器任务项目',
        args: { mode: 'browser', prompt: text(input.replace(browserRequest, ''), 5600, '网页要求', true) },
      },
    ]);
  }
  if (p.reference?.native) {
    const j = db.job(p.reference.job);
    ensure(
      j.space === thread.id &&
        j.kind === 'session' &&
        j.payload.link &&
        !['waiting', 'archived'].includes(j.state),
      '原任务引用已失效。',
    );
    const summary = await request('summary', j.payload.link);
    return propose({ op: 'send', prompt: input, ...j.payload.link, stamp: summary.stamp });
  }
  const addProject = { label: '选择项目文件夹', args: { mode: 'addProject' } };
  if (action === 'projectAdd')
    return respond('选择一个本机文件夹，核对后会把它添加到 ZCode 左侧。', [addProject]);
  const projects = await request('projects');
  // An explicit quoted task name takes priority over a guessed project
  // label. A separately named project is always retained as a constraint.
  const quoted =
    /(?:任务|会话)(?:名为|叫做|叫|名称是)?\s*[「『“《"]([^」』”》"\n]{1,180})[」』”》"]|[「『“《"]([^」』”》"\n]{1,180})[」』”》"]\s*(?:的)?(?:原生|原)?(?:任务|会话)/u.exec(
      input.split(/[：:\n]/u, 1)[0],
    );
  if (quoted && action !== 'create' && action !== 'projects') {
    const key = quoted[1] || quoted[2];
    if (!plan.query || key.includes(plan.query)) plan.query = key;
    if (plan.project && key.includes(plan.project) && !input.replace(quoted[0], '').includes(plan.project))
      plan.project = '';
  }
  if (/^zcode$/i.test(plan.project) && !match(projects, plan.project).length && !/zcode\s*项目/iu.test(input))
    plan.project = '';
  const found = match(projects, plan.project);
  const project = plan.project && found.length === 1 ? found[0] : null;
  const where = {
    project: action === 'move' ? undefined : project?.id,
    archived,
    query: plan.query.slice(0, 120),
  };
  const all = { label: '查看全部原生任务', args: { archived } };
  const buttons = found.slice(0, 10).map(i => ({
    label: i.title + ' · ' + i.id.slice(-6),
    args: { project: i.id, archived, prompt: content },
  }));
  if (['projectName', 'projectPin', 'projectUnpin'].includes(action)) {
    if (!project || (action === 'projectName' && !content))
      return respond('请先选择要调整的项目。', [...buttons, all]);
    if ((action === 'projectPin' && project.pinned) || (action === 'projectUnpin' && !project.pinned))
      return respond('项目已经是所需状态。', buttons);
    return propose({
      op: action === 'projectName' ? 'projectName' : 'projectPin',
      title: content,
      project: project.id,
      projectStamp: project.stamp,
    });
  }
  if (action === 'move' && (!project || !plan.query))
    return respond('请写明原任务名和目标项目名，再核对归属。', [all]);
  if (action === 'projects' || (plan.project && !project) || action === 'create') {
    if (action === 'create' && project && content)
      return propose({ op: 'create', project: project.id, prompt: content });
    if (action === 'create' && project)
      return respond('在这个项目中填写任务要求，再核对派单。', [
        { label: project.title, args: { mode: 'create', project: project.id, title: project.title } },
      ]);
    return respond(
      !found.length
        ? plan.project
          ? '没有找到同名项目，请核对 ZCode 左侧项目名。'
          : 'ZCode 还没有本机项目。可以从已有文件夹添加。'
        : action === 'projects'
          ? '在 ZCode 找到 ' + found.length + ' 个本机项目。选择项目可查看任务。'
          : '请指定要操作的项目。',
      [...buttons, ...(!found.length ? [addProject] : []), all],
    );
  }
  let items = [],
    more = false;
  if (selector === 'last' && !plan.query && !project) {
    const row = db.get(
      "SELECT json_extract(j.payload,'$.link') AS link FROM jobs j JOIN messages m ON j.id=m.job WHERE j.kind='session' AND j.space=? AND j.state NOT IN ('waiting','stopped','archived') AND json_extract(j.payload,'$.link.origin') IS NOT NULL AND m.n>? ORDER BY j.ts DESC,j.rowid DESC LIMIT 1",
      thread.id,
      thread.since,
    );
    if (!row) return respond('这段对话还没有接手过原任务，请先选一条。', [all]);
    items = [await request('summary', JSON.parse(row.link))];
  } else {
    let cursor;
    for (let i = 0; i < 10; i++) {
      const page = await request('list', { project: where.project, archived, cursor });
      items.push(...page.items);
      cursor = page.cursor;
      if (!cursor || (!plan.query && selector !== 'running' && action === 'list')) break;
    }
    more = !!cursor;
    if (selector === 'running') items = items.filter(t => t.status === 'running');
    items = match(items, plan.query);
  }
  const links = items.slice(0, 8).map(t => ({
    label: [
      t.title,
      projects.find(x => x.id === t.project)?.title,
      status[t.status] || '状态待更新',
      t.id.slice(-6),
    ]
      .filter(Boolean)
      .join(' · '),
    args: { id: t.id, origin: t.origin, prompt: action === 'send' ? content : undefined },
  }));
  const choose = () => [
    ...links,
    { label: '查找或新建任务', args: { ...where, prompt: action === 'send' ? content : undefined } },
  ];
  if (!items.length) return respond('没有找到匹配的原生任务。请核对项目、名称或归档状态。', choose());
  if (
    items.length !== 1 ||
    more ||
    action === 'list' ||
    action === 'chat' ||
    (!plan.query && selector !== 'last' && selector !== 'running')
  ) {
    const title = Object.hasOwn(requestOps, action) ? '请先选定要操作的任务。' : '以下是匹配的 ZCode 任务。';
    return respond(
      title + (more || items.length > links.length ? '这里只显示前 ' + links.length + ' 条。' : ''),
      choose(),
    );
  }
  const target = { id: items[0].id, origin: items[0].origin };
  // A catalog row can lag behind live execution, in particular its execution ID.
  const t = await request('summary', target);
  if (
    t.title !== items[0].title ||
    !!t.archived !== !!items[0].archived ||
    (selector === 'running' && t.status !== 'running')
  )
    return respond('目标任务刚刚变化，请重新核对。', links);
  if (action === 'move') {
    if (t.project === project.id) return respond('任务已在目标项目中。', links);
    if (t.archived || t.status !== 'idle') return respond('请先选择已空闲且未归档的任务。', links);
    return propose({
      ...target,
      stamp: t.stamp,
      op: 'move',
      project: project.id,
      projectStamp: project.stamp,
    });
  }
  if (action === 'read') {
    const recent = await request('messages', target);
    const preview = recent.messages
      .slice(-4)
      .map(
        m =>
          (m.role === 'user' ? '你' : 'ZCode') +
          '　' +
          m.text.slice(0, 650) +
          (m.text.length > 650 || m.truncated ? '…' : ''),
      )
      .join('\n\n');
    return respond(
      (preview || '原任务暂无文字。') + (recent.cursor ? '\n\n可从原任务继续读取。' : ''),
      links,
    );
  }
  if (action === 'open' || action === 'fork')
    return respond(
      action === 'open' ? '点这条任务，再选择「打开原任务」。' : '选择任务，在「查看原对话」里选择分支起点。',
      links,
    );
  if (action === 'progress')
    return respond(
      t.title + ' · ' + (status[t.status] || '状态待更新') + (t.archived ? ' · 已归档' : ''),
      links,
    );
  if (
    (action === 'pin' && t.pinned) ||
    (action === 'unpin' && !t.pinned) ||
    (action === 'archive' && t.archived) ||
    (action === 'restore' && !t.archived)
  )
    return respond('已经是所需状态，不用重复调整。', links);
  if (['send', 'rename'].includes(action) && !content)
    return respond('请在原任务详情里填写本次要提交的内容。', links);
  if (['interrupt', 'watch'].includes(action) && !['running', 'needs_attention'].includes(t.status))
    return respond('当前没有正在执行的这一轮。', links);
  if (Object.hasOwn(requestOps, action))
    return propose({ ...target, stamp: t.stamp, op: requestOps[action], prompt: content, title: content });
  return respond('请选择 ZCode 任务。', links);
}
