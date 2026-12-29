// Only projections of native ZCode services cross the window boundary.
// Keep command file paths, tool configuration, credentials and OAuth URLs here.
import { digest, sensitive } from '../shared/content.mjs';
import { ensure } from '../shared/spec.mjs';
import { remoteProject } from '../shared/scope.mjs';

function label(s, length = 128) {
  if (typeof s !== 'string' || sensitive(s)) return '';
  return s
    .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu, ' ')
    .trim()
    .slice(0, length);
}

export async function commands(get, roots, name) {
  const found = new Map();
  const local = roots.filter(p => !remoteProject(p));
  for (const workspacePath of local.length ? local : [undefined]) {
    const { commands: list } = await get().list({ workspacePath, agentSource: 'zcodeAgent' });
    for (const c of list) {
      if (
        !c.enabled ||
        (c.source === 'plugin' && !c.pluginEnabled) ||
        !['user', 'plugin'].includes(c.source) ||
        (c.scope === 'project' && !workspacePath) ||
        !/^\/[\p{L}\d][\p{L}\d._:/-]{0,90}$/u.test(c.name) ||
        /^\/new-(?:bunny|galama)$/.test(c.name) ||
        (name && name !== c.name) ||
        !c.prompt?.trim() ||
        c.prompt.length > 14000 ||
        sensitive(c.prompt) ||
        sensitive(c.name)
      )
        continue;
      const id = digest(JSON.stringify([c.id, c.filePath, c.prompt]));
      found.set(id, {
        name: c.name,
        scope: c.source === 'plugin' ? '插件' : c.scope === 'project' ? '项目' : '用户',
        description: label(c.description, 200),
        hint: label(c.argumentHint),
        body: name ? c.prompt.trim() : undefined,
      });
    }
  }
  return [...found.values()];
}
function path(p) {
  const roots = p.local?.roots || [];
  const root = (roots.find(r => r.isPrimary) || roots[0])?.rootPath;
  ensure(root && !remoteProject(root), '请选一个本机 ZCode 项目。');
  return root;
}
export async function mcpStatuses(get, p) {
  const workspacePath = path(p);
  const { statuses } = await get().listMcpServerStatuses({ workspacePath, mode: 'status' });
  return Object.entries(statuses).flatMap(([name, m]) => {
    if (!/^[\p{L}\d][\p{L}\d_.:/-]{0,119}$/u.test(name) || !label(name)) return [];
    const status = m.workspaceTrust?.trusted === false ? 'untrusted' : m.status;
    // "status" is observational. The native task may start a configured,
    // trusted server only after the user reviews the exact request.
    const ready =
      (status === 'connected' && m.toolCount > 0) ||
      (status === 'disconnected' &&
        !name.startsWith('plugin:') &&
        m.workspaceTrust?.configuredEnabled !== false);
    const stamp = digest(
      JSON.stringify([
        workspacePath,
        name,
        status,
        m.transport,
        m.toolCount,
        m.workspaceTrust?.declarationDigest,
      ]),
    );
    return [{ name, status, ready, stamp, count: m.toolCount, transport: m.transport }];
  });
}
// The owner selects one already-installed plugin. The active project must
// still expose the same declaration and state. Installation and workspace
// trust are always managed by ZCode itself.
function extensionStamp(root, x) {
  if (
    !x.id ||
    !x.rootPath ||
    !label(x.name) ||
    !label(x.marketplace) ||
    x.packageStatus === 'missing' ||
    (x.workspaceTrust && x.workspaceTrust.state !== 'trusted') ||
    typeof x.enabled !== 'boolean'
  )
    return;
  return digest(
    JSON.stringify([
      root,
      x.id,
      x.marketplace,
      x.name,
      x.version,
      x.enabled,
      x.rootPath,
      x.enabledSource,
      x.rootSource,
      x.workspaceTrust?.declarationDigest,
      x.hookDetails,
      x.components,
      x.mcpServerNames,
    ]),
  );
}

export async function changeExtension(get, p, input, signal) {
  const workspacePath = path(p);
  ensure(
    input.approved === true && input.requestId && typeof input.enabled === 'boolean' && input.toggle,
    '请在本机确认插件和项目。',
  );
  const service = get.plugins();
  const { plugins } = await service.listPlugins({ workspacePath });
  const selection = plugins.filter(x => extensionStamp(workspacePath, x) === input.toggle);
  const plugin = selection.length === 1 && selection[0];
  ensure(plugin && plugin.enabled !== input.enabled, '插件或授权状态已变化，请刷新后重新核对。');
  signal.throwIfAborted();
  const result = await service.setPluginEnabled({
    workspacePath,
    scope: 'workspace',
    pluginId: plugin.id,
    enabled: input.enabled,
    operationId: input.requestId,
  });
  const after = await service.listPlugins({ workspacePath });
  const changed = after.plugins.find(x => x.id === plugin.id);
  ensure(
    result?.plugin?.id === plugin.id &&
      result.enabled === input.enabled &&
      changed?.enabled === input.enabled &&
      changed.rootPath === plugin.rootPath &&
      changed.version === plugin.version &&
      (!changed.workspaceTrust || changed.workspaceTrust.state === 'trusted'),
    'ZCode 尚未确认插件状态，请在插件市场核对。',
  );
  return { enabled: changed.enabled };
}
export async function inventory(get, p, market) {
  const workspacePath = path(p);
  if (market) {
    const { availablePlugins = [] } = await get
      .plugins()
      .getPluginsOverview({ workspacePath, configScope: 'user' });
    return {
      market: availablePlugins
        .map(x => ({
          name: label(x.name),
          market: label(x.marketplace),
          version: label(x.version),
          installed: x.installed,
          description: label(x.description, 240),
        }))
        .filter(x => x.name),
    };
  }
  const [mcp, plugins] = await Promise.allSettled([
    mcpStatuses(get.agent, p),
    get.plugins().listPlugins({ workspacePath }),
  ]);
  const items = (plugins.value?.plugins || [])
    .map(x => ({
      name: label(x.name),
      description: label(x.description, 240),
      enabled: x.enabled,
      toggle: extensionStamp(workspacePath, x),
      market: label(x.marketplace),
      version: label(x.version),
      skills: x.skillCount,
      servers: (x.mcpServerNames || []).map(n => label(n)).filter(Boolean),
    }))
    .filter(x => x.name);
  const browser = items.find(
    p => p.enabled && p.market === 'zcode-plugins-official' && p.name === 'browser-use',
  );
  return {
    browser: browser
      ? digest(JSON.stringify([workspacePath, browser.market, browser.name, browser.version]))
      : undefined,
    plugins: items,
    servers: mcp.value || [],
    offline: mcp.status === 'rejected',
    unavailable: plugins.status === 'rejected',
  };
}

export async function verifyMcp(get, project, requested) {
  const rows = await mcpStatuses(get.agent, project);
  ensure(
    rows.some(r => r.name === requested.name && r.ready && r.stamp === requested.stamp),
    'MCP 服务已断开或配置有变化，请重新选择。',
  );
}
