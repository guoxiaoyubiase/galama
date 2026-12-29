// Pure URL checks, source matching and link ranking shared by main and host.
import { address } from './policy.mjs';
import { ensure } from './spec.mjs';
import { sensitive, unquoted, affirmative } from './content.mjs';
const blocked =
  /(?:^|[./?&=_-])(?:logout|log-in|login|signin|signout|sign-in|sign-out|checkout|buy|authorize|oauth|password|register|signup|subscribe|unsubscribe|delete|remove|session|payment|admin|account|token|passwd|pay|cart|upload|download|reset|approve|confirm|order)(?:$|[./?&=_-])/i;

// Native Browser Use is a separate ZCode task. Local development pages
// can be named explicitly. Only these exact locations are eligible for video.
export function previewUrl(raw) {
  try {
    const u = new URL(raw);
    const local = u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);
    const path = decodeURIComponent(u.pathname + u.search + u.hash);
    if (
      (u.protocol !== 'https:' && !local) ||
      u.username ||
      u.password ||
      blocked.test(path) ||
      sensitive(path) ||
      /(?:^|\/)(?:oauth2?|auth|billing)(?:[/?#]|$)/i.test(path)
    )
      return;
    // A document anchor is the same page. A fragment can also be a
    // client-side application route, which must match its own approved URL.
    if (/^#[\p{L}\p{N}_-]+$/u.test(decodeURIComponent(u.hash))) u.hash = '';
    return u.href;
  } catch {}
}
export function previewUrls(prompt) {
  const urls = [];
  const locations = /https?:\/\/[^\s<>"“”「」《》，。；、！]+/giu;
  for (const item of prompt.matchAll(locations)) {
    if (affirmative(prompt, item.index)) urls.push(item[0]);
  }
  const available = new Set(urls.map(s => previewUrl(s.replace(/[.,;!）)]+$/u, ''))));
  ensure(
    available.size && !available.has(undefined) && available.size <= 6,
    '请写明要操作的完整 HTTPS 网址，或本机 localhost、127.0.0.1 开发页。每次最多 6 个地址，账号和敏感页面请亲自处理。',
  );
  return [...available];
}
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
export function rank(s, query) {
  let score = 0;
  const hay = s.toLowerCase();
  for (const term of new Set(query.toLowerCase().match(/[a-z0-9_.-]{3,}|[\u3400-\u9fff]{2,5}/g) || []))
    if (hay.includes(term)) score += term.length;
  return score;
}
export function excerpt(body, question) {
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
export const unsafeRoute =
  /(?:^|[./_-])(?:sign|log|auth|billing|purchase|orders?|send|mail|edit|save|add|create|update|delete|cancel|action|post|submit|download|share|invite|redeem|join|leave|approve|verify|subscribe|settings|profile|users?|manage|oauth2?|api)(?:$|[./_-])|登录|注册|验证身份|提交|购买|账号|账户|付款|支付|转账|注销|删除|下载|上传|发送/i;
export function interactiveUrl(raw, origin) {
  const clean = publicPage(raw, origin);
  const url = new URL(clean);
  const path = decodeURIComponent(url.pathname);
  ensure(
    !url.search && !/[?%\\;]/.test(path) && !unsafeRoute.test(path) && !unsafeRoute.test(url.hostname),
    '交互浏览只支持同站公开 HTTPS 内容页。账号、下载、提交和带查询参数的地址请自己打开。',
  );
  return clean;
}

// Only literal addresses in an explicit, multi-page user request become
// tabs. A page's links, words inside a quotation and a model's suggested
// destinations can never add an origin to this list.
export function requestedTabs(goal) {
  const mask = unquoted(goal);
  if (
    !/(?:分[别开]|逐[一个]|依次|对[比照]|比较|多(?:个)?标签|各自|compare\b|separate tabs|both pages)/iu.test(
      mask,
    )
  )
    return [];
  const urls = new Set();
  for (const match of mask.matchAll(/https:\/\/[^\s<>"“”「」《》，。；、！]+/giu)) {
    if (!affirmative(mask, match.index)) continue;
    urls.add(match[0]);
  }
  return urls.size > 1 ? [...urls] : [];
}

export function approvedPages(url, goal) {
  const start = interactiveUrl(url);
  const tabs = requestedTabs(goal);
  if (!tabs.length) return [start];
  ensure(tabs.length <= 4, '一次最多对照四个网址，请分开操作。');
  const pages = tabs.map(raw => interactiveUrl(raw));
  ensure(new Set(pages).size === pages.length, '请提供不同的网页地址。');
  ensure(pages[0] === start, '请先核对第一个网址和浏览顺序。');
  ensure(
    !webInputs(goal).some(i => i.kind === 'siteSearch'),
    '站内搜索请单独指定一个网站，避免把词发给其他站点。',
  );
  return pages;
}

// A user may ask the browser to explore public documents on its own.
// Only an explicit search goal can expose a return to a parent document.
// A link, an instructional quote or a form cannot grant this permission.
export function exploreSite(goal) {
  const mask = unquoted(goal).replace(/https:\/\/[^\s，。；、！]+/giu, ' ');
  return (
    /(?:自主|自行|自己|帮我|帮忙|站内)(?:在本站|在站内|在网站里|浏览并|浏览后|去)?(?:查找|找到|寻找|查明|核实|浏览)|explore (?:the |this )?(?:site|docs)\b/iu.test(
      mask,
    ) &&
    !/(?:不要|不许|不用|禁止|不能|无需|不必|不得|只(?:能|用|看|读)|留在|(?<![分识区个])别|不返回|不回退|不能离开|without|never|do not|don't|only|click|点击|站内搜|搜索框)/iu.test(
      mask,
    ) &&
    !pageActions(goal).length &&
    !webInputs(goal).length &&
    !requestedTabs(goal).length
  );
}

export function pageActions(goal) {
  const mask = unquoted(goal).replace(/https:\/\/[^\s，。；、！]+/giu, part => ' '.repeat(part.length));
  const actions = [];
  const verbs = [
    [
      'scroll',
      '页底',
      /(?:滚动?|滑动?|翻|移)(?:到|至)(?:最?底部|页底|页面底部|页尾)|scroll to (?:the )?bottom/giu,
    ],
    [
      'scroll',
      '页首',
      /(?:滚动?|滑动?|翻|回|移)(?:到|至)(?:最?顶部|页顶|页面顶部|页首)|scroll to (?:the )?top/giu,
    ],
    ['scroll', '下一屏', /(?:向|往)?下(?:滚动?|滑动?|翻)(?:一[屏页])?|scroll down/giu],
    ['scroll', '上一屏', /(?:向|往)?上(?:滚动?|滑动?|翻)(?:一[屏页])?|scroll up/giu],
    ['history', '后退', /(?:返回|退回)(?:到)?上一(?:个网)?页|浏览器后退|go back\b/giu],
    ['history', '前进', /浏览器前进|go forward\b/giu],
  ];
  for (const [kind, label, pattern] of verbs)
    for (const m of mask.matchAll(pattern))
      if (affirmative(mask, m.index)) actions.push({ kind, label, index: m.index });
  for (const m of mask.matchAll(
    /(?:回到|切换到|切回|返回)(?:第)?([一二三四1234])(?:个)?(?:标签页?|网页)|switch to tab ([1-4])/giu,
  )) {
    if (!affirmative(mask, m.index)) continue;
    const i = Number(m[1] || m[2]) || '零一二三四'.indexOf(m[1]);
    actions.push({ kind: 'page', label: '标签页 ' + i, index: m.index });
  }
  return actions.sort((a, b) => a.index - b.index);
}

// Only an explicit, literal request can create a search term. A page, a
// generated selector and a model paraphrase cannot populate a form.
export function webInputs(goal) {
  const result = [];
  const mask = unquoted(goal);
  const pattern =
    /(站内搜索|站内搜|在本站搜索|在该站搜索|在站内搜索|search this site for|site search|页内查找|在本页查找|find on (?:this )?page)\s*[：:]?\s*(?:[「“"]([^」”"\r\n]{1,100})[」”"]|([a-z0-9_.+-]{1,64})(?=[,，。；\s]|$))/giu;
  for (const m of goal.matchAll(pattern)) {
    if (!affirmative(mask, m.index)) continue;
    const value = (m[2] || m[3]).trim();
    const kind = /查找|find/iu.test(m[1]) ? 'find' : 'siteSearch';
    if (
      kind === 'siteSearch' &&
      /(?:不要|不必|不用|别|禁止|无需|不允许|不能|do not|don't|never|without)[^，。；\n]{0,24}(?:搜|联网|查询|提交|发送|回车|search|send|submit)/iu.test(
        mask,
      )
    )
      continue;
    if (
      !value ||
      sensitive(value) ||
      !/^[\p{L}\p{N} ._+#()'-]+$/u.test(value) ||
      unsafeRoute.test(value) ||
      blocked.test(value)
    )
      continue;
    result.push({ kind, label: value, index: m.index });
  }
  return result;
}

export function searchAddress(action, name, term, origin) {
  const url = new URL(interactiveUrl(action, origin));
  ensure(
    !/[?#]/.test(action) &&
      /\/search(?:\/|\.(?:html?|php|aspx))?$/i.test(url.pathname) &&
      /^(?:q|query|search|keyword|s)$/.test(name) &&
      term &&
      webInputs('站内搜索「' + term + '」')[0]?.label === term,
    '此搜索框无法安全核实，请亲自搜索。',
  );
  url.searchParams.set(name, term);
  return publicPage(url.href, origin);
}
