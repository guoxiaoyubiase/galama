// Short-lived, read-only browser for a user-selected public HTTPS site.
// The planner receives text, never a browser handle or the user's local browser profile.
import { randomUUID } from 'node:crypto';
import { isIP } from 'node:net';
import { lookup } from 'node:dns/promises';
import { address } from './lib/policy.js';
import { ensure, InputError, text } from './lib/spec.js';
import { sensitive } from './store.mjs';

const blocked =
  /(?:^|[./?&=_-])(?:logout|log-in|login|signin|signout|sign-in|sign-out|checkout|buy|authorize|oauth|password|register|signup|subscribe|unsubscribe|delete|remove|session|payment|admin|account|token|passwd|pay|cart|upload|download|reset|approve|confirm|order)(?:$|[./?&=_-])/i;
export function publicPage(raw, origin) {
  const url = new URL(address(raw));
  const path = decodeURIComponent(url.pathname + url.search);
  ensure(
    (!origin || url.origin === origin) &&
      !blocked.test(path) &&
      !sensitive(path) &&
      !/\.(?:exe|msi|iso|zip|tar|gz|bat|cmd|ps1|dmg|pdf|docx?|xlsx?|png|jpg|mp3|mp4|mov|json|xml|css|js)$/i.test(
        url.pathname,
      ),
    '只读浏览仅支持公开网页。同站点阅读不处理登录、交易、下载和账户页面。',
  );
  url.hash = '';
  return url.href;
}
// Some Windows proxy resolvers return synthetic 198.18/15 answers for
// public domains. Keep HTTPS hostname and Chromium certificate checks intact.
export const routable = value => {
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
function rank(s, query) {
  let score = 0;
  const hay = s.toLowerCase();
  for (const term of new Set(query.toLowerCase().match(/[a-z0-9_.-]{3,}|[\u3400-\u9fff]{2,5}/g) || []))
    if (hay.includes(term)) score += term.length;
  return score;
}
function excerpt(body, question) {
  if (body.length <= 12000) return body;
  const chunks = body.match(/[\s\S]{1,1800}/g);
  const top = chunks
    .map((text, index) => ({ index, score: rank(text, question) + (index === 0 ? 100 : 0), text }))
    .sort((a, b) => b.score - a.score)
    .slice(0, 6)
    .sort((a, b) => a.index - b.index);
  return top.map(x => x.text).join('\n[…]\n');
}
export function options(links, origin, visited, question) {
  const map = new Map();
  for (const l of links) {
    try {
      const url = publicPage(l.url, origin);
      if (visited.has(url) || map.has(url) || new URL(url).search || sensitive(l.label)) continue;
      map.set(url, { url, label: l.label, score: rank(l.label + ' ' + url, question) });
    } catch {
      /* Not a supported navigation. */
    }
  }
  return [...map.values()].sort((a, b) => b.score - a.score).slice(0, 64);
}
const normalize = s => s.replace(/\s+/gu, ' ').trim();
export function sourceMatch(body, quote) {
  return (
    typeof quote === 'string' &&
    normalize(quote).length >= 6 &&
    normalize(quote).length <= 160 &&
    normalize(body).includes(normalize(quote))
  );
}
export async function browse({ WebContentsView, session }, luna, request, signal, progress) {
  const url = publicPage(request.url),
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
        if (req.resourceType === 'mainFrame') allowed = !!publicPage(req.url, origin);
        else allowed = ['stylesheet', 'font'].includes(req.resourceType) && !new URL(req.url).search;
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
      "default-src 'none'; style-src 'self' 'unsafe-inline'; font-src 'self'; form-action 'none'; frame-ancestors 'none'; base-uri 'none'";
    if (details.resourceType === 'mainFrame') headers['Content-Security-Policy'] = [policy];
    cb({ responseHeaders: headers });
  });
  const view = new WebContentsView({
    webPreferences: {
      session: context,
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
  view.setBounds({ x: 0, y: 0, width: 1050, height: 780 });
  const web = view.webContents;
  web.setWindowOpenHandler(() => ({ action: 'deny' }));
  web.on('will-attach-webview', e => e.preventDefault());
  web.on('will-navigate', e => e.preventDefault());
  web.on('login', (e, _details, _auth, cb) => {
    e.preventDefault();
    cb?.();
  });
  web.setAudioMuted(true);
  const close = () => {
    if (!web.isDestroyed()) web.close({ waitForBeforeUnload: false });
  };
  signal.addEventListener('abort', close, { once: true });
  const visited = new Set(),
    pages = [];
  let next = url;
  try {
    for (let i = 0; i < 4; i++) {
      signal.throwIfAborted();
      progress('正在阅读 ' + hostname + ' · 第 ' + (i + 1) + ' 页');
      const timer = setTimeout(() => {
        if (!web.isDestroyed()) web.stop();
      }, 24000);
      try {
        await web.loadURL(next);
      } catch {
        throw new InputError('这个网页未能在只读浏览器里打开。可在自己的浏览器中查看。');
      } finally {
        clearTimeout(timer);
      }
      signal.throwIfAborted();
      const current = publicPage(web.getURL(), origin);
      ensure(!visited.has(current), '页面重复跳转，已停止。');
      visited.add(current);
      const { title, body, links } = await web.executeJavaScriptInIsolatedWorld(1001, [{ code: extract }]);
      ensure(
        body.length >= 24 && !sensitive(title),
        '未读到可核对的网页正文。登录或依赖脚本的页面请在浏览器中查看。',
      );
      const source = excerpt(body, request.question);
      const choices = options(links, origin, visited, request.question);
      const page = { title, url: current };
      pages.push(page);
      signal.throwIfAborted();
      progress('已读取 ' + title, page);
      const result = await luna.readPage(
        {
          question: request.question,
          visited: pages,
          body: source,
          links:
            i === 3
              ? []
              : choices.map(({ label, url }, index) => ({ index, label, path: new URL(url).pathname })),
        },
        signal,
      );
      signal.throwIfAborted();
      if (result.action === 'follow') {
        ensure(
          i < 3 && Number.isSafeInteger(result.index) && choices[result.index],
          '没有找到可以继续阅读的同站链接。',
        );
        next = choices[result.index].url;
        continue;
      }
      const answer = text(result.answer, 4500, '网页回答');
      ensure(!sensitive(answer), '页面包含敏感内容，未显示结果。');
      if (result.action === 'blocked') return { done: false, answer, links: pages };
      ensure(
        result.action === 'answer' && sourceMatch(source, result.quote),
        '回答没有可回读的原文，未当作已完成的结果。',
      );
      return { done: true, answer, links: pages, quote: result.quote };
    }
    throw new InputError('已达到本次阅读上限。');
  } finally {
    signal.removeEventListener('abort', close);
    close();
    await context.clearStorageData().catch(() => {});
    await context.closeAllConnections().catch(() => {});
  }
}
