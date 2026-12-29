import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { attachmentCache } from '../desktop/main/attachments.mjs';
import { textFile, forWorker } from '../desktop/shared/attachments.mjs';
import { plannerInput } from '../desktop/host/luna.mjs';

const csv = (value = '总数\n883') => ({
  file: textFile('样本.csv', Buffer.from(value)),
  meta: { chars: value.length },
});
const photo = i => ({
  file: { name: '样本.png', image: 'data:image/png;base64,' + i },
  meta: { width: 40, height: 35 },
});
test('multiple selections append atomically, refresh IDs on reuse and release only the staged batch', async () => {
  const cache = attachmentCache(),
    space = randomUUID();
  const original = cache.add(space, [csv(), photo('AA==')]);
  const draft = cache.add(space, [csv('总数\n18')]);
  const send = (info, fn = assert.fail) => cache.send({ space, attachment: info.id }, fn);
  assert.notEqual(original.id, draft.id);
  await assert.rejects(send(original), /变化/);
  assert.throws(() => cache.add(space, [csv(), { file: { name: '../a.txt', content: 'no' } }]));
  assert.throws(() => cache.add(space, [csv(), csv(), csv(), csv()]), /6/);
  assert.equal(cache.get(space), draft);
  cache.remove(space, draft.files[1].id);
  assert.equal(cache.remove(space, draft.files[1].id), false);
  const selected = cache.get(space);
  assert.deepEqual(
    selected.files.map(f => f.name),
    ['样本.csv', '样本.csv'],
  );
  await assert.rejects(
    send(selected, () => {
      throw Error('断线');
    }),
    /断线/,
  );
  assert.equal(cache.get(space), selected);
  await send(selected, async upload => {
    assert.deepEqual(
      upload.files.map(f => f.content),
      ['总数\n883', '总数\n18'],
    );
    await assert.rejects(send(selected), /正在发送/);
    const appended = cache.add(space, [csv('待发')]);
    await assert.rejects(send(appended), /正在发送/);
    return { n: 28, saved: false };
  });
  assert.equal(cache.get(space).files.length, 1);
  assert.equal(cache.sent.size, 2);
  const previous = cache.sent.get(selected.files[0].id);
  assert.equal(previous.meta.n, 28);
  assert.equal(previous.file.content, '总数\n883');
  const reused = cache.add(space, [{ file: previous.file, meta: previous.info }]);
  assert.notEqual(reused.files[1].id, previous.info.id);
  cache.clear();
  assert.equal(cache.get(space), undefined);
  assert.equal(cache.sent.size, 0);
});
test('paste and file picker share name, type, content, per-file and combined limits', () => {
  for (const name of [
    '.env',
    'password.txt',
    'a/b.txt',
    '..\\ok.csv',
    'AGENTS.md',
    'NTuser.dat',
    'a.exe',
    'nul.md',
  ])
    assert.throws(() => textFile(name, Buffer.from('ok')), name);
  for (const value of [
    Buffer.from([0x81]),
    Buffer.from([0]),
    Buffer.alloc(97 * 1024),
    Buffer.from('x'.repeat(42001)),
  ])
    assert.throws(() => textFile('a.csv', value));
  const cache = attachmentCache(),
    space = randomUUID();
  assert.throws(() => cache.add(space, [csv('a'.repeat(40000)), csv('b'.repeat(20001))]), /60,000/);
  assert.throws(() => cache.add(space, Array(5).fill(photo('EA=='))), /4 张/);
  assert.equal(cache.get(space), undefined);
  for (let i = 0; i < 4; i++) cache.add(randomUUID(), [csv()]);
  assert.throws(() => cache.add(space, [csv()]), /四个/);
});
test('mixed input uses ordered image blocks, no internal IDs or image data in worker payloads', async () => {
  const cache = attachmentCache(),
    space = randomUUID();
  const a = cache.add(space, [photo('AA=='), csv('first'), photo('BA=='), csv('last')]);
  await cache.send({ space, attachment: a.id }, async upload => {
    const { input } = plannerInput({ userAttachment: upload }, '核对资料', Date.now());
    const [text, ...images] = input[0].content;
    for (const f of a.files) assert.ok(!text.text.includes(f.id));
    assert.ok(!text.text.includes('base64'));
    assert.deepEqual(
      JSON.parse(text.text).userAttachments.map(f => f.imageIndex || f.content),
      [1, 'first', 2, 'last'],
    );
    assert.deepEqual(
      images.map(i => i.image_url),
      [photo('AA==').file.image, photo('BA==').file.image],
    );
    assert.deepEqual(forWorker(upload), { files: [csv('first').file, csv('last').file] });
    assert.equal(forWorker(photo('AA==').file), undefined);
    return { n: 1, saved: true };
  });
});
