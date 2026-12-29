import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { publicPage } from '../shared/web-policy.mjs';
import { sensitive } from '../shared/content.mjs';
import { quoteAt, inspect as inspectDom } from './web-dom.mjs';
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
function layoutReady(width, height) {
  return new Promise(resolve => {
    let count = 0,
      matched = 0;
    function check() {
      if (Math.abs(innerWidth - width) <= 3 && Math.abs(innerHeight - height) <= 3) matched++;
      else matched = 0;
      if (matched >= 3 || ++count === 18) resolve(matched >= 3);
      else requestAnimationFrame(check);
    }
    requestAnimationFrame(check);
  });
}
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
export async function openPublic(environment, request, signal, validate = publicPage) {
  const url = validate(request.url);
  const { hostname } = new URL(url);
  const site = await lookup(hostname, { all: true }).catch(() => []);
  ensure(site.length && site.every(x => routable(x.address)), '这个地址不是可访问的公开站点。');
  return openSurface(environment, request, signal, url, validate);
}

// Selected by the native picker only. No file: navigation, directory grant,
// imported assets, page scripts or network requests. Never accept a URL.
export function openOffline(environment, html, mobile, signal) {
  const url = 'https://galama-preview.invalid/';
  return openSurface(
    environment,
    { mobile },
    signal,
    url,
    next => {
      ensure(next === url, '本机预览不允许跳转。');
      return url;
    },
    html,
  );
}

async function openSurface({ BaseWindow, WebContentsView, session }, request, signal, url, validate, html) {
  signal.throwIfAborted();
  const { origin, hostname } = new URL(url);
  const offline = html !== undefined;
  const context = session.fromPartition('galama-page-' + randomUUID(), { cache: false });
  context.setPermissionRequestHandler((_wc, _permission, cb) => cb(false));
  context.setPermissionCheckHandler(() => false);
  context.on('will-download', event => event.preventDefault());
  if (offline) {
    const policy =
      "default-src 'none'; style-src 'unsafe-inline'; img-src data:; form-action 'none'; frame-ancestors 'none'; base-uri 'none'; sandbox";
    context.protocol.handle('https', request => {
      if (request.url !== url || request.method !== 'GET') return new Response(null, { status: 403 });
      return new Response(html, {
        headers: {
          'Content-Type': 'text/html; charset=utf-8',
          'Content-Security-Policy': policy,
          'Cache-Control': 'no-store',
          'X-DNS-Prefetch-Control': 'off',
          'Referrer-Policy': 'no-referrer',
        },
      });
    });
  }
  let bound = offline;
  const unbind = () => {
    if (!bound) return;
    bound = false;
    context.protocol.unhandle('https');
  };
  context.webRequest.onBeforeRequest((req, cb) => {
    if (offline)
      return cb({ cancel: req.resourceType !== 'mainFrame' || req.method !== 'GET' || req.url !== url });
    let allowed = false;
    try {
      if (req.method === 'GET' && new URL(req.url).origin === origin) {
        if (req.resourceType === 'mainFrame') allowed = !!validate(req.url, origin);
        else
          allowed =
            (['stylesheet', 'font'].includes(req.resourceType) ||
              (req.resourceType === 'image' &&
                /\.(?:png|jpe?g|webp|gif|ico|svg)$/i.test(new URL(req.url).pathname))) &&
            (!new URL(req.url).search ||
              (['stylesheet', 'font'].includes(req.resourceType) &&
                /\.(?:css|woff2?|ttf)$/i.test(new URL(req.url).pathname) &&
                /^\?(?:v|ver|version)=[\w.-]{1,48}$/.test(new URL(req.url).search)));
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
  if (!offline)
    context.webRequest.onHeadersReceived((details, cb) => {
      const headers = details.responseHeaders || {};
      for (const name of Object.keys(headers))
        if (/^(Set-Cookie|Refresh|Link)$/i.test(name)) delete headers[name];
      const policy =
        "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; img-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
      if (details.resourceType === 'mainFrame') headers['Content-Security-Policy'] = [policy];
      cb({ responseHeaders: headers });
    });
  let view;
  try {
    view = new WebContentsView({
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
  } catch (error) {
    unbind();
    throw error;
  }
  const web = view.webContents;
  // Responsive layout only. Keep the same isolated desktop browser and CSS pixel scale.
  const dimensions = mobile => (mobile ? { width: 390, height: 844 } : { width: 1050, height: 780 });
  let size = dimensions(request.mobile === true);
  let owner,
    painted,
    pointer,
    generation = 0,
    sequence = 0,
    ready = false,
    idle;
  // Offscreen paint/capturePage can deliver one last image of the
  // preceding viewport after setBounds. Never let it become the first
  // frame (and therefore the dimensions) of a new video track. Fractional
  // Windows scaling may round either dimension by one physical pixel.
  function fits(image) {
    if (!image || image.isEmpty()) return false;
    const { width, height } = image.getSize();
    return (
      width > 0 &&
      height > 0 &&
      Math.abs(width * size.height - height * size.width) <=
        3 * Math.max(width, height, size.width, size.height)
    );
  }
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
      if (ready && web.isPainting() && fits(image)) {
        painted = image;
        sequence++;
      }
    });
    rest();
  } catch (error) {
    unbind();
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
    unbind();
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
    rest,
    get mobile() {
      return size.width === 390;
    },
    async resize(mobile) {
      signal.throwIfAborted();
      ready = false;
      rest();
      pointer = undefined;
      size = dimensions(mobile);
      owner.setContentSize(size.width, size.height);
      view.setBounds({ x: 0, y: 0, ...size });
      // An OSR surface can briefly scale the preceding layout into a
      // correctly-sized bitmap. Wait for the resized page to actually paint.
      web.startPainting();
      try {
        const valid = await this.inspect(
          '(' + layoutReady.toString() + ')(' + size.width + ',' + size.height + ')',
        );
        ensure(valid, '网页布局尚未更新。请重新打开预览。');
        // Frames come from a different clock (12 fps) than Chromium's
        // compositor. Drain the in-flight paint before accepting the next.
        await new Promise(resolve => {
          const finish = () => {
            web.removeListener('paint', onPaint);
            clearTimeout(deadline);
            resolve();
          };
          let seen = false;
          const onPaint = (_event, _dirty, image) => {
            if (!fits(image)) return;
            if (seen) finish();
            else seen = true;
          };
          const deadline = setTimeout(finish, 350);
          web.on('paint', onPaint);
          web.invalidate();
        });
        signal.throwIfAborted();
      } finally {
        rest();
      }
    },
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
          if (!painted && fits(first)) {
            painted = first;
            sequence++;
          }
          if (!painted) return { waiting: true };
        }
      }
      if (since === sequence) return { same: true };
      const { width, height } = painted.getSize();
      const image =
        width === size.width && height === size.height
          ? painted
          : painted.resize({ ...size, quality: 'good' });
      const bytes = image.toJPEG(80);
      return bytes.length && bytes.length < 1024 * 1024
        ? { sequence, bytes, pointer }
        : { unavailable: true };
    },
    async browse(current, op, value) {
      if (op === 'mobile' && typeof value === 'boolean') {
        await this.resize(value);
        this.expose();
        return;
      }
      if (op === 'scroll' || op === 'find') {
        const find = op === 'find';
        ensure(
          find
            ? typeof value === 'string' && value.trim() && value.length <= 100 && !sensitive(value)
            : ['上一屏', '下一屏', '页首', '页底'].includes(value),
          '请使用 100 字以内的普通文字查找或滚动一屏。',
        );
        const literal = Buffer.from(value.trim(), 'utf8').toString('base64');
        const result = await this.inspect(
          '(' + inspectDom.toString() + ')(' + (find ? -2 : -3) + ',"' + literal + '",true)',
        );
        ensure(this.current() === current && result?.pointer, '没有找到可见的指定文字或网页已发生变化。');
        this.expose(result.pointer);
        return;
      }
      ensure(op === 'quote', '当前页面只支持预览、查找、滚动和引用文字。');
      ensure(
        Array.isArray(value) &&
          [2, 4].includes(value.length) &&
          value.every(x => Number.isFinite(x) && x >= 0 && x < 1),
        '请在网页画面内选择。',
      );
      const word = await this.inspect('(' + quoteAt.toString() + ')(' + value.join(',') + ')');
      ensure(
        this.current() === current && typeof word === 'string' && word.length <= 320 && !sensitive(word),
        '请点选一段普通的可见文字。',
      );
      return word;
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
