import { randomUUID } from 'node:crypto';
import { ensure } from '../shared/spec.mjs';
import { attachmentName, fileLimit } from '../shared/attachments.mjs';

function batch(items) {
  const files = items.map(item => item.info);
  const info = { id: files.length === 1 ? files[0].id : randomUUID(), files };
  const file =
    items.length === 1 ? items[0].file : { files: items.map(({ info, file }) => ({ ...file, id: info.id })) };
  return { info, file, items };
}

// Staging is atomic. A failed selection or send never discards an earlier
// draft, and completing a send cannot erase a concurrent paste.
export function attachmentCache() {
  const drafts = new Map(),
    pending = new Map(),
    sent = new Map();
  function drop(space, ids) {
    const old = drafts.get(space);
    if (!old) return false;
    const rest = old.items.filter(item => !ids.has(item.info.id));
    if (rest.length === old.items.length) return false;
    if (rest.length) drafts.set(space, batch(rest));
    else drafts.delete(space);
    return true;
  }
  function remember(space, { items }, { n, saved }) {
    for (const { file, info } of items) {
      const { id, name: title, thumbnail } = info;
      const size = Buffer.byteLength(file.image || file.content);
      sent.set(id, { space, file, info, meta: { id, saved, ts: Date.now(), n, title, thumbnail }, size });
    }
    while (sent.size > 12 || [...sent.values()].reduce((sum, f) => sum + f.size, 0) > 36 * 1024 * 1024) {
      sent.delete(sent.keys().next().value);
    }
  }
  return {
    sent,
    get: space => drafts.get(space)?.info,
    extracted(space, id) {
      const item = drafts.get(space)?.items.find(x => x.info.id === id && x.info.extracted);
      ensure(item, '附件已移除，请重新选择。');
      return { title: item.info.extracted, content: item.file.content };
    },
    clear() {
      pending.clear();
      drafts.clear();
      sent.clear();
    },
    remove: (space, id) => drop(space, new Set([id])),
    add(space, entries) {
      ensure(typeof space === 'string' && space.length === 36, '请重新打开对话。');
      ensure(
        drafts.has(space) || pending.has(space) || new Set([...drafts.keys(), ...pending.keys()]).size < 4,
        '有四个对话保留着附件，请先发送或移除其中一个。',
      );
      const items = [...(drafts.get(space)?.items || [])];
      const inFlight = pending.get(space)?.items || [];
      ensure(
        entries.length > 0 && items.length + inFlight.length + entries.length <= fileLimit,
        '一条消息最多添加 6 份附件。',
      );
      for (const { file, meta } of entries) {
        items.push({ file, info: { ...meta, name: attachmentName(file.name), id: randomUUID() } });
      }
      const combined = inFlight.concat(items);
      const pictures = combined.filter(i => i.file.image);
      ensure(
        pictures.length <= 4 && pictures.reduce((s, i) => s + i.file.image.length, 0) <= 24 * 1024 * 1024,
        '一条消息最多添加 4 张图片，编码后合计不超过 24 MiB。',
      );
      ensure(
        combined.reduce((s, i) => s + (i.file.content?.length || 0), 0) <= 60000,
        '一条消息的附件文本合计最多 60,000 字。',
      );
      const next = batch(items);
      drafts.set(space, next);
      return next.info;
    },
    async send({ space, attachment }, submit) {
      ensure(!pending.has(space), '正在发送这组附件。');
      const current = drafts.get(space);
      ensure((attachment || undefined) === current?.info.id, '附件已变化，请核对后再次发送。');
      if (!current) return submit();
      drafts.delete(space);
      pending.set(space, current);
      try {
        const result = await submit(current.file);
        if (pending.get(space) === current) remember(space, current, result);
        return result;
      } catch (e) {
        if (pending.get(space) === current) {
          const next = drafts.get(space);
          drafts.set(space, next ? batch(current.items.concat(next.items)) : current);
        }
        throw e;
      } finally {
        if (pending.get(space) === current) pending.delete(space);
      }
    },
  };
}
