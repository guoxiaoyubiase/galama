// A mounted chat is not necessarily being read. The user may be on an
// earlier page, viewing a dialog, or reading a different app. The main
// process also checks foreground window ownership before accepting receipts.
import { $, safely } from './dom.js';
import { act } from './bridge.js';

export function trackReading(ui) {
  const { hist } = ui,
    button = $('unread');
  let timer, first;
  function schedule() {
    clearTimeout(timer);
    timer = setTimeout(observe, 320);
  }
  function observe() {
    const state = ui.state;
    if (!state || document.hidden || $('sheet').open || $('chat').inert) return;
    const space = state.space.id;
    const current = state.spaces.find(row => row.id === space);
    if (!current?.unread) {
      button.hidden = true;
      return;
    }
    const box = hist.getBoundingClientRect();
    const seen = [];
    for (const m of state.messages) {
      if (m.unreadRev == null) continue;
      const el = $('thread').querySelector('[data-n="' + m.n + '"]');
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const shown = Math.min(rect.bottom, box.bottom - 5) - Math.max(rect.top, box.top + 10);
      if (rect.height > 0 && shown >= Math.min(48, rect.height * 0.6)) seen.push([m.n, m.ts, m.unreadRev]);
    }
    first = current.firstUnread;
    button.hidden = seen.length === current.unread;
    button.textContent = current.unread + ' 条未读';
    if (seen.length) act('seen', { space, seen }).catch(() => {});
  }
  button.onclick = safely(async () => {
    if (!first) return;
    ui.seek(ui.state.space.id, first);
    await ui.refresh();
    schedule();
  });
  hist.addEventListener('scroll', schedule, { passive: true });
  window.addEventListener('focus', schedule);
  window.addEventListener('resize', schedule);
  document.addEventListener('visibilitychange', schedule);
  $('sheet').addEventListener('close', schedule);
  return () => {
    if (ui.state?.spaces.find(row => row.id === ui.state.space.id)?.firstUnread !== first)
      button.hidden = true;
    schedule();
  };
}
