import test from 'node:test';
import assert from 'node:assert/strict';
import { encode, table } from '../desktop/lib/documents.js';
import { address as canonical } from '../desktop/lib/policy.js';

test('only canonical named HTTPS URLs, no ambiguous protocols, whitespace, accounts or local addresses', () => {
  for (const address of [
    'http://example.org/',
    'file:///desktop.txt',
    'javascript:void(0)',
    'data:text/plain,foo',
    'https://example@site.org/',
    'https://example.org:42',
    'https://example.org/x y',
    'https://localhost',
    'https://host.internal',
    'https://172.16.1.1/',
    'https://[::1]/',
    'https://a.b/""',
    'https://example.org/%0a',
    'https://example.org/' + 'a'.repeat(2048),
    'https://a.org/foo\\bar',
    'https://example.org/\u202eabc',
  ]) {
    assert.throws(() => canonical(address), address);
  }
  assert.equal(canonical('https://EXAMPLE.org'), 'https://example.org/');
});

test('sheet delimiters, literal data and safe XML are preserved', () => {
  assert.deepEqual(table('任务|状态\n核验|完成'), [
    ['任务', '状态'],
    ['核验', '完成'],
  ]);
  assert.deepEqual(table('序号\t数据\n01\t甲,乙|丙'), [
    ['序号', '数据'],
    ['01', '甲,乙|丙'],
  ]);
  assert.throws(() => table('a,b\n1'));
  assert.throws(() => table('x\n'.repeat(101)));
  assert.throws(() => table('1,'.repeat(16) + '1'));
  for (const input of ['\x00', 'a\u202Eb', '\ud800', 'a'.repeat(12001)])
    assert.throws(() => encode('word', input));
  const bytes = encode('sheet', '列名|值\n001|=1+1\n002|<a>&\n003|_x000D_');
  const xml = bytes.toString();
  assert.match(xml, /inlineStr/);
  assert.match(xml, /&lt;a&gt;&amp;/);
  assert.match(xml, /_x005F_x000D_/);
  assert.doesNotMatch(xml, /<f>|vbaProject|TargetMode="External"/);
  assert.equal(encode('note', '测试\n🙂').toString(), '\ufeff测试\r\n🙂');
  assert.match(encode('word', '标题\n\t正文 & <内容>').toString(), /<w:tab\/>.*正文 &amp; &lt;内容&gt;/);
});
