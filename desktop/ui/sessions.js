import { act, bridge } from './bridge.js';
import {
  actions,
  btn,
  element,
  field,
  para,
  row,
  rule,
  section,
  dateStamp,
  safely,
  svg,
  toast,
} from './dom.js';

const states = { running: '执行中', idle: '空闲', needs_attention: '需要处理', unknown: '等待状态' };
const pick = (name, choices, value) => {
  const select = element('select', 'sessionPicker');
  select.setAttribute('aria-label', name);
  for (const item of choices) select.append(new Option(item.title, item.id));
  select.value = value || '';
  return select;
};

export async function sessionDialog(ui, p, add) {
  const space = ui.sid(),
    args = p.args;
  const run = (op, more = {}) => act('sessions', { space, op, ...more });
  const change = async (op, data) => {
    if (changing) return;
    changing = true;
    try {
      const result = await run(op, data);
      if (op === 'projectAdd' && result === null) return;
      ui.closePanel();
      if (!ui.wide.matches) ui.hideRail();
      await ui.refresh();
      ui.end();
      if (op === 'watch' && data.pending && result && space === ui.sid())
        await ui.openPanel('detail', { id: result });
    } finally {
      changing = false;
    }
  };
  let changing = false;
  if (args.mode === 'question') {
    const ref = { job: args.job, rev: args.rev };
    const { stamp, questions } = await run('prompt', ref);
    const choices = questions.map(() => new Set());
    const submit = btn(
      '把回答发给原任务',
      'reply',
      async () => {
        if (changing) return;
        changing = submit.disabled = true;
        try {
          await run('answer', { ...ref, stamp, answers: choices.map(s => Array.from(s)), confirm: true });
          ui.closePanel();
          await ui.refresh();
          toast('已提交回答。');
        } finally {
          changing = submit.disabled = false;
        }
      },
      'primary',
    );
    submit.disabled = true;
    add(para(args.title));
    questions.forEach(({ question, options, multi }, index) => {
      add(section(question + (multi ? ' · 可多选' : '')));
      const group = element('div', 'nativeChoices');
      const chosen = choices[index];
      function refreshChoices() {
        Array.from(group.children).forEach((entry, n) =>
          entry.setAttribute('aria-pressed', String(chosen.has(n))),
        );
        submit.disabled = changing || choices.some(s => !s.size);
      }
      options.forEach((option, n) => {
        const entry = row('check', option.label, option.description, () => {
          if (changing) return;
          if (!multi) chosen.clear();
          if (chosen.has(n)) chosen.delete(n);
          else chosen.add(n);
          refreshChoices();
        });
        entry.setAttribute('aria-pressed', 'false');
        group.append(entry);
      });
      add(group);
    });
    add(actions(btn('暂不回答', null, ui.closePanel, 'flat'), submit));
    return '回答原任务';
  }
  const register = btn('添加本机项目', 'folder', () => change('projectAdd'));
  if (args.mode === 'browser') {
    const projects = await run('projects');
    add(
      para(
        '使用 ZCode 的 Browser Use 插件。选择项目后，再核对网址和操作。小狐娘只显示这次任务新开的指定页面。',
      ),
    );
    for (const project of projects) {
      const target = { project: project.id, projectStamp: project.stamp };
      add(
        row('folder', project.title, project.id.slice(-8), async () => {
          const { browser } = await run('extensions', target);
          if (!browser) return toast('请先在 ZCode 插件市场启用官方 Browser Use。');
          ui.openPanel('sessions', {
            ...target,
            mode: 'create',
            title: project.title,
            browser,
            prompt: args.prompt,
          });
        }),
      );
    }
    add(actions(register, btn('插件市场', 'code', bridge.market, 'flat')));
    return 'ZCode 内置浏览器';
  }
  if (args.mode === 'addProject') {
    add(para('选择已有的本机文件夹。核对目录并确认后，将在左侧项目列表中显示。'), actions(register));
    return '添加 ZCode 项目';
  }
  if (args.mode === 'project') {
    const project = (await run('projects')).find(x => x.id === args.project);
    if (!project) {
      add(para('原项目已变化，请重新选择。'));
      return '项目设置';
    }
    const ref = { project: project.id, projectStamp: project.stamp };
    const title = field(project.title, '新项目名', 100);
    add(
      para(
        [project.folders + ' 个目录', project.pinned ? '已置顶' : '', project.id.slice(-8)]
          .filter(Boolean)
          .join(' · '),
      ),
      actions(
        btn(project.pinned ? '取消项目置顶' : '置顶项目', 'pin', () => change('projectPin', ref)),
        btn('关联到小狐娘', 'folder', () => ui.openPanel('catalog', { project: project.id })),
      ),
      rule(),
      section('重命名项目'),
      title,
      actions(
        btn('核对项目名', 'right', () => change('projectName', { ...ref, title: title.value }), 'primary'),
      ),
    );
    return project.title;
  }
  const target = args.id ? { id: args.id, origin: args.origin } : null;
  if (args.mode === 'create' || args.mode === 'send') {
    const models = await run('models');
    const model = pick(
      '原生任务模型',
      [
        { id: '', title: args.mode === 'create' ? 'ZCode 默认模型' : '沿用原任务模型' },
        ...models.map(m => ({ id: m.id, title: m.provider + ' / ' + m.title })),
      ],
      args.model,
    );
    const body = field(args.prompt || '', '要发给 ZCode 的内容', 6000, 'textarea');
    body.rows = 6;
    let setup;
    if (ui.state.modelReady && !models.some(m => m.id.startsWith('galama-openai/'))) {
      const worker = ui.state.settings.workerModel;
      const connect = btn('确认接入', 'plus', async () => {
        connect.disabled = true;
        try {
          const id = await run('registerModel', { confirm: true, model: worker });
          model.add(new Option('小狐娘 · OpenAI / ' + worker, id));
          model.value = id;
          setup.remove();
          model.focus();
          toast('已在 ZCode 中添加并选中 ' + worker + '。尚未派单。');
        } finally {
          connect.disabled = false;
        }
      });
      setup = element(
        'details',
        'modelSetup',
        element('summary', '', '在 ZCode 中接入小狐娘的模型'),
        para(
          '将 ' +
            worker +
            ' 添加到 ZCode 个人模型列表，其他项目也可选用。只保存环境变量名 OPENAI_API_KEY。使用时由本机 ZCode 调用 OpenAI 官方接口，会产生模型费用。',
        ),
        para('不替换已有提供商。可在 ZCode 模型设置中移除。'),
        actions(connect),
      );
    }
    if (args.browser)
      add(para('请写明网址和操作。ZCode 内置浏览器的画面与许可请求会回到这段对话。登录或提交时由你接手。'));
    if (args.mcp)
      add(para('ZCode 可按项目配置启动或连接 MCP 服务「' + args.mcp.name + '」。请核对下方项目和授权范围。'));
    const dest = args.mode === 'create' ? '新建原生任务' : '补充到原任务';
    add(
      section(args.title),
      body,
      model,
      setup,
      para('只发送这里的文字。原生任务可使用 ZCode 中已有的项目和工具权限。小狐娘的聊天和记忆保留在本地。'),
      actions(
        btn(
          '核对派单',
          'right',
          () =>
            change(args.mode, {
              ...target,
              stamp: args.stamp,
              project: args.project,
              projectStamp: args.projectStamp,
              mcp: args.mcp,
              browser: args.browser,
              prompt: body.value,
              model: model.value,
            }),
          'primary',
        ),
      ),
    );
    return dest;
  }
  if (target) {
    const current = await run('summary', target);
    const data = { ...target, stamp: current.stamp };
    const can = name => current.actions.includes(name);
    const status = [
      current.archived ? '已归档' : states[current.status],
      current.pinned ? '已置顶' : '',
      dateStamp(current.updatedAt),
      current.id.slice(-8),
    ]
      .filter(Boolean)
      .join(' · ');
    const buttons = [];
    if (can('sendToSession') && !current.archived)
      buttons.push(
        btn(
          '补充要求',
          'send',
          () =>
            ui.openPanel('sessions', { ...data, mode: 'send', title: current.title, prompt: args.prompt }),
          'primary',
        ),
      );
    if (can('openSession'))
      buttons.push(
        btn('打开原任务', 'right', async () => {
          await run('open', target);
          ui.closePanel();
        }),
      );
    if (['running', 'needs_attention'].includes(current.status) && !current.archived) {
      const pending = current.status === 'needs_attention';
      buttons.push(
        btn(
          pending ? '跟进并处理' : '跟进状态',
          'bell',
          () => change('watch', { ...data, pending }),
          pending ? 'primary' : 'pill',
        ),
      );
    }
    if (can('interruptSession') && current.executionId)
      buttons.push(btn('停止本轮', 'stop', () => change('interrupt', data), 'danger'));
    add(para(status), actions(...buttons), rule());
    const log = element('div', 'sessionLog');
    let cursor;
    const more = btn('继续读取', 'down', async () => {
      more.disabled = true;
      try {
        const page = await run('messages', { ...target, cursor });
        for (const m of page.messages) {
          const from = m.role === 'user' ? '用户' : 'ZCode';
          const item = element(
            'div',
            'taskMessage',
            section(from),
            para(m.text + (m.truncated ? '\n…请在原任务中查看全文。' : ''), 'ink'),
          );
          if (can('forkSession') && m.role === 'assistant')
            item.append(btn('从此处分支', 'reply', () => change('fork', { ...data, atMessage: m.id })));
          log.append(item);
        }
        cursor = page.cursor;
        more.hidden = !cursor;
        if (!log.children.length && !cursor) log.append(para('暂无可显示的文字消息。'));
      } finally {
        more.disabled = false;
      }
    });
    const show = btn('查看原对话', 'chat', () => {
      show.hidden = true;
      more.hidden = false;
      more.click();
    });
    more.hidden = true;
    const tools = [];
    if (current.status === 'idle' && !current.archived) {
      const destinations = (await run('projects')).filter(x => x.id !== current.project);
      if (destinations.length)
        tools.push(
          btn('移动到项目', 'folder', () => {
            const box = pick('目标项目', destinations, destinations[0].id);
            edits.replaceChildren(
              box,
              para('目标项目需要已包含此工作目录。移动只会调整任务归属。'),
              actions(
                btn('核对移动', 'right', () =>
                  change('move', {
                    ...data,
                    project: box.value,
                    projectStamp: destinations.find(x => x.id === box.value)?.stamp,
                  }),
                ),
              ),
            );
          }),
        );
    }
    if (can('renameSession'))
      tools.push(
        btn('重命名', 'edit', () => {
          const title = field(current.title, '新任务名', 100);
          edits.replaceChildren(
            title,
            actions(btn('核对名称', 'right', () => change('rename', { ...data, title: title.value }))),
          );
          title.focus();
          title.select();
        }),
      );
    if (can('setSessionPinned'))
      tools.push(btn(current.pinned ? '取消置顶' : '置顶', 'pin', () => change('pin', data)));
    if (can('setSessionArchived'))
      tools.push(btn(current.archived ? '恢复任务' : '归档', 'box', () => change('archive', data)));
    const edits = element('div');
    add(
      actions(
        show,
        btn('刷新状态', 'rotate', () => ui.renderPanel(p)),
      ),
      log,
      more,
      actions(...tools),
      edits,
    );
    return current.title;
  }
  const projects = await run('projects');
  const project = pick('选择 ZCode 项目', [{ id: '', title: '全部本机项目' }, ...projects], args.project);
  const search = field(args.query, '搜索任务名称', 120);
  const rows = element('div', 'sessionResults');
  const manage = btn('项目设置', 'settings', () =>
    ui.openPanel('sessions', { mode: 'project', project: project.value }),
  );
  const create = btn(
    '新建原生任务',
    'plus',
    () => {
      const item = projects.find(i => i.id === project.value);
      if (!item) return toast('请先选择一个 ZCode 项目。');
      return ui.openPanel('sessions', {
        mode: 'create',
        title: item.title,
        project: item.id,
        projectStamp: item.stamp,
        prompt: args.prompt,
      });
    },
    'primary',
  );
  const archive = btn('已归档', null, () => {
    args.archived = !args.archived;
    return load();
  });
  let generation = 0,
    cursor;
  const more = btn('查看更多任务', 'down', () => load(true));
  async function load(next = false) {
    const turn = ++generation;
    args.project = project.value;
    manage.hidden = !project.value;
    create.disabled = !project.value;
    create.title = project.value ? '在所选项目中创建任务' : '请先选择 ZCode 项目';
    args.query = search.value;
    archive.setAttribute('aria-pressed', String(!!args.archived));
    archive.classList.toggle('primary', !!args.archived);
    more.hidden = true;
    if (!next) rows.replaceChildren(para('正在读取任务…'));
    try {
      const data = await run('list', {
        project: project.value,
        query: search.value,
        archived: args.archived,
        cursor: next ? cursor : undefined,
      });
      if (turn !== generation) return;
      if (!next) rows.replaceChildren();
      for (const t of data.items) {
        const projectName = projects.find(i => i.id === t.project)?.title;
        const meta = [
          t.pinned ? '置顶' : '',
          projectName,
          states[t.status],
          dateStamp(t.updatedAt),
          t.id.slice(-6),
        ]
          .filter(Boolean)
          .join(' · ');
        const link = row(
          'chat',
          t.title,
          meta,
          () => ui.openPanel('sessions', { id: t.id, origin: t.origin, prompt: args.prompt }),
          'chat',
          svg('right'),
        );
        link.classList.add('nativeTask');
        rows.append(link);
      }
      cursor = data.cursor;
      more.hidden = !cursor;
      if (!rows.children.length)
        rows.append(para(args.archived ? '没有匹配的归档任务。' : '这里还没有任务。可选择一个项目新建。'));
    } catch (e) {
      if (turn === generation) rows.replaceChildren(para(e.message));
    }
  }
  project.onchange = safely(() => load());
  search.onkeydown = safely(e => {
    if (e.key === 'Enter' && !e.isComposing) return load();
  });
  add(
    project,
    search,
    actions(
      btn('查找', 'search', () => load()),
      archive,
      register,
      manage,
      create,
    ),
    rows,
    more,
  );
  await load();
  return 'ZCode 任务';
}
