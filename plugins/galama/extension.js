// Adapted from ZCode v4.0.0's Jarvis host fixture (Apache-2.0).
// galama replaces the probe tools with a persistent coordinator and a work queue.
// See NOTICE.md for provenance and the scope of the adaptation.
import { readFile } from 'node:fs/promises';
import { watch } from 'node:fs';
import { Manager } from './lib/manager.js';
import { poses } from './lib/portraits.js';
import { busy } from './lib/ledger.js';
import { nextDelay } from './lib/activity.js';
import { safeError } from './lib/spec.js';

let active;

export async function activate(ctx) {
  const manager = new Manager(ctx);
  let startupError;
  try {
    await manager.init();
  } catch {
    startupError = '无法读取或保存小狐娘记录。已停止派发，请备份插件数据目录中的 galama.json 后检查文件及磁盘。';
    ctx.log.error('galama could not initialize its ledger. No work scheduled.');
  }

  let timer;
  let watchDir, panelTimer;
  let lastMonitor = Date.now();
  let nextRefresh = 0;

  function watchMonitor() {
    if (!manager.state?.settings.monitor || manager.closed) {
      watchDir?.close();
      watchDir = null;
      clearTimeout(panelTimer);
      return;
    }
    if (watchDir) return;
    try {
      watchDir = watch(manager.ledger.dir, { persistent: false }, (_, name) => {
        if (name !== 'panel-request.txt' || manager.closed) return;
        clearTimeout(panelTimer);
        panelTimer = setTimeout(() => manager.serial(() => manager.openPanelRequest()).catch(() => {}), 100);
      });
      watchDir.on('error', () => { watchDir?.close(); watchDir = null; });
    } catch { /* The scheduler also checks for requests. */ }
  }

  function schedule(delay) {
    if (manager.closed || startupError || manager.ledger.failure) return;
    clearTimeout(timer);
    timer = setTimeout(() => {
      manager.serial(async () => {
        if (manager.access !== 'ready' && manager.access !== 'denied' && Date.now() >= nextRefresh) {
          nextRefresh = Date.now() + 15_000;
          await manager.refresh();
        }
        await manager.openPanelRequest();
        await manager.tick();
        if (manager.state.settings.monitor && Date.now() - lastMonitor >= 15_000) {
          await manager.syncMonitor();
          lastMonitor = Date.now();
        }
      }).catch(() => {
        if (!manager.closed) ctx.log.warn('galama could not finish a scheduler tick.');
      }).finally(() => {
        const state = manager.state;
        const working = busy(state.brain) || busy(state.writer) || state.tasks.some(t => busy(t) || t.status === 'queued');
        schedule(nextDelay(state, working && manager.access === 'ready' ? 3000 : 8000, Date.now()));
      });
    }, delay);
    timer.unref?.();
  }

  function tool(description, properties, fn) {
    return {
      description, inputSchema: { type: 'object', properties },
      async run(input) {
        if (startupError) return { error: startupError };
        try { return await fn(input ?? {}); }
        catch (e) { return { error: safeError(e) }; }
      },
    };
  }

  const string = { type: 'string' };
  const instances = new Set();
  const home = 'ui://' + ctx.extension.id + '/home#';
  const stateUri = home + 'state';
  // The helper API exposes text resources. Serve only these four local files
  // and load each one on demand, keeping the initial view small.
  const portraits = Object.fromEntries(poses.map(name => [home + 'art-' + name, {
    mimeType: 'text/plain',
    read: () => readFile(new URL('./art/' + name + '.png', import.meta.url), 'base64'),
  }]));
  manager.onUpdate = () => {
    watchMonitor();
    for (const instance of instances) {
      try { instance.notify(stateUri); } catch { instances.delete(instance); }
    }
  };
  const view = ctx.views.register('home', {
    entry: './view.html',
    resources: {
      ...portraits,
      [stateUri]: { mimeType: 'text/plain', read: () => manager.ledger.stamp },
    },
    tools: {
      snapshot: tool('读取小狐娘面板', { topic: string, stamp: string },
        input => manager.snapshot(input)),
      detail: tool('读取单项任务', { id: string }, input => manager.detail(input.id)),
      change: tool('执行用户在小狐娘面板确认的操作', { action: string }, async input => {
        const result = await manager.serial(() => manager.change(input));
        schedule(10);
        return { ok: true, ...result };
      }),
    },
    onDidOpen(instance) {
      if (startupError) return;
      instances.add(instance);
      instance.onDidClose(() => instances.delete(instance));
      manager.refreshModels();
      manager.serial(() => manager.refresh()).catch(() => {});
      schedule(50);
    },
  });

  active = {
    async dispose() {
      manager.closed = true;
      watchMonitor();
      instances.clear();
      clearTimeout(timer);
      view.dispose();
      await manager.pending;
      await manager.computer.dispose();
    },
  };
  if (!startupError) {
    watchMonitor();
    manager.refreshModels();
    schedule(30);
  }
}

export async function deactivate() {
  await active?.dispose();
  active = undefined;
}
