// Public pages in an ephemeral browser. Navigation follows an observed link
// or a verified same-origin GET search. The page cannot execute scripts,
// submit forms, load third-party resources or read the personal profile.
import { openPublic } from './web-page.mjs';
import { setTimeout as delay } from 'node:timers/promises';
import {
  interactiveUrl,
  unsafeRoute,
  rank,
  excerpt,
  webInputs,
  pageActions,
  searchAddress,
  publicPage,
  exploreSite,
} from '../shared/web-policy.mjs';
import { ensure, InputError } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';
import { inspect } from './web-dom.mjs';

function choices(page, current, visited, used, goal, trail, cursor) {
  const origin = new URL(current).origin;
  const links = new Map();
  const inputs = webInputs(goal);
  for (const action of pageActions(goal)) {
    const { kind, label } = action;
    if (kind === 'page') continue;
    const target = kind === 'history' ? trail[cursor + (label === '后退' ? -1 : 1)] : current;
    if (!target || (kind === 'scroll' && !page.viewport)) continue;
    const id = [current, kind, label, action.index, cursor].join('|');
    links.set(id, { kind, label, id, key: kind === 'history' ? -4 : -3, href: target, score: 3000 });
  }
  if (cursor > 0 && visited.size < 5 && exploreSite(goal)) {
    const href = interactiveUrl(trail[cursor - 1], origin);
    const id = [current, 'backtrack', href].join('|');
    links.set(id, { kind: 'backtrack', label: '返回上层文档', id, key: -5, href, score: 2900 });
  }
  const find = inputs.find(
    item => item.kind === 'find' && !used.has([current, 'find', item.label].join('|')),
  );
  if (find && page.body.toLowerCase().includes(find.label.toLowerCase())) {
    const id = [current, 'find', find.label].join('|');
    links.set(id, { kind: 'find', label: find.label, id, key: -2, score: 2000 });
  }
  for (const row of page.controls) {
    try {
      if (sensitive(row.label) || unsafeRoute.test(row.label)) continue;
      const { kind, label, key } = row;
      if (kind === 'siteSearch') {
        const search = inputs.find(
          item => item.kind === kind && !used.has([origin, kind, item.label].join('|')),
        );
        if (!search || visited.size >= 5) continue;
        const href = searchAddress(row.href, row.name, search.label, origin);
        if (visited.has(href)) continue;
        const id = [origin, kind, search.label].join('|');
        if (!links.has(id)) links.set(id, { id, kind, label: search.label, href, key, score: 2500 });
        continue;
      }
      const href = kind === 'expand' || kind === 'section' ? current : interactiveUrl(row.href, origin);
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
  const searches = new Set();
  const validate = (url, origin) =>
    searches.has(url) ? publicPage(url, origin) : interactiveUrl(url, origin);
  const host = await openPublic(context, request, signal, validate);
  let goal = request.goal;
  const pages = [],
    visited = new Set(),
    used = new Set();
  let current,
    view,
    cursor = -1;
  const trail = [];
  // Only the filtered material of a document we deliberately leave via
  // backtrack is needed to compare branches. Keep it in this task only.
  const previous = new Map();
  async function inspectPage(index = -1, term = '', beforeNavigation = false) {
    signal.throwIfAborted();
    ensure(Number.isSafeInteger(index) && index >= -3 && index < 550, '网页选项已过期。');
    // Only a checked numeric index and base64-encoded literal enter the
    // private world. They are data, never selectors or executable fragments.
    const encoded = Buffer.from(term, 'utf8').toString('base64');
    const page = await host.inspect('(' + inspect.toString() + ')(' + index + ',"' + encoded + '")');
    signal.throwIfAborted();
    if (beforeNavigation) {
      ensure(host.current() === current && page?.matched, '网页元素未能回读，未继续访问。');
      // Show the verified control before navigation replaces it.
      host.expose(page.pointer);
      await delay(480, undefined, { signal });
      return;
    }
    ensure(!page?.missing, '本页未找到可见且完整的指定原文。');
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
    host.expose(page.pointer);
    return page;
  }
  async function observe(index, term) {
    const page = await inspectPage(index, term);
    const body = (page.focused ? page.focused + '\n' : '') + excerpt(page.body, goal);
    view = {
      title: page.title,
      url: current,
      body,
      viewport: page.viewport,
      ...(previous.size ? { previous: Array.from(previous.values()).filter(p => p.url !== current) } : {}),
      choices: choices(page, current, visited, used, goal, trail, cursor),
    };
    return view;
  }
  async function visit(url) {
    current = await host.navigate(url);
    ensure(!visited.has(current), '网页跳回了已访问的内容，请手动核对。');
    visited.add(current);
    trail.splice(++cursor, trail.length, current);
    if (trail.length > 24) {
      trail.shift();
      cursor--;
    }
    await observe();
    pages.push({ title: view.title, url: current });
  }
  try {
    progress('正在隔离浏览器打开 ' + host.hostname);
    await visit(host.url);
    return {
      links: pages,
      frame: host.frame,
      get mobile() {
        return host.mobile;
      },
      park() {
        used.clear();
        previous.clear();
        host.rest();
      },
      async renew(nextGoal) {
        used.clear();
        previous.clear();
        pages.length = 0;
        visited.clear();
        visited.add(current);
        goal = nextGoal;
        await observe();
        pages.push({ title: view.title, url: view.url });
        return view;
      },
      async browse(op, value) {
        signal.throwIfAborted();
        if (['find', 'quote', 'scroll', 'mobile'].includes(op)) return host.browse(current, op, value);
        ensure(op === 'back' || op === 'forward' || op === 'reload', '无效的浏览操作。');
        const next = cursor + (op === 'back' ? -1 : op === 'forward' ? 1 : 0);
        const href = trail[next];
        ensure(href, op === 'back' ? '已经是第一页。' : '没有下一页。');
        current = await host.navigate(href);
        ensure(current === href, '历史页面的地址已变化，请重新核对。');
        cursor = next;
        await observe();
      },
      observe: (nextGoal, refresh) => {
        if (!refresh) return view;
        if (goal !== nextGoal) previous.clear();
        goal = nextGoal;
        return observe();
      },
      async perform(choice) {
        const navigation = ['history', 'scroll', 'backtrack'].includes(choice.kind);
        ensure(view.choices.includes(choice) && (navigation || !used.has(choice.id)), '网页选项已过期。');
        const currentPage = await inspectPage();
        const fresh = choices(currentPage, current, visited, used, goal, trail, cursor).find(
          c => c.key === choice.key && c.id === choice.id,
        );
        ensure(fresh?.id === choice.id && fresh?.href === choice.href, '网页选项已改变，已停止。');
        if (!navigation) used.add(choice.id);
        signal.throwIfAborted();
        if (choice.kind === 'history' || choice.kind === 'backtrack') {
          if (choice.kind === 'backtrack' && !previous.has(view.url)) {
            previous.set(view.url, {
              label: '文档 ' + (previous.size + 1),
              title: view.title,
              url: view.url,
              text: view.body.slice(0, 2400),
            });
          }
          current = await host.navigate(choice.href);
          ensure(current === choice.href, '历史页面的地址已发生变化，已停止。');
          cursor += choice.label === '前进' ? 1 : -1;
          await observe();
          return (
            '已' +
            (choice.kind === 'backtrack' ? '返回上层文档' : choice.label) +
            '并回读「' +
            view.title +
            '」。'
          );
        }
        if (choice.kind === 'scroll') {
          const before = currentPage.viewport.top;
          await observe(choice.key, choice.label);
          const { top, bottom } = view.viewport;
          if (top === before) return '已核对滚动位置，当前就在' + (top === 0 ? '页首' : '页底') + '。';
          return '已滚动到' + choice.label + '，当前位置 ' + top + ' / ' + bottom + '。';
        }
        if (choice.kind === 'siteSearch') {
          await inspectPage(choice.key, choice.label, true);
          searches.add(choice.href);
          await visit(choice.href);
          ensure(current === choice.href, '搜索落点发生变化，请手动核对。');
          pages.at(-1).title = '站内搜索 · ' + choice.label;
          return '已填入并回读「' + choice.label + '」，已打开同站搜索结果。';
        }
        if (choice.kind === 'find') {
          await observe(choice.key, choice.label);
          return '已在本页找到并定位「' + choice.label + '」。';
        }
        if (choice.kind === 'follow') {
          await inspectPage(choice.key, '', true);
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
