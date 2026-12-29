// WebContentsView is available in Electron main only. The runtime receives
// plain observations, and sends a vetted URL or an index from the last view.
import { ensure } from '../shared/spec.mjs';
import { openPublic } from './web-page.mjs';
import { tabs } from './web-tabs.mjs';
import { localPage } from './local-page.mjs';

export function webSurfaces(context) {
  const views = new Map();
  async function dispose(id) {
    const entry = views.get(id);
    if (!entry) return;
    views.delete(id);
    entry.controller.abort();
    await entry.surface?.dispose();
  }
  async function web({ id, kind, request, url, index, since, op, value }, signal) {
    if (kind === 'close') return dispose(id);
    signal.throwIfAborted();
    const cancel = () => {
      dispose(id).catch(() => {});
    };
    signal.addEventListener('abort', cancel, { once: true });
    try {
      if (kind === 'interactive' || kind === 'read' || kind === 'local') {
        ensure(!views.has(id) && views.size < 20, '浏览器正在忙。');
        const entry = { controller: new AbortController(), kind };
        views.set(id, entry);
        const guard = entry.controller.signal;
        try {
          if (kind === 'local') {
            entry.surface = await localPage(context, request, guard);
            guard.throwIfAborted();
            if (!entry.surface) {
              await dispose(id);
              return;
            }
            entry.parked = true;
            return { view: entry.surface.observe(), mobile: entry.surface.mobile };
          }
          const surface = (entry.surface =
            kind === 'interactive'
              ? await tabs(context, request, guard, () => {})
              : await openPublic(context, request, guard));
          guard.throwIfAborted();
          if (kind === 'read')
            return { url: surface.url, hostname: surface.hostname, origin: surface.origin };
          entry.view = await surface.observe();
          return { view: entry.view, links: surface.links, mobile: surface.mobile };
        } catch (e) {
          await dispose(id);
          throw e;
        }
      }
      const entry = views.get(id);
      ensure(entry?.surface, '浏览页面已关闭。');
      if (kind === 'frame' && entry.surface.frame) return entry.surface.frame(since);
      if (entry.kind === 'interactive' && kind === 'park') {
        entry.surface.park();
        entry.parked = true;
        entry.view = null;
        return;
      }
      ensure(!entry.busy, '请等待浏览器完成操作。');
      const manual = !entry.parked && entry.kind === 'interactive' && kind === 'manual';
      if (entry.parked || manual) {
        if (kind === 'renew' && entry.kind === 'interactive') {
          ensure(typeof request?.goal === 'string' && request.goal.length <= 1400, '操作目标无效。');
          entry.parked = false;
          entry.view = await entry.surface.renew(request.goal);
          return { view: entry.view, links: entry.surface.links, mobile: entry.surface.mobile };
        }
        ensure(
          kind === 'browse' || (manual && ['mobile', 'find', 'quote', 'scroll'].includes(op)),
          '这个页面需要新的操作确认。',
        );
        if (manual) entry.view = null;
        entry.busy = true;
        try {
          const result = await entry.surface.browse(op, value);
          const { url, title, pages } = await entry.surface.observe();
          return { result, view: { url, title, pages }, mobile: entry.surface.mobile };
        } finally {
          entry.busy = false;
        }
      }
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
      return { receipt, view: entry.view, links: entry.surface.links, mobile: entry.surface.mobile };
    } finally {
      signal.removeEventListener('abort', cancel);
    }
  }
  return { web, clear: () => Promise.allSettled([...views.keys()].map(dispose)) };
}
