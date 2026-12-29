import assert from 'node:assert/strict';
import test from 'node:test';
import { Native } from '../desktop/host/native.mjs';
import { pdf } from './fixtures/pdf.mjs';

test('PDF text is extracted locally page by page without a viewer or a key', async () => {
  const reader = new Native();
  const b = pdf('Title', '', 'Gamma team: 84');
  const result = await reader.document('汇总.PDF', b);
  assert.deepEqual(result, {
    name: '汇总.PDF.txt',
    content: '第 1 页\nTitle\n\n第 2 页\n[未提取到文字]\n\n第 3 页\nGamma team: 84',
  });
  assert.equal(b.subarray(0, 5).toString(), '%PDF-');
});

test('empty documents, invalid bytes and excessive PDF page counts never become model input', async () => {
  const reader = new Native();
  const read = buffer => reader.document('test.pdf', buffer);
  await assert.rejects(read(Buffer.from('text')), /有效/);
  await assert.rejects(read(Buffer.from('%PDF-1.4 no pages')), /无法提取/);
  await assert.rejects(read(pdf('')), /未提取到/);
  await assert.rejects(read(pdf(...Array(51).fill('Hello'))), /50 页/);
  await assert.rejects(read(Buffer.alloc(5 * 1024 * 1024 + 1)), /5 MiB/);
});
