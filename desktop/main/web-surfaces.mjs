// WebContentsView is available in Electron main only. The runtime receives
// plain observations, and sends a vetted URL or an index from the last view.
import { ensure } from '../shared/spec.mjs';
import { openPublic } from './web-page.mjs';
import { interactive } from './interactive.mjs';

export function webSurfaces(context) {
  const views = new Map();
  async function dispose(id) {
    const entry = views.get(id);
    if (!entry) return;
    views.delete(id);
    entry.controller.abort();
    await entry.surface?.dispose();
  }
  async function web({ id, kind, request, url, index, since }, signal) {
    if (kind === 'close') return dispose(id);
    signal.throwIfAborted();
    const cancel = () => {
      dispose(id).catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (kind === 'interactive' || kind === 'read') {
        ensure(!views.has(id) && views.size < 20, '浏览器正在忙。');
        const entry = { controller: new AbortController(), kind };
        views.set(id, entry);
        const guard = entry.controller.signal;
        try {
          const surface = (entry.surface =
            kind === 'interactive'
              ? await interactive(context, request, guard, () => {})
              : await openPublic(context, request, guard));
          guard.throwIfAborted();
          if (kind === 'read')
            return { url: surface.url, hostname: surface.hostname, origin: surface.origin };
          entry.view = await surface.observe();
          return { view: entry.view, links: surface.links };
        } catch (e) {
          await dispose(id);
          throw e;
        }
      }
      const entry = views.get(id);
      ensure(entry?.surface, '浏览页面已关闭。');
      if (kind === 'frame' && entry.surface.frame) return entry.surface.frame(since);
      if (kind === 'page' && entry.kind === 'read') {
        const current = await entry.surface.navigate(url);
        const article = await entry.surface.article();
        if (article?.body?.length >= 24) entry.surface.expose();
        return { current, article };
      }
      if (kind === 'observe' && entry.kind === 'interactive') {
        ensure(typeof request?.goal === 'string' && request.goal.length <= 1400, '操作目标无效。');
        entry.view = await entry.surface.observe(request.goal, true);
        return { view: entry.view };
      }
      ensure(
        kind === 'use' && entry.kind === 'interactive' && Number.isSafeInteger(index) && index >= 0,
        '浏览选项已过期。',
      );
      const choice = entry.view?.choices[index];
      ensure(choice, '浏览选项已过期。');
      entry.view = null;
      const receipt = await entry.surface.perform(choice);
      entry.view = await entry.surface.observe();
      return { receipt, view: entry.view, links: entry.surface.links };
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  return { web, clear: () => Promise.allSettled([...views.keys()].map(dispose)) };
}
