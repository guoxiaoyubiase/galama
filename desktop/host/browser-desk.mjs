// Own a small number of dormant, process-local browser groups. A retained
// page is a view, not authority to use a tool. Every subsequent task gets
// a new approval, a fresh observation and an independent abort signal.
import { randomUUID } from 'node:crypto';
import { BrowserTurnContextStore } from '../vendor/minimax/bunny-core.js';
import { affirmative, unquoted } from '../shared/content.mjs';
import { ensure } from '../shared/spec.mjs';
import { interactiveUrl } from '../shared/web-policy.mjs';

const stale = '网页已经切换或关闭，请在当前页面重新发起。';
const timeout = 15 * 60 * 1000;
export function refersToPage(goal) {
  const mask = unquoted(goal);
  if (
    /https?:|file:|www\.|上传|项目|新建文件|发给|草拟|定时|明天|提醒我|不要继续|关闭网页|关闭标签|@computer-use/iu.test(
      mask,
    )
  )
    return false;
  return [
    ...mask.matchAll(
      /当前(?:的)?(?:网页|页[面]?|标签页)|(?:这个|该|刚才的|上次的)(?:网页|页面|标签页)|本页|继续(?:浏览|查阅)(?:刚才|这个)|(?:切换到|切回|回到)第?[一二三四1234]个?标签页|浏览器(?:前进|后退)|\b(?:this|current) (?:web ?page|page|tab)\b/giu,
    ),
  ].some(m => affirmative(mask, m.index));
}
function publicAddress(url) {
  // A generated search query is not a fresh navigation capability.
  const parsed = new URL(url);
  parsed.hash = parsed.search = '';
  return interactiveUrl(parsed.href);
}
export class BrowserDesk {
  #records = new BrowserTurnContextStore();
  #entries = new Map();
  #opening = new Map();
  constructor(previews, update) {
    this.previews = previews;
    this.update = update;
  }
  #record(entry) {
    const { space, surface, local } = entry;
    const view = surface.descriptor();
    const tabs = view.pages || [{ url: view.url, title: view.title, active: true }];
    entry.turn = randomUUID();
    // The upstream UI store shortens addresses for display. Validate the
    // original, complete addresses again for the next approval.
    entry.urls = local ? [] : tabs.map(t => publicAddress(t.url));
    entry.url = local ? undefined : publicAddress(view.url);
    entry.mobile = view.mobile;
    this.#records.record({
      sessionId: space,
      turnId: entry.turn,
      inAppBrowser: {
        visible: !!entry.release,
        selectedTab: true,
        tabs: tabs.map((tab, tabId) => ({
          tabId,
          title: tab.title,
          url: entry.urls[tabId],
          owner: local ? 'user' : 'agent',
          surfaceKind: 'web',
          retention: 'carryover',
          visible: !!tab.active,
          asleep: tab.loaded === false,
        })),
      },
    });
    this.#extend(entry);
  }
  #extend(entry) {
    clearTimeout(entry.idle);
    if (this.#entries.get(entry.space) === entry) {
      this.#entries.delete(entry.space);
      this.#entries.set(entry.space, entry);
    }
    entry.idle = setTimeout(() => {
      if (this.#entries.get(entry.space) === entry) {
        this.close(entry.space).catch(() => {});
        this.update();
      }
    }, timeout);
    entry.idle.unref?.();
  }
  #detach(entry) {
    const key = entry.space;
    this.#entries.delete(key);
    this.#records.clearSession(key);
    clearTimeout(entry.idle);
    entry.release?.();
    entry.release = undefined;
  }
  #current(space, turn) {
    const item = this.#entries.get(space);
    ensure(item && !item.busy && item.turn === turn, stale);
    return item;
  }
  view(space) {
    const entry = this.#entries.get(space);
    if (!entry) return;
    const { tabs } = this.#records.read(space, entry.turn);
    const tab = tabs.find(t => t.visible);
    return {
      turn: entry.turn,
      job: entry.id,
      local: !!entry.local,
      visible: !!entry.release,
      tabs,
      mobile: entry.mobile,
      title: tab?.title || tab?.url,
      busy: !!entry.busy,
    };
  }
  intent(space, input) {
    if (this.#entries.get(space)?.local || !refersToPage(input)) return;
    return this.view(space)?.turn;
  }
  plan(space, turn, goal) {
    const entry = this.#current(space, turn);
    ensure(!entry.local, stale);
    const desk = this.view(space);
    return {
      intentOnly: true,
      reply: '继续使用上次的隔离网页，先核对这次的操作。',
      remember: [],
      steps: [
        {
          kind: 'computer',
          target: 'browser',
          title: '继续浏览 · ' + desk.title.slice(0, 50),
          goal,
          url: entry.url,
          carry: turn,
          mobile: entry.mobile,
          tabList: entry.urls.slice(),
        },
      ],
    };
  }
  async checkout(job, signal) {
    const { payload: p, space } = job;
    const entry = this.#current(space, p.carry);
    ensure(
      !entry.local &&
        p.approved === true &&
        !p.grantId &&
        p.url === entry.url &&
        JSON.stringify(p.tabList) === JSON.stringify(entry.urls),
      stale,
    );
    this.#detach(entry);
    try {
      await entry.surface.renew(p.goal, signal);
      signal.throwIfAborted();
      return entry.surface;
    } catch (e) {
      await entry.surface.dispose();
      throw e;
    }
  }
  #install(entry) {
    // Detach old entries synchronously, before any in-flight view can be
    // admitted again. Each release belongs to exactly one isolated surface.
    const { space } = entry;
    this.close(space).catch(() => {});
    if (this.#entries.size >= 3) this.close(this.#entries.keys().next().value).catch(() => {});
    this.#record(entry);
    this.#entries.set(space, entry);
  }
  async keep(job, surface) {
    if (!surface?.park || !job.payload.approved || job.payload.grantId) return false;
    const controller = new AbortController();
    try {
      await surface.park(controller.signal);
      this.#install({ space: job.space, id: job.id, surface, controller });
      return true;
    } catch {
      controller.abort();
      return false;
    }
  }
  async openLocal(space, load, valid) {
    ensure(!this.#entries.has(space), '请先关闭当前保留的网页。');
    ensure(!this.#opening.has(space), '请在已打开的选择器中选取文件。');
    const controller = new AbortController();
    this.#opening.set(space, controller);
    let surface;
    try {
      surface = await load(controller.signal);
      if (!surface) return false;
      ensure(!controller.signal.aborted && valid() && !this.#entries.has(space), stale);
      this.#opening.delete(space);
      const entry = { space, id: randomUUID(), local: true, surface, controller };
      this.#install(entry);
      entry.release = this.previews.retained(entry);
      return true;
    } catch (error) {
      controller.abort();
      await surface?.dispose();
      throw error;
    } finally {
      if (this.#opening.get(space) === controller) this.#opening.delete(space);
    }
  }
  async control({ space, turn, op, value }) {
    const entry = this.#current(space, turn);
    if (op === 'close') return this.close(space);
    if (op === 'hide' || op === 'show') {
      this.#extend(entry);
      entry.release?.();
      entry.release = op === 'show' ? this.previews.retained(entry) : undefined;
      return;
    }
    ensure(entry.release, '请先打开保留的网页。');
    entry.busy = true;
    this.#extend(entry);
    try {
      const result = await entry.surface.browse(op, value);
      ensure(this.#entries.get(space) === entry, stale);
      if (op !== 'quote') {
        if (op !== 'scroll' && op !== 'find') {
          entry.release();
          entry.release = this.previews.retained(entry);
        }
        this.#record(entry);
      }
      return result;
    } finally {
      entry.busy = false;
    }
  }
  async close(space) {
    this.#opening.get(space)?.abort();
    this.#opening.delete(space);
    const entry = this.#entries.get(space);
    if (!entry) return;
    this.#detach(entry);
    entry.controller.abort();
    await entry.surface.dispose();
  }
  async clear() {
    await Promise.allSettled([...this.#entries.keys(), ...this.#opening.keys()].map(key => this.close(key)));
  }
}
