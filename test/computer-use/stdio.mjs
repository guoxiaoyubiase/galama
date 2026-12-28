// Development-only MCP fixture. Not part of the galama plugin or install ZIP.
// One fixed action runs inside a fresh, offscreen test form. It cannot target another app.
import { createInterface } from 'node:readline';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';

const exec = promisify(execFile);
const labels = ['安装指南', '发布清单'];
const tool = {
  name: 'sample_set_title',
  description: '在专用的临时样例窗口查找标题框，填写给定标题，点击应用并返回已核对的状态。只在测试窗口操作，不保存文件。',
  inputSchema: { type: 'object', properties: { title: { type: 'string', enum: labels } },
    required: ['title'], additionalProperties: false },
  annotations: { destructiveHint: false, openWorldHint: false, idempotentHint: true },
};

async function runSample(title) {
  if (!labels.includes(title)) throw new Error('Unexpected test input');
  const dir = await mkdtemp(join(tmpdir(), 'galama-owned-'));
  try {
    const fx = join(process.env.SystemRoot, 'Microsoft.NET', 'Framework', 'v4.0.30319');
    const exe = join(dir, 'OwnedWindow.exe');
    const options = { windowsHide: true, timeout: 15000, cwd: dir };
    const dlls = ['UIAutomationClient', 'UIAutomationTypes', 'WindowsBase'];
    await exec(join(fx, 'csc.exe'), ['/nologo', '/target:exe', '/codepage:65001', '/out:' + exe,
      '/reference:System.Drawing.dll', '/reference:System.Windows.Forms.dll',
      ...dlls.map(name => '/reference:' + join(fx, 'WPF', name + '.dll')),
      fileURLToPath(new URL('./OwnedWindow.cs', import.meta.url))], options);
    await exec(exe, [title], options);
    return '已应用 ' + title;
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 3 });
  }
}

async function respond({ id, method, params }) {
  if (id === undefined) return;
  let result;
  if (method === 'initialize') {
    result = { protocolVersion: params.protocolVersion, capabilities: { tools: {} },
      serverInfo: { name: 'galama-owned-window', version: '0.1.0' } };
  } else if (method === 'ping') result = {};
  else if (method === 'tools/list') result = { tools: [tool] };
  else if (method === 'tools/call') {
    const input = params?.arguments;
    if (params?.name !== tool.name || !labels.includes(input?.title) || Object.keys(input).length !== 1) {
      result = { isError: true, content: [{ type: 'text', text: '仅接受示例标题，不接受窗口、坐标或其他参数。' }] };
    } else {
      try { result = { content: [{ type: 'text', text: await runSample(input.title) }] }; }
      catch { result = { isError: true, content: [{ type: 'text', text: '示例窗口验证失败。' }] }; }
    }
  } else return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Unsupported method' } };
  return { jsonrpc: '2.0', id, result };
}

if (process.argv.includes('--test')) {
  const apply = args => respond({ id: 1, method: 'tools/call', params: { name: tool.name, arguments: args } });
  for (const args of [{ title: 'other' }, { title: labels[0], window: 'other' }, {}]) {
    assert.ok((await apply(args)).result.isError);
  }
  for (const title of labels) {
    assert.equal((await apply({ title })).result.content[0].text, '已应用 ' + title);
  }
  console.log('Owned WinForms test passed: ValuePattern, InvokePattern, readback and input scope.');
} else {
  for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
    let response;
    try { response = await respond(JSON.parse(line)); }
    catch { response = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
    if (response) process.stdout.write(JSON.stringify(response) + '\n');
  }
}
