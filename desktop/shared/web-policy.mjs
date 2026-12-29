// Pure URL checks, source matching and link ranking shared by main and host.
import { address } from './policy.mjs';
import { ensure } from './spec.mjs';
import { sensitive, unquoted, affirmative } from './content.mjs';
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
