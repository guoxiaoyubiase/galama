import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { publicPage } from '../shared/web-policy.mjs';
import { ensure, InputError } from '../shared/spec.mjs';
// Some Windows proxy resolvers return synthetic 198.18/15 answers for
// public domains. Keep HTTPS hostname and Chromium certificate checks intact.
const routable = value => {
  if (isIP(value) === 4) {
    const [a, b] = value.split('.').map(Number);
    return !(
      a === 0 ||
      a === 10 ||
      a === 127 ||
      a >= 224 ||
      (a === 169 && b === 254) ||
      (a === 192 && [0, 168].includes(b)) ||
      (a === 172 && b >= 16 && b < 32) ||
      (a === 100 && b >= 64 && b <= 127)
    );
  }
  return isIP(value) === 6 && /^[23]/.test(value) && !/^2001:db8:/i.test(value);
};
const extract = String.raw`(()=>{
  if(document.querySelector('input[type=password],input[autocomplete^="cc-"],input[autocomplete="one-time-code"]'))
    return {title:'',body:'',links:[]};
  const body=document.querySelector('main,[role=main],article,.document')||document.body;
  const page=(body?.innerText||'').replace(/[ \t]+/g,' ').replace(/\n{3,}/g,'\n\n').trim();
  const links=[];
  for(const a of document.querySelectorAll('a[href]')){
    if(!a.getClientRects().length||a.download||a.hasAttribute('download'))continue;
    const label=a.innerText.trim().replace(/\s+/g,' ').slice(0,120);
    if(label && a.href.length<2048)links.push({url:a.href,label});
    if(links.length===480)break;
  }
  return {title:document.title.slice(0,150),body:page.slice(0,160000),links};
})()`;
// Both reading and interactive inspection share one restricted, disposable
// browser policy. No frame inherits cookies, credentials or a host preload.
export async function openPublic(
  { BaseWindow, WebContentsView, session },
  request,
  signal,
  validate = publicPage,
) {
  const url = validate(request.url),
    { origin, hostname } = new URL(url);
  const site = await lookup(hostname, { all: true }).catch(() => []);
  ensure(site.length && site.every(x => routable(x.address)), '这个地址不是可访问的公开站点。');
  signal.throwIfAborted();
  const context = session.fromPartition('galama-public-' + randomUUID(), { cache: false });
  context.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  context.setPermissionCheckHandler(() => false);
  context.on('will-download', event => event.preventDefault());
  context.webRequest.onBeforeRequest((req, cb) => {
    let allowed = false;
    try {
      if (req.method === 'GET' && new URL(req.url).origin === origin) {
        if (req.resourceType === 'mainFrame') allowed = !!validate(req.url, origin);
        else
          allowed =
            (['stylesheet', 'font'].includes(req.resourceType) ||
              (req.resourceType === 'image' &&
                /\.(?:png|jpe?g|webp|gif|ico|svg)$/i.test(new URL(req.url).pathname))) &&
            !new URL(req.url).search;
      }
    } catch {
      /* Block unsupported requests. */
    }
    cb({ cancel: !allowed });
  });
  context.webRequest.onBeforeSendHeaders((details, cb) => {
    const headers = details.requestHeaders;
    for (const name of Object.keys(headers))
      if (/^(Cookie|Authorization|Referer)$/i.test(name)) delete headers[name];
    cb({ requestHeaders: headers });
  });
  context.webRequest.onHeadersReceived((details, cb) => {
    const headers = details.responseHeaders || {};
    for (const name of Object.keys(headers))
      if (/^(Set-Cookie|Refresh|Link)$/i.test(name)) delete headers[name];
    const policy =
      "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
    if (details.resourceType === 'mainFrame') headers['Content-Security-Policy'] = [policy];
    cb({ responseHeaders: headers });
  });
  const view = new WebContentsView({
    webPreferences: {
      session: context,
      offscreen: true,
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
      webSecurity: true,
      webviewTag: false,
      navigateOnDragDrop: false,
      backgroundThrottling: false,
      devTools: false,
      spellcheck: false,
    },
  });
  const web = view.webContents;
  // Responsive layout only. Keep the same isolated desktop browser and CSS pixel scale.
  const size = request.mobile === true ? { width: 390, height: 844 } : { width: 1050, height: 780 };
  let owner,
    painted,
    pointer,
    generation = 0,
    sequence = 0,
    ready = false,
    idle;
  function rest() {
    generation++;
    clearTimeout(idle);
    painted = undefined;
    if (!web.isDestroyed() && web.isPainting()) web.stopPainting();
  }
  try {
    // Chromium needs a native size for offscreen paint. No preload, focus,
    // taskbar entry or visible window. Only the public WebContentsView paints.
    owner = new BaseWindow({
      ...size,
      useContentSize: true,
      show: false,
      frame: false,
      skipTaskbar: true,
      focusable: false,
    });
    owner.contentView.addChildView(view);
    web.setFrameRate(12);
    web.on('paint', (_event, _dirty, image) => {
      if (ready && web.isPainting() && !image.isEmpty()) {
        painted = image;
        sequence++;
      }
    });
    rest();
  } catch (error) {
    if (!web.isDestroyed()) web.close({ waitForBeforeUnload: false });
    if (owner && !owner.isDestroyed()) owner.destroy();
    throw error;
  }
  view.setBounds({ x: 0, y: 0, ...size });
  web.setWindowOpenHandler(() => ({ action: 'deny' }));
  web.on('will-attach-webview', e => e.preventDefault());
  web.on('will-navigate', e => e.preventDefault());
  web.on('login', (e, _details, _auth, cb) => {
    e.preventDefault();
    cb?.();
  });
  web.setAudioMuted(true);
  const close = () => {
    // Keep the detached view itself alive until the work completes. Holding
    // only webContents can let Electron reclaim the owner between steps.
    ready = false;
    rest();
    if (!view.webContents.isDestroyed()) web.close({ waitForBeforeUnload: false });
    if (owner && !owner.isDestroyed()) owner.destroy();
  };
  signal.addEventListener('abort', close, { once: true });
  async function bounded(operation, ms) {
    signal.throwIfAborted();
    let timer, reject;
    const fail = () => reject(new InputError('网页超时或浏览器已关闭。'));
    const deadline = new Promise((_, stop) => {
      reject = stop;
      timer = setTimeout(fail, ms);
    });
    signal.addEventListener('abort', fail, { once: true });
    web.once('destroyed', fail);
    web.once('render-process-gone', fail);
    try {
      return await Promise.race([deadline, operation()]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener('abort', fail);
      web.removeListener('destroyed', fail);
      web.removeListener('render-process-gone', fail);
    }
  }
  return {
    url,
    origin,
    hostname,
    expose(point) {
      if (web.isDestroyed()) return;
      ready = true;
      // A text lookup can change the pointer without causing a new paint.
      if (point !== undefined) {
        pointer = point;
        sequence++;
      }
    },
    async frame(since) {
      if (!ready || web.isDestroyed()) return { waiting: true };
      clearTimeout(idle);
      idle = setTimeout(rest, 900);
      if (!web.isPainting()) web.startPainting();
      if (!painted) {
        // A static page may send only empty paint events after an idle
        // interval. Read the approved offscreen viewport once. Never let
        // an old page's delayed readback cross navigation or disposal.
        const epoch = generation;
        web.invalidate();
        if (!painted) {
          const first = await bounded(
            () => web.capturePage(undefined, { stayHidden: true, stayAwake: true }),
            700,
          ).catch(() => null);
          if (epoch !== generation || !ready || web.isDestroyed()) return { waiting: true };
          if (!painted && first && !first.isEmpty()) {
            painted = first;
            sequence++;
          }
          if (!painted) return { waiting: true };
        }
      }
      if (since === sequence) return { same: true };
      const image =
        painted.getSize().width > size.width
          ? painted.resize({ width: size.width, quality: 'good' })
          : painted;
      const bytes = image.toJPEG(80);
      return bytes.length && bytes.length < 1024 * 1024
        ? { sequence, bytes, pointer }
        : { unavailable: true };
    },
    article() {
      return this.inspect(extract);
    },
    inspect(code) {
      return bounded(() => web.executeJavaScriptInIsolatedWorld(1001, [{ code }]), 9000);
    },
    async navigate(next) {
      signal.throwIfAborted();
      const destination = validate(next, origin);
      ready = false;
      pointer = undefined;
      rest();
      try {
        await bounded(() => web.loadURL(destination), 24000);
      } catch {
        throw new InputError('这个网页未能在只读浏览器里打开。可在自己的浏览器中查看。');
      }
      signal.throwIfAborted();
      return validate(web.getURL(), origin);
    },
    current() {
      return validate(web.getURL(), origin);
    },
    async dispose() {
      signal.removeEventListener('abort', close);
      close();
      let timer;
      try {
        await Promise.race([
          Promise.allSettled([context.clearStorageData(), context.closeAllConnections()]),
          new Promise(resolve => {
            timer = setTimeout(resolve, 3000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}
