// A private Electron utility-process channel. Only the two bundled peers have
// an endpoint. No sockets, renderer-supplied method names or dynamic dispatch.
import { InputError, safeError } from './spec.mjs';
export function channel(post, methods, onEvent = () => {}) {
  const waiting = new Map(),
    active = new Map();
  let seq = 0,
    closed = false;
  const lost = () => new InputError('小狐娘运行时已关闭，未自动重发。');
  function send(message) {
    if (closed) return;
    try {
      post(message);
    } catch {
      dispose();
    }
  }
  function event(name, data) {
    send({ type: 'event', name, data });
  }
  function call(name, data, signal) {
    if (closed) return Promise.reject(lost());
    if (signal?.aborted) return Promise.reject(signal.reason);
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const cancel = () => {
        if (!waiting.delete(id)) return;
        send({ type: 'abort', id });
        reject(signal.reason);
      };
      signal?.addEventListener('abort', cancel, { once: true });
      waiting.set(id, { resolve, reject, clear: () => signal?.removeEventListener('abort', cancel) });
      send({ type: 'call', id, name, data });
    });
  }
  async function receive(message) {
    if (closed || !message) return;
    const { type, id, name, data } = message;
    if (type === 'event') {
      onEvent(name, data);
      return;
    }
    if (type === 'abort') {
      active.get(id)?.abort();
      return;
    }
    if (type === 'result') {
      const pending = waiting.get(id);
      if (!pending) return;
      waiting.delete(id);
      pending.clear();
      if (message.error) pending.reject(new InputError(message.error));
      else pending.resolve(data);
      return;
    }
    if (type !== 'call' || !Number.isSafeInteger(id) || active.has(id)) return;
    const c = new AbortController();
    active.set(id, c);
    try {
      if (!Object.hasOwn(methods, name)) throw new InputError('不支持此操作。');
      const result = await methods[name](data, c.signal);
      if (!c.signal.aborted) send({ type: 'result', id, data: result });
    } catch (e) {
      if (!c.signal.aborted) send({ type: 'result', id, error: safeError(e) });
    } finally {
      active.delete(id);
    }
  }
  function dispose() {
    if (closed) return;
    closed = true;
    for (const c of active.values()) c.abort();
    active.clear();
    for (const req of waiting.values()) {
      req.clear();
      req.reject(lost());
    }
    waiting.clear();
  }
  return { call, event, receive, dispose };
}
export function portChannel(port, methods, onClose = () => {}) {
  const rpc = channel(data => port.postMessage(data), methods);
  port.on('message', e => rpc.receive(e.data));
  port.once('close', () => {
    rpc.dispose();
    onClose();
  });
  port.start();
  return {
    ...rpc,
    dispose() {
      rpc.dispose();
      port.close();
    },
  };
}
