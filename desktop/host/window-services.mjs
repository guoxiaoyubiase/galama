// The shared host holds a narrow per-window capability, not a generic
// ZCode transport. Background jobs re-check the online project identity.
import { portChannel } from '../shared/channel.mjs';
import { ensure, InputError } from '../shared/spec.mjs';
export function windowServices(methods = {}) {
  const windows = new Map();
  const pending = 'ZCode 项目服务还未就绪，请稍后重试。';
  function attach(id, port) {
    windows.get(id)?.dispose();
    const client = portChannel(port, methods, () => {
      if (windows.get(id) === client) windows.delete(id);
    });
    windows.set(id, client);
  }
  function list(client, signal) {
    const time = AbortSignal.timeout(10000);
    return client.call('catalog', null, signal ? AbortSignal.any([signal, time]) : time);
  }
  async function catalog(id) {
    const client = windows.get(id);
    ensure(client, pending);
    return list(client);
  }
  async function snapshot(root, signal, only) {
    for (const client of windows.values()) {
      const items = await list(client, signal).catch(() => []);
      signal?.throwIfAborted();
      if (!items.some(p => p.online && p.root === root)) continue;
      const time = AbortSignal.timeout(only ? 15000 : 120000);
      return client.call('snapshot', { root, only }, signal ? AbortSignal.any([signal, time]) : time);
    }
    throw new InputError('远程项目不在线，请先在 ZCode 中连接。');
  }
  async function skills(id, data) {
    const client = windows.get(id);
    ensure(client, pending);
    return client.call('skills', data, AbortSignal.timeout(15000));
  }
  return {
    attach,
    catalog,
    sessions(id, input, signal) {
      // Only receipt tracking may move to another local window after restart.
      const host = id == null && input.op === 'progress' ? windows.values().next().value : windows.get(id);
      ensure(host, pending);
      const timeout = AbortSignal.timeout(input.requestId ? 45000 : 15000);
      return host.call('sessions', input, signal ? AbortSignal.any([signal, timeout]) : timeout);
    },
    snapshot,
    skills,
    close() {
      for (const c of windows.values()) c.dispose();
      windows.clear();
    },
  };
}
