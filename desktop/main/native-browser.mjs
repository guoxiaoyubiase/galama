import { previewUrl } from '../shared/web-policy.mjs';
// An approved, newly created task can show its own new Browser Use tab.
// No global tab enumeration, pre-existing user tab, or renderer-supplied
// WebContents ID. Only UI pixels come over the existing local preview path.
import { ensure } from '../shared/spec.mjs';

export function nativeBrowser(visible) {
  const tasks = new Map();
  function close(id) {
    const r = tasks.get(id);
    if (!r) return;
    tasks.delete(id);
    if (r.current) visible(id, false);
    clearTimeout(r.timer);
    for (const detach of [...r.tabs]) detach();
  }
  // Called by ZCode only after its own newTab request acquired a guest.
  function opened(owner, tab, viewport, prepare) {
    const r = [...tasks.values()].find(v => v.session === owner.sessionId && v.windowId === owner.windowId);
    if (!r || owner.remoteSessionId || tab.origin !== 'agent' || !tab.guest || r.tabs.size >= 12) return;
    const guest = tab.guest;
    const { id } = r;
    const owns = () =>
      tasks.get(id) === r &&
      tab.guest === guest &&
      !guest.isDestroyed() &&
      tab.origin === 'agent' &&
      tab.owner.sessionId === r.session &&
      tab.owner.windowId === r.windowId &&
      tab.owner.browserId === owner.browserId &&
      tab.owner.browserGeneration === owner.browserGeneration &&
      tab.owner.controlScopeId === owner.controlScopeId &&
      !tab.owner.remoteSessionId &&
      tab.lifecycle === 'active';
    const page = { guest, owns };
    // Some agent tabs have no pixels until Browser Use presents their
    // viewport. Share a short lease across consecutive frames. Yield it to
    // other tabs periodically and whenever the viewer stops pulling.
    let surface;
    const release = () => {
      const s = surface;
      if (!s) return;
      surface = undefined;
      clearTimeout(s.idle);
      if (s.lease) s.lease.release();
      else s.controller.abort();
    };
    page.release = release;
    if (viewport && prepare)
      page.present = async valid => {
        if (surface && (surface.lease?.invalidated?.aborted || Date.now() - surface.start > 2400)) release();
        const s = (surface ??= { controller: new AbortController(), start: Date.now() });
        clearTimeout(s.idle);
        const current = () => surface === s && valid() && !s.lease?.invalidated?.aborted;
        let keep = false;
        try {
          if (!s.lease) {
            s.idle = setTimeout(release, 1700);
            const size = await viewport();
            if (!current()) return;
            s.lease = await prepare({
              requestId: 'galama:' + id + ':' + ++r.serial,
              windowId: owner.windowId,
              workspaceKey: owner.workspaceKey,
              sessionId: r.session,
              browserId: owner.browserId,
              browserGeneration: owner.browserGeneration,
              tabId: tab.tabId,
              webContentsId: guest.id,
              viewport: size,
              viewportMode: tab.viewportOverride || tab.backgroundViewportFallback ? 'emulated' : 'natural',
              surfaceScaleMode: 'unscaled',
              signal: s.controller.signal,
            });
            if (!s.lease || !current() || s.lease.webContentsId !== guest.id) return;
          }
          clearTimeout(s.idle);
          const image = await guest.capturePage();
          if (current() && !image.isEmpty()) {
            s.idle = setTimeout(release, 850);
            s.idle.unref();
            keep = true;
            return image;
          }
        } catch {
          // Never interrupt an agent operation to acquire a preview.
        } finally {
          if (surface !== s && s.controller.signal.aborted) s.lease?.release();
          else if (surface === s && !keep) release();
        }
      };
    // A covered guest may suspend animation frames while the main view
    // displays the stream. Keep only a matched task guest responsive and
    // restore its own setting when it navigates away or the task ends.
    let resumeThrottling = false;
    function rendering(active) {
      if (guest.isDestroyed()) return;
      if (active && guest.backgroundThrottling === true) {
        guest.backgroundThrottling = false;
        resumeThrottling = true;
      } else if (!active && resumeThrottling) {
        guest.backgroundThrottling = true;
        resumeThrottling = false;
      }
    }
    function clear() {
      release();
      page.rev = (page.rev || 0) + 1;
      rendering(false);
      page.url = page.point = page.down = undefined;
      if (r.current === page) {
        r.current = undefined;
        if (tasks.get(id) === r) visible(id, false);
      }
    }
    function loaded() {
      if (!owns()) return detach();
      const url = previewUrl(guest.getURL());
      if (!url || !r.urls.has(url)) return clear();
      rendering(true);
      r.matched.add(url);
      if (page.url !== url) {
        release();
        page.rev = (page.rev || 0) + 1;
        page.point = page.down = undefined;
      }
      page.url = url;
      if (r.current !== page) r.current?.release();
      r.current = page;
      visible(id, true);
    }
    function mouse(_, e) {
      if (owns() && page.url && Number.isFinite(e.x) && Number.isFinite(e.y)) {
        if (previewUrl(guest.getURL()) !== page.url) return clear();
        // Movement, a drag, and a press spanning a navigation are not clicks.
        if (e.type === 'mouseDown') page.down = e.button === 'left' ? [e.x, e.y] : undefined;
        if (e.type === 'mouseUp') {
          const down = page.down;
          page.down = undefined;
          if (down && e.button === 'left' && Math.hypot(e.x - down[0], e.y - down[1]) <= 4) r.clicks++;
        }
        page.point = [e.x, e.y];
        if (r.current !== page) r.current?.release();
        r.current = page;
      }
    }
    function detach() {
      if (!r.tabs.delete(detach)) return;
      clear();
      for (const [event, fn] of listeners) guest.removeListener(event, fn);
    }
    const listeners = [
      [
        'did-start-navigation',
        (_e, _u, _s, main) => {
          if (main !== false) clear();
        },
      ],
      ['did-finish-load', loaded],
      [
        'did-navigate-in-page',
        (_e, _u, main) => {
          if (main !== false) loaded();
        },
      ],
      ['before-mouse-event', mouse],
      ['destroyed', detach],
    ];
    r.tabs.add(detach);
    for (const [event, fn] of listeners) guest.on(event, fn);
    loaded();
  }
  async function frame(r) {
    const page = r?.current;
    if (!page) return { hidden: true };
    const rev = page.rev;
    const valid = () =>
      r.current === page &&
      page.rev === rev &&
      page.owns() &&
      page.url &&
      previewUrl(page.guest.getURL()) === page.url;
    if (!valid()) return { hidden: true };
    // ZCode can create a background guest which has never been presented.
    // Let Electron mark this guest as visible to the compositor during the
    // capture. This neither focuses its tab nor captures the owner window.
    let image;
    if (!page.useSurface) {
      image = await page.guest.capturePage();
      if (!valid()) return { hidden: true };
      page.useSurface = !!(page.present && image.isEmpty());
    }
    if (page.useSurface) image = await page.present(valid);
    if (!valid()) {
      if (page.rev === rev) page.release();
      return { hidden: true };
    }
    if (!image || image.isEmpty()) return { waiting: true };
    const { width, height } = image.getSize();
    const limit = Math.min(1, 1440 / width, 1200 / height);
    const view =
      limit === 1 ? image : image.resize({ width: Math.max(1, Math.round(width * limit)), quality: 'good' });
    const bytes = view.toJPEG(78);
    if (!bytes.length || bytes.length > 1024 * 1024) return { unavailable: true };
    const pointer = page.point && [page.point[0] / width, page.point[1] / height];
    return { bytes, sequence: ++r.sequence, pointer };
  }
  return {
    opened,
    clear() {
      for (const id of tasks.keys()) close(id);
    },
    async request({ op, id, windowId, session, urls }) {
      const r = tasks.get(id);
      if (op === 'frame') return frame(r);
      if (op === 'close') return close(id);
      if (op === 'status') return r && { matched: r.matched.size, requested: r.urls.size, clicks: r.clicks };
      ensure(
        op === 'track' &&
          id &&
          session &&
          Number.isInteger(windowId) &&
          !r &&
          tasks.size < 20 &&
          Array.isArray(urls) &&
          urls.length > 0 &&
          urls.length <= 6 &&
          urls.every(u => u && u === previewUrl(u)),
        '内置浏览器实况未连接。',
      );
      const timer = setTimeout(() => close(id), 3600000);
      timer.unref();
      tasks.set(id, {
        id,
        windowId,
        session,
        urls: new Set(urls),
        tabs: new Set(),
        matched: new Set(),
        sequence: 0,
        serial: 0,
        clicks: 0,
        timer,
      });
    },
  };
}
