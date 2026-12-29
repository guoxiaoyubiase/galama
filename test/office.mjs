// Round-trip our own deliveries and independent condensed fixtures through
// the Windows 3.5 / 4.x reader. Only generated text ever enters this test.
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { Native, toolchain } from '../desktop/host/native.mjs';
import { encode } from '../desktop/host/documents.mjs';
import { selectedText } from '../desktop/host/files.mjs';
import { attachmentCache } from '../desktop/main/attachments.mjs';

const folder = await mkdtemp(join(tmpdir(), 'galama-office-test-'));
const opts = { cwd: folder, windowsHide: true, timeout: 22000 };
const reader = new Native();
try {
  const data = JSON.parse(
    execFileSync('python', [fileURLToPath(new URL('./office-fixtures.py', import.meta.url))], opts),
  );
  const word = encode('word', '林地 & 鸟类\n棕头鸦雀\t17');
  const sheet = encode('sheet', '组别\t数量\n蒲公英\t335');
  let compilers = 0;
  for (const version of ['v3.5', 'v4.0.30319']) {
    const cc = await toolchain(version).catch(() => null);
    if (!cc) continue;
    const exe = join(folder, 'Reader-' + version + '.exe');
    execFileSync(cc.csc, ['/out:' + exe, ...cc.args], opts);
    const read = (type, key) => {
      const result = spawnSync(exe, ['document', type], { ...opts, input: Buffer.from(data[key], 'base64') });
      if (result.error) throw result.error;
      if (result.status)
        assert.equal(result.stdout.length, 0, 'rejected documents must not leak partial text');
      return result.status ? null : result.stdout.toString('utf8');
    };
    assert.equal(read('docx', 'word'), 'A & 正文');
    assert.equal(read('pptx', 'slides'), '幻灯片 1\n段落 3\n幻灯片 3\n段落 2');
    assert.equal(read('xlsx', 'workbook'), '工作表「清单」\n第1行\t玫瑰\t\tTRUE\t\t[公式未读取]');
    assert.equal(read('pptx', 'external'), null);
    for (const key of ['dtd', 'macro', 'large', 'oversized']) assert.equal(read('docx', key), null, key);
    ++compilers;
    console.log(
      'PASS Office',
      version,
      'visible body, ordered slides, visible worksheet, formula markers and limits',
    );
  }
  assert.ok(compilers);
  const path = join(folder, '观察.DOCX');
  await writeFile(path, word);
  const file = await selectedText(path, reader);
  assert.deepEqual(file, { name: '观察.DOCX.txt', content: '林地 & 鸟类\n棕头鸦雀\t17' });
  assert.match((await reader.document('数量.xlsx', sheet)).content, /第2行\t蒲公英\t335/);
  await assert.rejects(reader.document('非文档.xlsx', word));
  await assert.rejects(reader.document('清单.xlsm', sheet));
  await assert.rejects(reader.document('空.xlsx', Buffer.alloc(0)));
  const cache = attachmentCache(),
    space = '1'.repeat(36);
  const {
    files: [{ id }],
  } = cache.add(space, [{ file, meta: { extracted: '观察.DOCX' } }]);
  assert.throws(() => cache.extracted('2'.repeat(36), id));
  assert.deepEqual(cache.extracted(space, id), { title: '观察.DOCX', content: file.content });
  assert.ok(cache.remove(space, id));
  assert.throws(() => cache.extracted(space, id));
  console.log('PASS local paths, generated Word/Excel round-trip, draft scoping and removal');
} finally {
  await reader.dispose();
  await rm(folder, { recursive: true, force: true, maxRetries: 4 });
}
