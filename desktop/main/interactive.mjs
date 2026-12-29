// Public pages only. The page has no script execution, forms, external
// subresources, personal profile or model-supplied URLs. A navigation always
// comes from an observed link; disclosure and anchor moves stay in the DOM.
import { openPublic } from './web-page.mjs';
import { interactiveUrl, unsafeRoute, rank, excerpt } from '../shared/web-policy.mjs';
import { ensure, InputError } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';
// This function runs in a private world. The only input for a mutation is
// a numeric identifier bound to a real Node from the preceding observation.
function inspect(index) {
  const clean = s => (s || '').replace(/\s+/gu, ' ').trim();
  const visible = el => el?.getClientRects().length && getComputedStyle(el).visibility === 'visible';
  const target = a => {
    try {
      const url = new URL(a.href);
      if (url.origin !== location.origin || url.pathname !== location.pathname || !url.hash) return null;
      return document.getElementById(decodeURIComponent(url.hash.slice(1)));
    } catch {
      return null;
    }
  };
  const unsafe = () =>
    !!document.querySelector(
      'input[type=password],input[autocomplete^="cc-"],input[autocomplete="one-time-code"]',
    );
  if (unsafe()) return null;
  let focus;
  if (index >= 0) {
    const old = globalThis.galamaNodes?.[index];
    globalThis.galamaNodes = undefined;
    if (
      !old ||
      !old.el.isConnected ||
      !visible(old.el) ||
      clean(old.el.innerText) !== old.label ||
      old.el.href !== old.href
    )
      return null;
    if (old.kind === 'expand') {
      const box = old.el.parentElement;
      if (box?.localName !== 'details' || box.open) return null;
      box.open = true;
      if (!box.open || !visible(box)) return null;
      focus = box;
    } else if (old.kind === 'section') {
      focus = target(old.el);
      if (!visible(focus)) return null;
    } else return null;
    focus.scrollIntoView({ block: 'start', behavior: 'instant' });
    const bounds = focus.getBoundingClientRect();
    if (bounds.top >= innerHeight || bounds.bottom < 0) return null;
  }
  const body = document.querySelector('main,[role=main],article,.document') || document.body;
  if (!body) return null;
  const nodes = [];
  for (const el of document.querySelectorAll('a[href],details:not([open]) > summary:first-of-type')) {
    if (!visible(el) || el.closest('form,[contenteditable=true]') || el.hasAttribute('download')) continue;
    const label = clean(el.innerText);
    if (!label || label.length > 130 || (el.href || '').length > 2048) continue;
    const kind = el.localName === 'summary' ? 'expand' : target(el) ? 'section' : 'follow';
    nodes.push({ el, label, kind, href: el.href });
    if (nodes.length >= 550) break;
  }
  globalThis.galamaNodes = nodes;
  const focused = focus && clean((focus.innerText?.length > 80 ? focus : focus.parentElement)?.innerText);
  return {
    title: clean(document.title).slice(0, 160),
    body: body.innerText.slice(0, 160000),
    focused: focused?.slice(0, 3500),
    controls: nodes.map(({ label, kind, href }, key) => ({ key, label, kind, href })),
  };
}

function choices(page, current, visited, used, goal) {
  const origin = new URL(current).origin;
  const links = new Map();
  for (const row of page.controls) {
    try {
      if (sensitive(row.label) || unsafeRoute.test(row.label)) continue;
      const { kind, label, key } = row;
      const href = kind === 'expand' ? current : interactiveUrl(row.href, origin);
      if (kind === 'follow' && (visited.has(href) || visited.size >= 5)) continue;
      const id = [current, kind, href, label].join('|');
      if (links.has(id) || used.has(id)) continue;
      links.set(id, {
        kind,
        label,
        key,
        href,
        id,
        score: rank(label + ' ' + href, goal) + (kind === 'expand' ? 2 : 0),
      });
    } catch {
      /* Unavailable destination. */
    }
  }
  return [...links.values()].sort((a, b) => b.score - a.score).slice(0, 64);
}

export async function interactive(context, request, signal, progress) {
  const host = await openPublic(context, request, signal, interactiveUrl);
  const pages = [],
    visited = new Set(),
    used = new Set();
  let current, view;
  async function inspectPage(index = -1) {
    signal.throwIfAborted();
    ensure(Number.isSafeInteger(index) && index >= -1 && index < 550, '网页选项已过期。');
    // Source and index are local constants and numbers. Never execute text
    // from a website, the model or the user's message.
    const page = await host.inspect('(' + inspect.toString() + ')(' + index + ')');
    signal.throwIfAborted();
    ensure(
      host.current() === current && page && page.body.length >= 6,
      '网页已变化，含敏感表单或无法读取。请手动核对。',
    );
    // Long manuals sometimes contain examples of secret fields. Drop the
    // entire lines and neighbors locally. Abort on any remaining match,
    // including a credential split across line boundaries.
    if (sensitive(page.body)) {
      const lines = page.body.split(/\r?\n/),
        blocked = lines.map(sensitive);
      page.body = lines
        .map((line, i) => (blocked[i] || blocked[i - 1] || blocked[i + 1] ? '[…]' : line))
        .join('\n');
    }
    ensure(![page.title, page.body, page.focused || ''].some(sensitive), '网页可能含敏感信息，已停止。');
    return page;
  }
  async function observe(index) {
    const page = await inspectPage(index);
    const body = (page.focused ? page.focused + '\n' : '') + excerpt(page.body, request.goal);
    view = {
      title: page.title,
      url: current,
      body,
      choices: choices(page, current, visited, used, request.goal),
    };
    return view;
  }
  async function visit(url) {
    current = await host.navigate(url);
    ensure(!visited.has(current), '网页跳回了已访问的内容，请手动核对。');
    visited.add(current);
    await observe();
    pages.push({ title: view.title, url: current });
  }
  try {
    progress('正在隔离浏览器打开 ' + host.hostname);
    await visit(host.url);
    return {
      links: pages,
      observe: () => view,
      async perform(choice) {
        ensure(view.choices.includes(choice) && !used.has(choice.id), '网页选项已过期。');
        const currentPage = await inspectPage();
        const fresh = choices(currentPage, current, visited, used, request.goal).find(
          c => c.key === choice.key,
        );
        ensure(fresh?.id === choice.id, '网页选项已改变，已停止。');
        used.add(choice.id);
        signal.throwIfAborted();
        if (choice.kind === 'follow') {
          await visit(choice.href);
          return '已打开并回读「' + view.title + '」';
        }
        const before = view.body;
        await observe(choice.key);
        if (choice.kind === 'expand' && before === view.body)
          throw new InputError('展开后未读到新增内容，请手动查看网页。');
        return (choice.kind === 'section' ? '已定位并回读' : '已展开并回读') + '「' + choice.label + '」';
      },
      dispose: host.dispose,
    };
  } catch (e) {
    await host.dispose();
    throw e;
  }
}
