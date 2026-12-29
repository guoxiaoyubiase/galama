// The pinned Bunny parser only accepts bare asset IDs. The storage owner is
// the local conversation, with no path resolution or reads of original files.
import { digest, sensitive } from '../shared/content.mjs';
import { ensure } from '../shared/spec.mjs';
import { readPathArgument } from '../vendor/minimax/conversation.js';
import { formatMessageTime } from '../vendor/minimax/recall-core.js';

const imagePrefix = 'data:image/png;base64,';
const budget = 96 * 1024 * 1024;
const absent = '这份附件已不可用。请重新添加。';
const valid = id => typeof id === 'string' && /^[a-f0-9-]{36}$/i.test(id);
const meta = row => ({ id: row.id, title: row.title, n: row.n, ts: row.ts, saved: true });

export function retain(db, space, n, id, file) {
  const s = db.settings();
  if (!s.memory || !s.retainAttachments) return;
  ensure(valid(id) && file.name && !sensitive(file.name), '请使用不含敏感内容的附件名。');
  const picture = !!file.image;
  if (picture) ensure(file.image.startsWith(imagePrefix), '请使用 PNG 或 JPEG 图片。');
  else ensure(typeof file.content === 'string' && !sensitive(file.content), '文本可能包含凭证，未保存。');
  const data = picture
    ? Buffer.from(file.image.slice(imagePrefix.length), 'base64')
    : Buffer.from(file.content);
  ensure(data.length <= (picture ? 12 * 1024 * 1024 : 168000), '文件内容过大。');
  const usage = db.get('SELECT coalesce(sum(length(data)),0) AS bytes, count(*) AS count FROM assets');
  ensure(
    usage.bytes + data.length <= budget && usage.count < 256,
    '本机附件已满（96 MiB 或 256 份）。请在文件中移除早期附件或关闭保留后发送。',
  );
  db.run(
    'INSERT INTO assets VALUES(?,?,?,?,?,?,?,?)',
    id,
    space,
    n,
    file.name,
    db.now(),
    Number(picture),
    digest(data),
    data,
  );
}
export function listAssets(db, space) {
  return db.all('SELECT id,n,title,ts FROM assets WHERE space=? ORDER BY n DESC,rowid', space).map(meta);
}
export function openAsset(db, space, id) {
  ensure(valid(id), absent);
  const row = db.get('SELECT * FROM assets WHERE space=? AND id=?', space, id);
  ensure(row && digest(row.data) === row.digest, absent);
  return {
    ...meta(row),
    ...(row.image
      ? { image: imagePrefix + Buffer.from(row.data).toString('base64') }
      : { content: Buffer.from(row.data).toString('utf8') }),
  };
}
export function dropAsset(db, space, id) {
  ensure(valid(id) && db.get('SELECT 1 FROM assets WHERE space=? AND id=?', space, id), absent);
  db.tx(() => {
    db.run('DELETE FROM assets WHERE space=? AND id=?', space, id);
    db.advanceEpoch(space);
  });
}

// A local, explicit attachment question can introduce a bounded set of file
// references. Visibility and retention are checked again at every read.
export function assetReader(db, thread, before, goal, selectIds) {
  if (!goal || !db.settings().retainAttachments) return;
  const files = db.all(
    'SELECT n,id,title,image FROM assets WHERE space=? AND n>? AND n<? ORDER BY n DESC,rowid',
    thread.id,
    thread.since,
    before,
  );
  if (!files.length) return;
  const name = file => goal.toLowerCase().includes(file.title.toLowerCase());
  if (
    !/(附件|原图|截图|上传|发过的图|之前的图|那张图|上次的图|发给你的文件|attach(?:ed|ment)|upload(?:ed)?|screenshot)/iu.test(
      goal,
    ) &&
    !files.some(name)
  )
    return;
  const positions = new Map();
  for (const f of files) {
    f.position = (positions.get(f.n) || 0) + 1;
    positions.set(f.n, f.position);
  }
  const visible = new Map(selectIds([...positions.keys()]).map(m => [m.n, m]));
  const available = files.filter(f => visible.has(f.n)).sort((a, b) => Number(name(b)) - Number(name(a)));
  if (!available.length) return;
  const shown = new Map();
  function exposeFile(f) {
    const { n } = f;
    const id = 'asset_' + f.id;
    shown.set(id, f);
    return {
      asset_id: id,
      file_name: f.title,
      position: f.position,
      message_id: String(n),
      time: formatMessageTime(visible.get(n).ts),
      type: f.image ? 'image' : 'text',
    };
  }
  const items = available.slice(0, 12).map(exposeFile);
  let viewed = 0;
  return {
    items,
    expose: n => available.filter(f => f.n === n).map(exposeFile),
    read(args) {
      const path = readPathArgument('read', args);
      const f = shown.get(path);
      ensure(f && db.settings().retainAttachments && selectIds([f.n]).length, absent);
      const row = openAsset(db, thread.id, f.id);
      const offset = args.offset ?? 0;
      const result = exposeFile(f);
      if (row.image) {
        ensure(offset === 0 && viewed++ < 2, '本轮最多核对两张原图。');
        return { ...result, image: row.image };
      }
      const s = row.content;
      ensure(
        Number.isSafeInteger(offset) &&
          offset >= 0 &&
          offset < Math.max(s.length, 1) &&
          !/[\uDC00-\uDFFF]/u.test(s.charAt(offset)),
        '请用 next_offset 续读附件。',
      );
      let end = Math.min(offset + 7200, s.length);
      if (end < s.length && /[\uDC00-\uDFFF]/u.test(s.charAt(end))) end--;
      return { ...result, text: s.slice(offset, end), offset, next_offset: end < s.length ? end : undefined };
    },
  };
}
