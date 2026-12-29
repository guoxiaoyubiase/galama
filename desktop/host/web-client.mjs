import { randomUUID } from 'node:crypto';
import { ensure } from '../shared/spec.mjs';
export function webClient(call) {
  async function open(request, signal, mode, progress) {
    const id = randomUUID();
    const send = data => call('web', { id, ...data }, signal);
    const dispose = () => call('web', { id, kind: 'close' }).catch(() => {});
    if (mode === 'interactive') progress('正在隔离浏览器打开 ' + new URL(request.url).hostname);
    let state = await send({
      kind: mode,
      request: {
        url: request.url,
        goal: request.goal,
        pages: request.pages,
        mobile: request.mobile === true,
        windowId: mode === 'local' ? request.windowId : undefined,
      },
    });
    const frame = since => send({ kind: 'frame', since });
    if (mode === 'read') {
      let article;
      return {
        ...state,
        frame,
        async navigate(url) {
          const result = await send({ kind: 'page', url });
          article = result.article;
          return result.current;
        },
        inspect: () => article,
        dispose,
      };
    }
    if (!state) return;
    const manual = {
      frame,
      descriptor() {
        const { title, url, pages } = state.view;
        return { title, url, pages, mobile: !!state.mobile };
      },
      async browse(op, value, paused = false) {
        const update = await send({ kind: paused ? 'manual' : 'browse', op, value });
        state = { view: update.view, mobile: update.mobile, links: state.links };
        return update.result;
      },
      dispose,
    };
    if (mode === 'local') return manual;
    return {
      ...manual,
      async park(next) {
        const { title, url, pages } = state.view;
        await send({ kind: 'park' });
        state = { view: { title, url, pages }, mobile: state.mobile };
        signal = next;
      },
      async renew(goal, next) {
        signal = next;
        state = await send({ kind: 'renew', request: { goal } });
      },
      get links() {
        return state.links;
      },
      async observe(goal, refresh) {
        if (refresh) state.view = (await send({ kind: 'observe', request: { goal } })).view;
        return state.view;
      },
      async perform(choice) {
        const index = state.view.choices.indexOf(choice);
        ensure(index >= 0, '网页选项已变化。');
        const result = await send({ kind: 'use', index });
        state = result;
        return result.receipt;
      },
    };
  }
  return {
    local: (request, signal) => open(request, signal, 'local'),
    reader: (request, signal) => open(request, signal, 'read'),
    interactive: (request, signal, progress) => open(request, signal, 'interactive', progress),
  };
}
