import { act, bridge } from './bridge.js';
import { $, row, section, para, element, btn, actions, rule, safely } from './dom.js';

const first = { name: '/new-galama', description: '从新一段上下文开始', scope: '小狐娘' };
const load = async space => [first, ...(await act('commands', { space }))];
function option(c, use) {
  return row('code', c.name, [c.scope, c.description, c.hint].filter(Boolean).join(' · '), () => use(c.name));
}

export function completion(area, ui) {
  const box = $('completion');
  let opened,
    generation = 0,
    inside = -1;
  function close() {
    ++generation;
    opened = null;
    box.hidden = true;
    box.replaceChildren();
    area.removeAttribute('aria-activedescendant');
  }
  function mark(i) {
    inside = i;
    [...box.children].forEach((c, j) => c.classList.toggle('chosen', j === i));
    const now = box.children[i];
    if (now) {
      area.setAttribute('aria-activedescendant', now.id);
      now.scrollIntoView({ block: 'nearest' });
    }
  }
  async function show() {
    const space = ui.sid(),
      text = area.value;
    if (!/^\/\S*$/.test(text) || ui.state?.control || ui.panel) return close();
    const id = ++generation;
    opened ||= load(space).catch(() => [first]);
    const items = await opened;
    if (id !== generation || space !== ui.sid() || text !== area.value || document.activeElement !== area)
      return;
    box.replaceChildren();
    for (const c of items.filter(c => c.name.toLowerCase().startsWith(text.toLowerCase())).slice(0, 12)) {
      const view = option(c, ui.useSkill);
      view.id = 'command' + box.children.length;
      view.tabIndex = -1;
      view.onmousedown = e => e.preventDefault();
      box.append(view);
    }
    box.hidden = !box.children.length;
    area.removeAttribute('aria-activedescendant');
    inside = -1;
  }
  function keyboard(e) {
    if (box.hidden || ui.state?.control || e.shiftKey || e.ctrlKey || e.altKey) return false;
    const count = box.children.length;
    if (e.key === 'Escape') close();
    else if (e.key === 'ArrowDown') mark((inside + 1) % count);
    else if (e.key === 'ArrowUp') mark(inside < 0 ? count - 1 : (inside + count - 1) % count);
    else if (e.key === 'Tab' || (e.key === 'Enter' && (inside >= 0 || area.value === '/')))
      box.children[Math.max(0, inside)]?.click();
    else return false;
    e.preventDefault();
    return true;
  }
  area.addEventListener('blur', close);
  return { show: safely(show), close, keyboard };
}
const statuses = {
  connected: '已连接',
  disabled: '已停用',
  connecting: '连接中',
  failed: '连接失败',
  untrusted: '待信任',
  disconnected: '未连接',
};
export async function extensions(ui, args, add) {
  const space = ui.sid();
  const open = opts => () => ui.openPanel('extensions', opts);
  const request = (op, more = {}) => act('sessions', { space, op, ...more });
  if (!args.project) {
    add(section('斜杠命令'), para('输入 / 选择命令。ZCode 文字命令仅作本次请求的参考，不执行命令里的脚本。'));
    for (const cmd of await load(space)) add(option(cmd, ui.useSkill));
    add(rule(), section('项目插件与 MCP'));
    const projects = await request('projects');
    if (!projects.length) add(para('在 ZCode 中打开一个本机项目后，就可以查看它的扩展。'));
    for (const project of projects)
      add(row('folder', project.title, '查看插件与工具连接', open({ project: project.id })));
    return '命令与扩展';
  }
  const project = (await request('projects')).find(p => p.id === args.project);
  if (!project) {
    add(para('项目已变化，请返回重新选择。'));
    return '命令与扩展';
  }
  const target = { project: project.id, projectStamp: project.stamp };
  const data = await request('extensions', { ...target, market: args.market });
  add(
    section(project.title),
    actions(
      btn('刷新', 'rotate', open(args)),
      btn(
        args.market ? '回到已安装' : '浏览插件市场',
        'code',
        open({ project: project.id, market: !args.market }),
      ),
    ),
  );
  if (args.market) {
    add(row('code', '在 ZCode 管理插件', '打开桌面端插件市场，安装、启用和授权', bridge.market));
    const search = fieldSearch(add);
    const content = element('div');
    add(content);
    search.oninput = () => {
      const query = search.value.trim().toLowerCase();
      const list = data.market.filter(x =>
        (x.name + ' ' + x.description + ' ' + x.market).toLowerCase().includes(query),
      );
      content.replaceChildren(para(list.length + ' 个插件'));
      let i = 0;
      function more() {
        for (const item of list.slice(i, i + 25))
          content.append(
            section(item.name + (item.installed ? ' · 已安装' : '')),
            para([item.market, item.version, item.description].filter(Boolean).join(' · ')),
          );
        i += 25;
        if (i < list.length) {
          const next = btn('查看更多', 'down', () => {
            next.remove();
            more();
          });
          content.append(next);
        }
      }
      more();
    };
    search.oninput();
    return '插件市场';
  }
  if (data.browser)
    add(
      row('link', 'ZCode 内置浏览器', '新建原生任务，操作动态网页与本地应用', () =>
        ui.openPanel('sessions', {
          ...target,
          title: project.title,
          mode: 'create',
          browser: data.browser,
        }),
      ),
    );
  add(section('MCP 工具'));
  if (data.offline) add(para('暂时无法读取 MCP 状态。请在 ZCode 中检查服务后刷新。'));
  else if (!data.servers.length) add(para('该项目没有可见的 MCP 服务。可在 ZCode 中添加并启用。'));
  for (const s of data.servers) {
    const detail = [statuses[s.status] || '待核对', s.transport, s.count + ' 个工具'].join(' · ');
    if (s.ready)
      add(
        row(
          'code',
          s.name,
          detail + (s.status === 'disconnected' ? ' · 由任务按需连接' : ' · 新建任务'),
          () =>
            ui.openPanel('sessions', {
              ...target,
              title: project.title,
              mode: 'create',
              mcp: { name: s.name, stamp: s.stamp },
            }),
        ),
      );
    else add(section(s.name), para(detail));
  }
  add(rule(), section('已安装的插件'));
  if (data.unavailable) add(para('暂时无法读取插件列表。'));
  else if (!data.plugins.length) add(para('这个项目还没有插件。'));
  for (const p of data.plugins) {
    const action = p.enabled ? '停用' : '启用';
    const toggle =
      p.toggle &&
      btn(
        action,
        null,
        () =>
          ui.ask(
            action + '「' + p.name + '」？',
            [p.market, p.version].filter(Boolean).join(' · ') +
              '\n将修改「' +
              project.title +
              '」主目录的 ZCode 插件配置。' +
              (p.enabled
                ? '新任务将不再使用这个插件。'
                : '插件可能运行命令、加载工具或访问项目内容。请只启用你信任的插件。'),
            async () => {
              await request('pluginState', {
                ...target,
                toggle: p.toggle,
                enabled: !p.enabled,
                confirm: true,
              });
              await ui.back();
            },
            '确认' + action,
            !p.enabled,
          ),
        'flat',
      );
    if (toggle) toggle.setAttribute('aria-label', action + ' ' + p.name);
    const heading = element(
      'div',
      'pluginHeading',
      section(p.name + ' · ' + (p.enabled ? '已启用' : '已停用')),
    );
    if (toggle) heading.append(toggle);
    add(
      heading,
      para(
        [p.market, p.version, p.skills && p.skills + ' 个技能', p.servers.join('、'), p.description]
          .filter(Boolean)
          .join(' · '),
      ),
    );
  }
  add(btn('查看已启用技能', 'file', ui.showPanel('skills')));
  return '插件与 MCP';
}
function fieldSearch(add) {
  const search = element('input');
  search.type = 'search';
  search.placeholder = '搜索插件';
  search.setAttribute('aria-label', search.placeholder);
  add(search);
  return search;
}
