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
const options = { cwd: dir, windowsHide: true, timeout: 40000 };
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
      'named tab, list, scroll bottom/top, tree, label readback, radio, checkbox on/off, multi-field, verified preview, unchanged click, stale/private controls, multiline draft OK',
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
    const labels = process.argv.includes('--labels');
    const steer = process.argv.includes('--steer');
    const pending = Promise.withResolvers();
    let intercepted = false;
    luna.request = async (fields, ...args) => {
      assert.ok(!fields.input.includes('private old entry'));
      assert.ok(!fields.input.includes('未批准的项目'));
      if (!labels) assert.ok(!fields.input.includes('沙丘笔记'));
      inputs = JSON.parse(fields.input)
        .history.filter(h => h.kind === 'fill' && h.verified)
        .map(h => h.value);
      const result = request(fields, ...args);
      if (steer && !intercepted && inputs.length === 1) {
        intercepted = true;
        pending.resolve(args[0]);
      }
      return result;
    };
    const native = new Native();
    native.prepare = async () => join(dir, 'WindowProbe.exe');
    const engine = { luna, device: { native } };
    const work = runComputer({
      engine,
      job: {
        payload: {
          kind: 'computer',
          target: 'window',
          url: '',
          approved: true,
          readText: labels,
          goal: labels
            ? '切换到「忽略」标签页，把列表「文章」滚动到底部，选择列表项「星河札记」，把列表「文章」滚动到顶部，选择列表项「沙丘笔记」，展开节点「参考资料」，折叠节点「参考资料」，读取界面状态文字，告诉我选中的列表项和当前页码，引用页码原文。'
            : '请先切换到「详情」标签页，再在标题框填写「下周计划」，再在内容框填写「整理书架」，最后依次点击「预览」和「下一页」。',
        },
      },
      signal: new AbortController().signal,
      progress: message => {
        if (!message.includes('5 秒')) console.log(message);
        const current = engine.control?.snapshot();
        if (current?.candidate) {
          assert.equal(!!current.candidate.readText, labels);
          assert.equal(current.candidate.app, 'WindowProbe');
          assert.equal(current.candidate.title, 'Galama window test');
          void engine.control.control('allow', current.revision);
        }
      },
    });
    if (steer) {
      const old = await Promise.race([
        pending.promise,
        work.then(res => {
          throw Error(res.summary);
        }),
      ]);
      await engine.control.control('pause', engine.control.revision);
      assert.ok(old.aborted);
      assert.equal(engine.control.snapshot().count, 2);
      console.log('PASS stopped a real next-action request after two verified steps');
      await engine.control.control(
        'replace',
        engine.control.revision,
        '勾选「区分大小写」，取消勾选「自动换行」，选中「向下」，在内容框填写「检查新目标」，将列表「文章」滚动到底部，选择列表项「星河札记」，最后点击「预览」。',
      );
    }
    const result = await work;
    assert.ok(!result.attention, result.summary);
    if (labels) {
      assert.match(
        result.summary,
        /已切换到「忽略」[\s\S]*已核对列表选中项「沙丘笔记」[\s\S]*已展开节点「参考资料」[\s\S]*已折叠节点「参考资料」/,
      );
      assert.match(result.summary, /「文章」滚至底部[\s\S]*「星河札记」[\s\S]*「文章」滚至顶部/);
      assert.match(result.quote, /864/);
      assert.match(result.headline, /864/);
      assert.match(result.headline, /沙丘笔记/);
      console.log('PASS named list, tree node and grounded opt-in status readback');
    } else {
      assert.match(
        result.summary,
        /已填写「标题」.*回读一致[\s\S]+已填写「内容」.*回读一致[\s\S]+已点击「预览」/,
      );
      assert.match(result.summary, /已切换到「详情」/);
      if (steer) {
        assert.match(
          result.summary,
          /已勾选「区分大小写」[\s\S]*已取消勾选「自动换行」[\s\S]*已选中「向下」/,
        );
        assert.match(result.summary, /「文章」滚至底部[\s\S]*「星河札记」/);
        assert.equal(result.summary.match(/已填写「标题」/g).length, 1);
        assert.deepEqual(inputs, ['下周计划', '检查新目标']);
        assert.ok(calls.length >= 8);
        console.log(
          'PASS fresh readback, new text, changed checkboxes and radio selection after real interruption',
        );
      } else {
        assert.match(result.summary, /已点击「预览」[\s\S]*已点击「下一页」/);
        assert.ok(calls.length >= 6);
        assert.deepEqual(inputs, ['下周计划', '整理书架']);
      }
    }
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
