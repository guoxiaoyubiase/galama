// One browser task can compare explicit destinations. Each tab owns its
// own isolated partition, navigation state, observed controls and viewport.
import { approvedPages, excerpt } from '../shared/web-policy.mjs';
import { ensure } from '../shared/spec.mjs';
import { interactive } from './interactive.mjs';

export async function tabs(context, request, signal, progress, open = interactive) {
  const urls = approvedPages(request.url, request.goal);
  ensure(
    urls.length === 1 || JSON.stringify(request.pages) === JSON.stringify(urls),
    '需要重新确认所有要访问的网址。',
  );
  if (urls.length === 1) return open(context, request, signal, progress);
  const windows = new Map();
  const read = new Set();
  let active = 0,
    goal = request.goal,
    view,
    revision = 0,
    sequence = 0,
    local = 0;
  const current = () => windows.get(active);
  const label = i => '标签页 ' + (i + 1);
  function compose() {
    const choices = [...current().view.choices];
    const pages = urls.map((url, i) => {
      const page = windows.get(i)?.view;
      if (i !== active) choices.push({ kind: 'page', key: i, label: label(i) });
      return {
        label: label(i),
        url: page?.url || url,
        title: page?.title,
        active: i === active,
        loaded: !!page,
      };
    });
    // Carry enough evidence to compare tabs. The other pages are already
    // filtered locally. The Host checks each quote against its own text.
    const previous = Array.from(windows, ([i, tab]) =>
      i === active || !read.has(i)
        ? null
        : {
            label: label(i),
            title: tab.view.title,
            url: tab.view.url,
            text: excerpt(tab.view.body, goal).slice(0, 3200),
          },
    ).filter(Boolean);
    view = { ...current().view, pages, previous, choices };
    return view;
  }
  async function activate(index, manual = false) {
    signal.throwIfAborted();
    if (!windows.has(index)) {
      const surface = await open(
        context,
        { url: urls[index], goal, mobile: request.mobile === true },
        signal,
        progress,
      );
      windows.set(index, { surface });
    }
    const tab = windows.get(index);
    tab.view =
      !read.has(index) && tab.view && !manual && tab.surface.renew
        ? await tab.surface.renew(goal)
        : await tab.surface.observe(goal, !!tab.view || goal !== request.goal);
    if (!manual) read.add(index);
    signal.throwIfAborted();
    active = index;
    revision++;
    local = 0;
    compose();
  }
  async function dispose() {
    revision++;
    const all = [...windows.values()];
    windows.clear();
    await Promise.allSettled(all.map(t => t.surface.dispose()));
  }
  try {
    await activate(0);
  } catch (error) {
    await dispose();
    throw error;
  }
  return {
    get links() {
      return Array.from(read).flatMap(i => windows.get(i).surface.links);
    },
    get mobile() {
      return current().surface.mobile;
    },
    park() {
      for (const tab of windows.values()) tab.surface.park();
      read.clear();
    },
    async renew(next) {
      goal = next;
      read.clear();
      await activate(active);
      return view;
    },
    async browse(op, value) {
      if (op === 'tab') {
        ensure(Number.isSafeInteger(value) && windows.has(value), '这个标签尚未打开。');
        await activate(value, true);
        return;
      }
      const tab = current();
      const result = await tab.surface.browse(op, value);
      if (op !== 'quote') {
        tab.view = await tab.surface.observe();
        compose();
        revision++;
        local = 0;
      }
      return result;
    },
    async observe(next, refresh) {
      if (!refresh) return view;
      goal = next;
      current().view = await current().surface.observe(goal, true);
      return compose();
    },
    async perform(choice) {
      ensure(view.choices.includes(choice), '网页选项已变化。');
      if (choice.kind === 'page') {
        const existed = windows.has(choice.key);
        await activate(choice.key);
        return '已' + (existed ? '切回' : '打开') + label(active) + '，已回读「' + view.title + '」。';
      }
      const receipt = await current().surface.perform(choice);
      current().view = await current().surface.observe();
      compose();
      return receipt;
    },
    async frame(since) {
      const epoch = revision;
      const result = await current().surface.frame(since === sequence ? local : 0);
      if (epoch !== revision || signal.aborted) return { waiting: true };
      if (!result.bytes) return result;
      if (local !== result.sequence) {
        local = result.sequence;
        sequence++;
      }
      return { ...result, sequence };
    },
    dispose,
  };
}
