import { randomUUID } from 'node:crypto';
import { ensure } from '../shared/spec.mjs';
export function webClient(call) {
  async function open(request, signal, mode, progress) {
    const id = randomUUID();
    const send = data => call('web', { id, ...data }, signal);
    const dispose = () => call('web', { id, kind: 'close' }).catch(() => {});
    if (mode === 'interactive') progress('正在隔离浏览器打开 ' + new URL(request.url).hostname);
    const state = await send({ kind: mode, request: { url: request.url, goal: request.goal } });
    if (mode === 'read') {
      let article;
      return {
        ...state,
        async navigate(url) {
          const result = await send({ kind: 'page', url });
          article = result.article;
          return result.current;
        },
        inspect: () => article,
        dispose,
      };
    }
    return {
      get links() {
        return state.links;
      },
      observe: () => state.view,
      async perform(choice) {
        const index = state.view.choices.indexOf(choice);
        ensure(index >= 0, '网页选项已变化。');
        const result = await send({ kind: 'use', index });
        state.links = result.links;
        state.view = result.view;
        return result.receipt;
      },
      dispose,
    };
  }
  return {
    reader: (request, signal) => open(request, signal, 'read'),
    interactive: (request, signal, progress) => open(request, signal, 'interactive', progress),
  };
}
