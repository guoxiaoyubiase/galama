// Appended only to the main ZCode Desktop preload. No extension APIs are used.
(() => {
  if (
    !process.isMainFrame ||
    location.protocol !== 'file:' ||
    !location.pathname.endsWith('/out/renderer/index.html')
  )
    return;
  const { ipcRenderer } = require('electron');
  const source = new URL('./galama/index.html', location.href).href;
  const mainView = () => document.querySelector('iframe[data-galama-main="true"]');
  const navigation = () => document.querySelector('[data-testid="galama-sidebar-open"]');
  let pet = null,
    enabled = false,
    anchor = null,
    requested = null,
    pendingLayout = 0;
  const getFrame = () => mainView() || pet;
  const clamp = (x, lo, hi) => Math.max(lo, Math.min(x, hi));
  function position() {
    if (!pet) return;
    const { width: w, height: h } = pet.getBoundingClientRect();
    const x = clamp(anchor?.x ?? innerWidth - 236, w / 2 + 5, innerWidth - w / 2 - 5);
    const y = clamp(anchor?.y ?? innerHeight - 102, h + 46, innerHeight - 6);
    Object.assign(pet.style, { left: Math.round(x - w / 2) + 'px', top: Math.round(y - h) + 'px' });
  }
  function sync() {
    pendingLayout = 0;
    const nav = navigation();
    if (!enabled || !nav || mainView() || nav.getAttribute('aria-pressed') === 'true') {
      pet?.remove();
      pet = null;
    } else if (!pet?.isConnected) {
      pet = document.createElement('iframe');
      pet.dataset.galamaMini = 'true';
      pet.setAttribute('sandbox', 'allow-scripts');
      pet.title = '小狐娘迷你界面';
      pet.src = source + '#mini';
      Object.assign(pet.style, {
        position: 'fixed',
        border: 'none',
        zIndex: '41',
        width: '164px',
        height: '204px',
        maxWidth: 'calc(100vw - 12px)',
        maxHeight: 'calc(100vh - 54px)',
        background: 'transparent',
        colorScheme: 'normal',
      });
      document.body.append(pet);
      position();
    }
    if (frame && !frame.isConnected) tellHost();
  }
  function schedule() {
    if (!pendingLayout) pendingLayout = requestAnimationFrame(sync);
  }
  function miniEvent(input) {
    if (!pet || !input) return;
    if (input.kind === 'size' && Number.isFinite(input.width) && Number.isFinite(input.height)) {
      pet.style.width = clamp(input.width, 150, 460) + 'px';
      pet.style.height = clamp(input.height, 170, 500) + 'px';
      position();
    } else if (input.kind === 'move' && Number.isFinite(input.dx) && Number.isFinite(input.dy)) {
      const box = pet.getBoundingClientRect();
      anchor = { x: box.left + box.width / 2 + input.dx, y: box.bottom + input.dy };
      position();
    } else if (input.kind === 'open') {
      requested = input.detail || null;
      requestOpen();
    }
  }
  const theme = () =>
    document.documentElement.classList.contains('dark') ||
    document.documentElement.dataset.theme === 'dark' ||
    getComputedStyle(document.documentElement).colorScheme === 'dark'
      ? 'dark'
      : 'light';
  let port = null,
    frame = null,
    wantsOpen = false;
  function send(event, value) {
    if (frame?.isConnected && port) port.postMessage({ event, value });
  }
  const active = () =>
    !!(
      port &&
      frame !== pet &&
      frame?.isConnected &&
      frame.getClientRects().length &&
      document.visibilityState === 'visible'
    );
  function tellHost() {
    if (frame && !frame.isConnected) {
      port?.close();
      port = null;
      frame = null;
    }
    ipcRenderer.send('galama:visible', active(), theme());
  }
  let openTimer = 0;
  // Let the workspace finish restoring its terminal layout before changing
  // views on a cold start. A collapsed sidebar has no DOM button to click.
  function requestOpen() {
    wantsOpen = true;
    scheduleOpen();
  }
  function scheduleOpen() {
    if (openTimer || !wantsOpen) return;
    openTimer = setTimeout(
      () => {
        openTimer = 0;
        if (!wantsOpen) return;
        const nav = navigation();
        if (mainView() || nav) {
          wantsOpen = false;
          if (!mainView() && nav.getAttribute('aria-pressed') !== 'true') nav.click();
        } else window.dispatchEvent(new Event('galama:navigate'));
      },
      navigation() ? 80 : 380,
    );
  }
  let previousTheme;
  const sendTheme = () => {
    const next = theme();
    send('theme', next);
    if (next !== previousTheme) {
      previousTheme = next;
      tellHost();
    }
  };
  const ready = () => {
    const root = document.documentElement;
    new MutationObserver(sendTheme).observe(root, {
      attributes: true,
      attributeFilter: ['class', 'data-theme', 'style'],
    });
    new MutationObserver(() => {
      if (frame && !frame.isConnected) tellHost();
      if (wantsOpen) scheduleOpen();
      if (enabled || pet) schedule();
    }).observe(root, { subtree: true, childList: true });
    window.addEventListener('focus', tellHost);
    window.addEventListener('resize', position);
    document.addEventListener('visibilitychange', tellHost);
    ipcRenderer.send('galama:ready');
    sendTheme();
  };
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', ready, { once: true });
  else ready();
  window.addEventListener('message', e => {
    if (e.data !== 'galama:mount' || !e.ports[0]) return;
    const view = getFrame();
    const mini = view === pet;
    const url = source + (mini ? '#mini' : '');
    if (
      !view ||
      view.contentWindow !== e.source ||
      view.src !== url ||
      view.getAttribute('sandbox') !== 'allow-scripts'
    )
      return;
    port?.close();
    const channel = e.ports[0];
    port = channel;
    frame = view;
    channel.onmessage = async ({ data }) => {
      if (channel !== port || !view.isConnected || getFrame() !== view || view.src !== url) return;
      const { name, input, id } = data || {};
      if (!mini && name==='market' && active()) {
        window.dispatchEvent(new Event('galama:market'));
        return;
      }
      if (mini && name === 'mini') {
        miniEvent(input);
        return;
      }
      if (!Number.isSafeInteger(id) || !['action', 'files'].includes(name)) return;
      try {
        if (name === 'action' && input.action === 'connect') input.startAt = view.dataset.project || '';
        if (name === 'action' && input.action === 'frame' && (mini || !active())) {
          channel.postMessage({ id, ok: true, value: { hidden: true } });
          return;
        }
        const prompt=name==='action' && input.action==='sessions' && ['prompt','answer','nativeReview'].includes(input.op);
        if(prompt && (mini || !active())) throw Error('请打开小狐娘对话。');
        const snapshot = name === 'action' && input.action === 'snapshot';
        if (snapshot) input.mini = mini;
        const result = await ipcRenderer.invoke('galama:' + name, input);
        if (name === 'action' && input.action === 'frame' && (channel !== port || !active())) {
          channel.postMessage({ id, ok: true, value: { hidden: true } });
          return;
        }
        if(prompt && result.ok) {
          if(channel!==port || !active()) throw Error('对话已切换。');
          if(input.op==='nativeReview') {
            // The iframe cannot select a workspace, interaction or mode.
            window.dispatchEvent(new CustomEvent('galama:review',{detail:JSON.stringify(result.value)}));
            channel.postMessage({id,ok:true,value:true});
            return;
          }
        }
        if (snapshot && result.ok && requested && !mini) {
          result.value.openDetail = requested;
          requested = null;
        }
        channel.postMessage({ ...result, id });
      } catch {
        channel.postMessage({ id, ok: false, error: '暂时无法连接小狐娘。' });
      }
    };
    sendTheme();
    tellHost();
  });
  window.addEventListener('galama:review-closed',()=>{tellHost();send('update');});
  ipcRenderer.on('galama:open',(_e,detail)=>{
    if(detail){requested=detail;if(active()) send('update');}
    requestOpen();
  });
  ipcRenderer.on('galama:update', (_e, value) => {
    const root = document.documentElement;
    if (root) {
      root.toggleAttribute('data-galama-notice', !!value?.unread);
      root.toggleAttribute('data-galama-busy', !!value?.busy);
    }
    if (enabled !== !!value?.mini) {
      enabled = !!value?.mini;
      schedule();
    }
    send('update');
  });
  for (const name of ['pick', 'draft']) ipcRenderer.on('galama:' + name, (_e, v) => send(name, v));
})();
