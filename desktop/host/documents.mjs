// Small, deterministic Office Open XML packages. All content is literal
// text. No formulas, links, templates, macros, external parts or npm modules.
import { crc32 } from 'node:zlib';
import { createHash, randomUUID } from 'node:crypto';
import { lstat, mkdir, open, readFile, realpath } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { ensure } from '../shared/spec.mjs';

const declaration = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const ns = 'http://schemas.openxmlformats.org/';
const rel = ns + 'officeDocument/2006/relationships';
const main = 'application/vnd.openxmlformats-officedocument.';
const types = { note: '.txt', word: '.docx', sheet: '.xlsx' };
const sha = bytes => createHash('sha256').update(bytes).digest('hex');

export function printable(value, limit = 12000) {
  ensure(
    typeof value === 'string' && value.trim() && value.length <= limit,
    '请填写内容，最多 ' + limit + ' 字',
  );
  ensure(
    !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f\u202a-\u202e\u2066-\u2069\ufffe\uffff\ud800-\udfff]/u.test(
      value,
    ),
    '内容含有不支持的控制字符',
  );
  return value.replace(/\r\n?/g, '\n');
}

// Count delimited columns in actual deliverables. Leave prose, vertical
// records, pre-existing tables and ambiguous formats to semantic review.
export function columnIssue(fields, files) {
  if (!fields?.length) return;
  for (const { path, afterReadFromDisk: body, beforeFromSnapshot } of files) {
    if (beforeFromSnapshot || !body) continue;
    let width;
    if (/\.tsv$/i.test(path)) width = body.split(/\r?\n/, 1)[0].split('\t').length;
    else if (/\.(md|markdown)$/i.test(path)) {
      const widths = [];
      let fence = '';
      for (const line of body.split(/\r?\n/)) {
        const mark = line.trim().match(/^(\x60{3,}|~{3,})/)?.[1];
        if (mark) {
          if (!fence) fence = mark;
          else if (mark.startsWith(fence)) fence = '';
          continue;
        }
        if (fence || !line.includes('|')) continue;
        const cells = line
          .trim()
          .replace(/^\||\|$/g, '')
          .split('|');
        if (cells.every(c => /^:?-+:?$/.test(c.trim()))) widths.push(cells.length);
      }
      if (widths.length === 1) width = widths[0];
    }
    if (width && width < fields.length)
      return '用户指定了 ' + fields.length + ' 个字段，但表格只有 ' + width + ' 列。请逐项核对列名和内容。';
    if (width > fields.length)
      return (
        '本次只要求 ' +
        fields.join('、') +
        ' 共 ' +
        fields.length +
        ' 项，表格实际有 ' +
        width +
        ' 列。请去掉多余列，把补充依据放在文件外的回报里。'
      );
  }
}

// Keep identifiers intact, including leading zeroes and dotted versions.
// A plain substring search lets "17" through for "017" or "17.2".
function wholeField(body, value) {
  if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > 260)
    return false;
  const token = ch => !!ch && /[A-Za-z0-9_]/u.test(ch);
  let start = body.indexOf(value);
  while (start >= 0) {
    const end = start + value.length;
    const insideWord =
      (token(value[0]) && token(body[start - 1])) || (token(value.at(-1)) && token(body[end]));
    const insideNumber =
      (/^\d/.test(value) && /\d[.,]$/.test(body.slice(Math.max(0, start - 2), start))) ||
      (/\d$/.test(value) && /^[.,]\d/.test(body.slice(end, end + 2)));
    if (!insideWord && !insideNumber) return true;
    start = body.indexOf(value, start + 1);
  }
  return false;
}

// Values are ephemeral. The user sees the verified report, the database
// retains source locations and hashes, not extracted project data.
export function reportedFieldIssue(content, sourceTexts, values) {
  if (
    !Array.isArray(values) ||
    values.length > 64 ||
    values.some(v => !sourceTexts.some(s => wholeField(s, v)))
  )
    return '不能从已核对的原文位置逐字取得这些字段，请重新定位完整的名称、编号和数值。';
  if (values.some(v => !wholeField(content, v)))
    return '报告中缺少原文的完整字段。请保留名称全称、大小写、版本及编号前导零。';
}

// For a literal extraction, compare whole rows. Checking that all names
// and numbers occur somewhere would also accept swapped or duplicated IDs.
export function copiedRowIssue(rows, items, expected) {
  const remaining = rows.slice(1);
  if (!Array.isArray(expected) || !expected.length || remaining.length !== expected.length)
    return '表格行数与独立复核得到的记录数不一致，请逐条核对来源。';
  for (const { item, values } of expected) {
    const docs = Number.isSafeInteger(item) && items[item - 1]?.referenceDocuments;
    if (
      !docs?.length ||
      !Array.isArray(values) ||
      values.length !== rows[0].length ||
      !values.some(value => value) ||
      !values.every(
        value =>
          typeof value === 'string' &&
          docs.some(doc => doc.hashVerified && (!value || wholeField(doc.source, value))),
      )
    )
      return '无法逐字核对表格中的名称和数值，请依据每一项的原文重新提取。';
    const index = remaining.findIndex(row => row.every((value, i) => value === values[i]));
    if (index < 0)
      return '表格与第 ' + item + ' 项的原始记录不一致。请保持完整名称、编号和数值，确保同一条记录在同一行。';
    remaining.splice(index, 1);
  }
}

function escape(value) {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

// ZIP method 0 (stored), ASCII part names, fixed DOS date 1980-01-01.
function zip(parts) {
  const chunks = [],
    directory = [];
  let length = 0;
  for (const [name, body] of Object.entries(parts)) {
    const file = Buffer.from(name),
      data = Buffer.from(declaration + body);
    const header = Buffer.alloc(30);
    header.writeUInt32LE(0x04034b50);
    header.writeUInt16LE(20, 4);
    header.writeUInt16LE(33, 12);
    header.writeUInt32LE(crc32(data), 14);
    header.writeUInt32LE(data.length, 18);
    header.writeUInt32LE(data.length, 22);
    header.writeUInt16LE(file.length, 26);
    const index = Buffer.alloc(46);
    index.writeUInt32LE(0x02014b50);
    index.writeUInt16LE(20, 4);
    header.copy(index, 6, 4);
    index.writeUInt32LE(length, 42);
    directory.push(index, file);
    chunks.push(header, file, data);
    length += header.length + file.length + data.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(
    directory.reduce((n, b) => n + b.length, 0),
    12,
  );
  end.writeUInt32LE(length, 16);
  return Buffer.concat([...chunks, ...directory, end]);
}

function link(type, target) {
  return (
    '<Relationships xmlns="' +
    ns +
    'package/2006/relationships">' +
    '<Relationship Id="rId1" Type="' +
    rel +
    '/' +
    type +
    '" Target="' +
    target +
    '"/></Relationships>'
  );
}

function base(contentTypes) {
  return {
    '[Content_Types].xml':
      '<Types xmlns="' +
      ns +
      'package/2006/content-types">' +
      '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>' +
      '<Default Extension="xml" ContentType="application/xml"/>' +
      Object.entries(contentTypes)
        .map(([part, type]) => '<Override PartName="/' + part + '" ContentType="' + main + type + '+xml"/>')
        .join('') +
      '</Types>',
    '_rels/.rels': link('officeDocument', Object.keys(contentTypes)[0]),
  };
}

function document(body) {
  const lines = body.split('\n');
  const paragraphs = lines
    .map((line, i) => {
      const heading = !i && lines.length > 1 && line.length <= 48;
      return (
        '<w:p><w:pPr><w:spacing w:after="' +
        (heading ? 260 : 120) +
        '" w:line="360" w:lineRule="auto"/></w:pPr>' +
        '<w:r><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:eastAsia="Microsoft YaHei"/>' +
        (heading ? '<w:b/><w:color w:val="22485F"/><w:sz w:val="34"/>' : '<w:sz w:val="22"/>') +
        '</w:rPr>' +
        line
          .split('\t')
          .map(s => '<w:t xml:space="preserve">' + escape(s) + '</w:t>')
          .join('<w:tab/>') +
        '</w:r></w:p>'
      );
    })
    .join('');
  return zip({
    ...base({ 'word/document.xml': 'wordprocessingml.document.main' }),
    'word/document.xml':
      '<w:document xmlns:w="' +
      ns +
      'wordprocessingml/2006/main"><w:body>' +
      paragraphs +
      '<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1300" w:right="1360" ' +
      'w:bottom="1300" w:left="1360" w:header="680" w:footer="680" w:gutter="0"/></w:sectPr></w:body></w:document>',
  });
}

export function table(content) {
  const lines = content.replace(/\n+$/, '').split('\n');
  const separator = ['\t', '|', ',', '，'].find(s => lines[0].includes(s)) || '\t';
  const rows = lines.map(line => line.split(separator));
  const width = rows[0].length;
  ensure(
    rows.length <= 100 && width <= 16 && rows.every(row => row.length === width),
    '每行列数要一致，最多 100 行、16 列。优先用制表符分列，也可以用竖线或逗号。',
  );
  return rows;
}

function worksheet(body) {
  const rows = table(body);
  const letter = i => String.fromCharCode(65 + i);
  const sheetNs = ns + 'spreadsheetml/2006/main';
  const cols = rows[0]
    .map((_, i) => {
      const size = Math.max(...rows.map(row => row[i].replace(/[^\x00-\x7f]/g, 'xx').length));
      return (
        '<col min="' +
        (i + 1) +
        '" max="' +
        (i + 1) +
        '" width="' +
        Math.min(65, Math.max(14, size + 4)) +
        '" customWidth="1"/>'
      );
    })
    .join('');
  const data = rows
    .map(
      (row, i) =>
        '<row r="' +
        (i + 1) +
        '">' +
        row
          .map(
            (cell, j) =>
              '<c r="' +
              letter(j) +
              (i + 1) +
              '" t="inlineStr"><is><t xml:space="preserve">' +
              escape(cell.replace(/_x(?=[0-9a-f]{4}_)/gi, s => '_x005F_' + s.slice(1))) +
              '</t></is></c>',
          )
          .join('') +
        '</row>',
    )
    .join('');
  return zip({
    ...base({
      'xl/workbook.xml': 'spreadsheetml.sheet.main',
      'xl/worksheets/sheet1.xml': 'spreadsheetml.worksheet',
    }),
    'xl/workbook.xml':
      '<workbook xmlns="' +
      sheetNs +
      '" xmlns:r="' +
      rel +
      '">' +
      '<sheets><sheet name="工作表" sheetId="1" r:id="rId1"/></sheets></workbook>',
    'xl/_rels/workbook.xml.rels': link('worksheet', 'worksheets/sheet1.xml'),
    'xl/worksheets/sheet1.xml':
      '<worksheet xmlns="' +
      sheetNs +
      '">' +
      '<sheetViews><sheetView workbookViewId="0">' +
      (rows.length > 1 ? '<pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/>' : '') +
      '</sheetView></sheetViews><cols>' +
      cols +
      '</cols><sheetData>' +
      data +
      '</sheetData>' +
      (rows.length > 1 ? '<autoFilter ref="A1:' + letter(rows[0].length - 1) + rows.length + '"/>' : '') +
      '</worksheet>',
  });
}

export function encode(kind, input) {
  const body = printable(input);
  if (kind === 'word') return document(body);
  if (kind === 'sheet') return worksheet(body);
  ensure(kind === 'note', '不支持这种文档类型');
  return Buffer.from('\ufeff' + body.replaceAll('\n', '\r\n'));
}

export function newFile(dir, kind) {
  ensure(Object.hasOwn(types, kind), '不支持这种文档类型');
  const stamp = new Date().toISOString().replace(/[-:]/g, '').slice(0, 15);
  const name = '小狐娘-' + stamp + 'Z-' + randomUUID().slice(0, 8) + types[kind];
  const path = join(dir, 'documents', name);
  ensure(path.length < 245, '数据目录路径过长，请缩短 ZCode 数据路径');
  return { kind, name, path };
}

async function checkedPath(dir, record, create) {
  const { kind, name } = record;
  ensure(
    Object.hasOwn(types, kind) &&
      /^小狐娘-[0-9]{8}T[0-9]{6}Z-[0-9a-f]{8}\.(?:txt|docx|xlsx)$/.test(name) &&
      name.endsWith(types[kind]),
    '文档名称无效',
  );
  const folder = join(dir, 'documents');
  if (create)
    await mkdir(folder, { mode: 0o700 }).catch(e => {
      if (e.code !== 'EEXIST') throw e;
    });
  const entry = await lstat(folder);
  ensure(
    entry.isDirectory() &&
      !entry.isSymbolicLink() &&
      resolve(await realpath(folder)) === join(await realpath(dir), 'documents'),
    '交付目录已改变，请检查本地文件夹',
  );
  return join(folder, name);
}

export async function createDocument(dir, record, body) {
  const data = encode(record.kind, body);
  const path = await checkedPath(dir, record, true);
  ensure(path === record.path, '文档路径已改变');
  const fd = await open(path, 'wx', 0o600);
  try {
    await fd.writeFile(data);
    await fd.sync();
  } finally {
    await fd.close();
  }
  const receipt = {
    name: record.name,
    kind: record.kind,
    size: data.length,
    digest: sha(data),
    at: Date.now(),
  };
  await verifyDocument(dir, receipt);
  return receipt;
}

export async function verifyDocument(dir, receipt) {
  const path = await checkedPath(dir, receipt, false);
  const file = await lstat(path);
  ensure(
    file.isFile() &&
      !file.isSymbolicLink() &&
      file.nlink === 1 &&
      file.size === receipt.size &&
      file.size <= 5 * 1024 * 1024 &&
      sha(await readFile(path)) === receipt.digest,
    '文件已经改变，请在本机手动查看',
  );
  return path;
}
