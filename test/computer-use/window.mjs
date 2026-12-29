// Windows-only isolation test. No interaction with the user's windows.
import { toolchain, Native } from '../../desktop/host/native.mjs';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import assert from 'node:assert/strict';
import { runComputer } from '../../desktop/host/computer.mjs';
import { Luna } from '../../desktop/host/luna.mjs';

const run = promisify(execFile);
const apiKey = process.argv.includes('--live') ? process.env.OPENAI_API_KEY : null;
delete process.env.OPENAI_API_KEY;
const dir = await mkdtemp(join(tmpdir(), 'galama-window-test-'));
const helper = new Native();
const options = { cwd: dir, windowsHide: true, timeout: 22000 };
try {
  let count = 0;
  for (const version of ['v3.5', 'v4.0.30319']) {
    const cc = await toolchain(version).catch(() => null);
    if (!cc) continue;
    const exe = join(dir, 'WindowProbe.exe');
    await run(
      cc.csc,
      [
        '/out:' + exe,
        '/main:WindowProbe',
        ...cc.args,
        fileURLToPath(new URL('./Window.cs', import.meta.url)),
      ],
      options,
    );
    await run(exe, [], options);
    console.log(
      version,
      'multi-field, verified preview, unchanged click, stale/private controls, multiline draft OK',
    );
    count++;
  }
  assert.ok(count);
  // Optional metered test. The only selectable target is our private window.
  if (process.argv.includes('--live')) {
    const calls = [];
    const luna = new Luna(apiKey, { onUsage: u => calls.push(u.model) });
    const request = luna.request.bind(luna);
    let inputs;
    luna.request = async (fields, ...args) => {
      assert.ok(!fields.input.includes('private old entry'));
      inputs = JSON.parse(fields.input)
        .history.filter(h => h.kind === 'fill' && h.verified)
        .map(h => h.value);
      return request(fields, ...args);
    };
    const native = new Native();
    native.prepare = async () => join(dir, 'WindowProbe.exe');
    const result = await runComputer({
      engine: { luna, device: { native } },
      job: {
        payload: {
          kind: 'computer',
          target: 'window',
          url: '',
          approved: true,
          goal: '请先切换到「详情」标签页，再在标题框填写「下周计划」，再在内容框填写「整理书架」，最后点击预览。',
        },
      },
      signal: new AbortController().signal,
      progress: message => {
        if (!message.includes('5 秒')) console.log(message);
      },
    });
    assert.ok(!result.attention, result.summary);
    assert.match(
      result.summary,
      /已填写「标题」.*回读一致[\s\S]+已填写「内容」.*回读一致[\s\S]+已点击「预览」/,
    );
    assert.match(result.summary, /已切换到「详情」/);
    assert.equal(calls.length, 5);
    assert.deepEqual(inputs, ['下周计划', '整理书架']);
    console.log('Live model and isolated UIA window', calls);
  }
  const ctrl = new AbortController();
  helper.prepare = async () => join(dir, 'WindowProbe.exe');
  await assert.rejects(
    helper.session('window', ctrl.signal, note => {
      if (note.includes('5 秒')) ctrl.abort();
    }),
  );
  assert.ok(ctrl.signal.aborted);
  console.log('Private window selection cancellation OK');
} finally {
  await helper.dispose();
  await rm(dir, { recursive: true, force: true, maxRetries: 3 });
}
