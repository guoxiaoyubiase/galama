import test from 'node:test';
import assert from 'node:assert/strict';
import { tabs } from '../desktop/main/web-tabs.mjs';
import { citedPages } from '../desktop/host/computer.mjs';
import { approvedPages, requestedTabs, pageActions, exploreSite } from '../desktop/shared/web-policy.mjs';
import { validatePlan } from '../desktop/host/luna.mjs';
import { remaining, eligible, readbackPlan } from '../desktop/host/control-policy.mjs';
const url = 'https://docs.python.org/3.13/library/math.html',
  second = 'https://www.python.org/about/';
const goal = '@browser-use 分别打开 ' + url + ' 和 ' + second + '，滚动到页底，切回第一个标签页。对比标题。';
const pages = [url, second];
test('only approved literal public pages become tabs, never an address copied from a site', () => {
  assert.deepEqual(approvedPages(url, goal), pages);
  assert.deepEqual(requestedTabs('对比 ' + url + ' 「' + second + '」'), []);
  assert.deepEqual(requestedTabs('对比 ' + url + ' ，不要访问 ' + second), []);
  assert.deepEqual(requestedTabs('只看 ' + url + ' ，资料中提到了 ' + second), []);
  assert.throws(() => approvedPages(second, goal), /第一个/);
  assert.throws(() => approvedPages(url, goal + ' 站内搜索「Claude」'), /搜索/);
  assert.throws(() => approvedPages(url, goal + ' https://127.0.0.1/'));
  assert.throws(
    () => approvedPages(url, goal + ' https://python.org/a https://python.org/b https://python.org/c'),
    /四个/,
  );
  assert.throws(() => approvedPages(url, goal + ' https://example.org/account/'));
  const plan = validatePlan(
    JSON.stringify({
      reply: '开始',
      steps: pages.map(url => ({ kind: 'browse', url, question: '标题' })),
      remember: [],
    }),
    goal,
  );
  assert.equal(plan.steps.length, 1);
  assert.equal(plan.steps[0].target, 'browser');
  assert.equal(plan.steps[0].goal, goal);
});
test('scrolling, tab switches and history require ordered receipts and cannot satisfy a click', () => {
  const line = goal + ' 点击「More」，返回上一页。不要往上滚动。';
  const plan = readbackPlan({ target: 'browser', goal: line });
  const steps = [
    ['page', '标签页 2'],
    ['scroll', '页底'],
    ['page', '标签页 1'],
    ['click', 'More'],
    ['history', '后退'],
  ].map(([kind, label]) => ({ kind, label }));
  assert.deepEqual(plan.named, steps);
  assert.deepEqual(pageActions('「往下滚动」不要滚动到页首'), []);
  assert.equal(eligible(steps[1], remaining(plan, [])), false);
  assert.equal(eligible(steps[1], remaining(plan, [steps[0]])), true);
  assert.deepEqual(remaining(plan, steps).named, []);
  assert.equal(eligible(steps[2], remaining(plan, steps)), false);
  assert.equal(remaining({ clicks: 1, named: [] }, steps).clicks, 1);
});
test('changing tabs keeps live surfaces, isolates controls and monotonically orders frame sequences', async () => {
  const calls = [],
    closed = [];
  const open = async (_, { url }) => {
    const view = { title: url, url, body: 'content of ' + url, choices: [{ kind: 'expand', label: 'Form' }] };
    calls.push(url);
    return {
      observe: async () => view,
      links: [{ url }],
      dispose: () => closed.push(url),
      frame: async since => (since === 1 ? { same: true } : { sequence: 1, bytes: Buffer.from(url) }),
    };
  };
  const signal = new AbortController().signal;
  await assert.rejects(
    tabs({}, { url, goal }, signal, () => {}, open),
    /重新确认/,
  );
  assert.equal(calls.length, 0);
  const view = await tabs({}, { url, goal, pages }, signal, () => {}, open);
  const first = await view.observe();
  assert.equal((await view.frame(0)).sequence, 1);
  await view.perform(first.choices.at(-1));
  const next = await view.observe();
  assert.equal(next.url, second);
  assert.equal(next.previous[0].url, url);
  await assert.rejects(view.perform(first.choices[0]), /已变化/);
  assert.equal((await view.frame(1)).sequence, 2);
  assert.deepEqual(await view.frame(2), { same: true });
  await view.perform(next.choices.at(-1));
  assert.equal((await view.frame(2)).sequence, 3);
  assert.deepEqual(calls, pages);
  assert.deepEqual(
    view.links.map(t => t.url),
    pages,
  );
  await view.dispose();
  assert.deepEqual(closed, pages);
});

test('native scrolling is ordered, named and never inferred from a field value or negative request', () => {
  const plan = goal => readbackPlan({ target: 'window', goal });
  const goal = '将列表「文章」滚到底部，选择列表项「星河札记」，再把列表「文章」滚到顶部。';
  const steps = plan(goal);
  assert.deepEqual(steps.named, [
    { kind: 'scrollBottom', label: '文章' },
    { kind: 'item', label: '星河札记' },
    { kind: 'scrollTop', label: '文章' },
  ]);
  assert.equal(eligible({ kind: 'scrollTop', label: '文章' }, steps), false);
  assert.equal(eligible({ kind: 'scrollBottom', label: '商品' }, steps), false);
  assert.equal(eligible({ kind: 'scrollBottom', label: '文章' }, steps), true);
  assert.equal(eligible({ kind: 'item', label: '星河札记' }, remaining(steps, [steps.named[0]])), true);
  assert.equal(plan('不要把列表「文章」滚到底部。请读取状态').named.length, 0);
  assert.equal(
    plan('在正文写入“列表「文章」滚到底部”，不要选择列表项「星河札记」').named.some(
      x => x.kind === 'item' || x.kind === 'scrollBottom',
    ),
    false,
  );
});

test('only a user-directed search may return to a parent, and no extra links after a literal click', () => {
  const explore = '请在 ' + url + ' 自主查找数学和统计文档';
  assert.ok(exploreSite(explore));
  assert.ok(exploreSite(explore + '，分别引用文档中的原文。'));
  assert.equal(exploreSite(explore + '，别返回上级。'), false);
  for (const value of [
    '只读本页，帮我查找',
    '「自主查找」',
    '不要帮我查找',
    explore + '，不要返回',
    explore + '。点击「A」',
    goal,
  ])
    assert.equal(exploreSite(value), false, value);
  const options = { kind: 'follow', label: 'A' };
  const literal = readbackPlan({ goal: '点击「A」', target: 'browser' });
  assert.equal(eligible(options, remaining(literal, [])), true);
  assert.equal(eligible({ kind: 'follow', label: 'B' }, remaining(literal, [options])), false);
  for (const value of ['只读本页', '请不要点击任何链接', 'only read this page', '不要离开本页'])
    assert.equal(
      eligible(options, remaining(readbackPlan({ goal: value, target: 'browser' }), [])),
      false,
      value,
    );
  assert.ok(eligible(options, remaining(readbackPlan({ goal: explore, target: 'browser' }), [])));
});
test('tabs must each carry their own evidence. Unrelated exploration branches can be omitted', () => {
  const links = [{ url }, { url: second }];
  const current = 'Tools for the standard library';
  const text = 'Return the floor of x';
  const view = { url: second, previous: [{ label: 'A', url, text }] };
  const plan = { otherQuotes: { A: text } };
  assert.deepEqual(
    citedPages(links, view, plan, current).map(p => p.quote),
    [text, current],
  );
  for (const evidence of ['Too short', current, 'Return the […] floor of x'])
    assert.throws(() => citedPages(links, view, { otherQuotes: { A: evidence } }, current), /原文/);
  const empty = { otherQuotes: { A: '' } };
  assert.deepEqual(
    citedPages(links, view, empty, current).map(p => p.quote),
    [undefined, current],
  );
  view.pages = links.map(p => ({ ...p, loaded: true }));
  assert.throws(() => citedPages(links, view, empty, current));
  assert.throws(() => citedPages(links.slice(1), view, plan, current));
  assert.throws(() =>
    citedPages(links, { ...view, previous: [{ label: 'A', url: second, text }] }, plan, current),
  );
  assert.throws(() =>
    citedPages(
      links,
      { ...view, pages: [...view.pages, { url: 'https://example.com/', loaded: true }] },
      plan,
      current,
    ),
  );
});
