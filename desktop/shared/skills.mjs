// Match ZCode's enabled SKILL.md catalogue. A skill supplies text for
// one request. It cannot register commands, grant permissions or start tools.
import { digest, sensitive } from './content.mjs';
import { ensure } from './spec.mjs';
import { remoteProject } from './scope.mjs';
const valid = /^[a-z][a-z0-9]*(?:-[a-z0-9]+)*$/;
const builtins = [
  {
    name: 'computer-use',
    description: '确认指定窗口后查看操作实况，随时暂停、改口或停止。',
    scope: '内置',
  },
  { name: 'browser-use', description: '在隔离浏览器查看公开网页的阅读和操作实况。', scope: '内置' },
];
export function serviceSkills(get, fallback) {
  return async ({ roots, name }) => {
    const items = new Map();
    const service = get();
    const local = roots.filter(p => !remoteProject(p));
    for (const workspacePath of local.length ? local : [fallback]) {
      const { skills } = await service.list({ workspacePath, provider: 'glm' });
      for (const item of skills) {
        if (
          !item.enabled ||
          !valid.test(item.name) ||
          item.name.length > 64 ||
          (name && name !== item.name) ||
          builtins.some(b => b.name === item.name) ||
          (item.scope === 'workspace' && !local.length)
        )
          continue;
        const scope = { plugin: '插件', workspace: '项目', user: '用户' }[item.scope];
        if (
          !scope ||
          !item.body?.trim() ||
          item.body.length > 14000 ||
          sensitive(item.body) ||
          sensitive(item.description)
        )
          continue;
        const id = digest(JSON.stringify([item.id, item.path, item.body]));
        items.set(id, {
          name: item.name,
          scope,
          description: String(item.description || '').slice(0, 200),
          body: name ? item.body.trim() : undefined,
        });
      }
    }
    return [...items.values()];
  };
}
export function skillName(goal) {
  return (
    /^[@$]([a-z][a-z0-9-]{0,63})(?=\s|$)/.exec(goal)?.[1] ||
    /^(\/[\p{L}\d][\p{L}\d._:/-]{0,90})(?=\s|$)/u.exec(goal)?.[1]
  );
}
export async function listSkills(device, windowId, roots, name) {
  const builtin = builtins.find(item => item.name === name);
  if (builtin) return builtin;
  const command = name?.startsWith('/');
  const found = await device.skills(windowId, { roots, name, ...(command ? { commands: true } : {}) });
  if (!name) return builtins.concat(found);
  const items = found.filter(item => item.name === name);
  if (command) {
    ensure(
      items.length === 1,
      items.length
        ? '有同名命令，请先选定一个项目。'
        : '未找到已启用的 ZCode 文字命令。请从「命令与扩展」选择。',
    );
    return { ...items[0], command: true };
  }
  ensure(
    items.length === 1,
    items.length ? '有同名技能，请在事项中选定一个项目。' : '没有这个已启用的文本技能，请在 ZCode 中检查。',
  );
  return items[0];
}
