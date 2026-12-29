import test from 'node:test';
import assert from 'node:assert/strict';
import { encode, table, copiedRowIssue, reportedFieldIssue } from '../desktop/host/documents.mjs';
import { address as canonical } from '../desktop/shared/policy.mjs';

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

test('literal sheets compare complete names, codes and row associations against the referenced project', () => {
  const projects = ['东海软件 001', '北海软件 029'].map(source => ({
    referenceDocuments: [{ source, hashVerified: true }],
  }));
  const rows = [
    ['名称', '编号'],
    ['东海软件', '001'],
    ['北海软件', '029'],
  ];
  const expected = rows.slice(1).map((values, i) => ({ values, item: i + 1 }));
  assert.equal(copiedRowIssue(rows, projects, expected), undefined);
  assert.equal(copiedRowIssue([rows[0], rows[2], rows[1]], projects, expected), undefined);
  for (const invalid of [
    [['东海', '001'], rows[2]],
    [['东海软件', '1'], rows[2]],
    [
      ['东海软件', '029'],
      ['北海软件', '001'],
    ],
    [rows[1], rows[1]],
    [rows[2]],
  ])
    assert.ok(copiedRowIssue([rows[0], ...invalid], projects, expected));
  assert.ok(copiedRowIssue(rows, projects, [expected[1], { ...expected[0], item: 2 }]));
});

test('reported values retain full names, whole words, leading zeros and dotted versions', () => {
  const source = '南风组件使用 Go，当前版本 3.7.02，发行批次 004。';
  const values = ['南风组件', 'Go', '3.7.02', '004'];
  assert.equal(reportedFieldIssue('**南风组件** | Go | 3.7.02 | 004', [source], values), undefined);
  for (const bad of [
    '南风使用 Go，3.7.02，004',
    '南风组件使用 Gopher，3.7.02，004',
    '南风组件使用 Go，3.7.02.3，004',
    '南风组件使用 Go，3.7.02，1004',
  ]) {
    assert.match(reportedFieldIssue(bad, [source], values), /缺少/);
  }
  for (const invalid of [['3.7'], ['04'], ['go'], [''], ['Go', null], ['Linux'], {}, undefined]) {
    assert.match(reportedFieldIssue(source, [source], invalid), /原文/);
  }
  assert.equal(reportedFieldIssue('观点归纳可以改写', [source], []), undefined);
});
