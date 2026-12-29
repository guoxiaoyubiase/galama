// Launch this file with a standalone Electron 44 executable, not the user's
// ZCode process. Contacts public documentation only. --live additionally
// uses the configured OpenAI API and consumes the user's quota.
import { app, BaseWindow, WebContentsView, session } from 'electron';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { webSurfaces } from '../../desktop/main/web-surfaces.mjs';
import { webClient } from '../../desktop/host/web-client.mjs';
import { resumeOperation } from '../../desktop/host/operation.mjs';
import { runComputer } from '../../desktop/host/computer.mjs';
import { Previews } from '../../desktop/host/previews.mjs';
import { createHash } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';
import { Luna } from '../../desktop/host/luna.mjs';

const apiKey = process.argv.includes('--live') ? process.env.OPENAI_API_KEY : null;
delete process.env.OPENAI_API_KEY;
app.setPath('userData', mkdtempSync(join(tmpdir(), 'galama-isolated-web-')));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {}); // The owner is disposed before the final assertions.
app.whenReady().then(async () => {
  const live = process.argv.includes('--live');
  const calls = [];
  const search = process.argv.includes('--search');
  const tabs = process.argv.includes('--tabs');
  const history = process.argv.includes('--history');
  const resume = process.argv.includes('--resume');
  const explore = process.argv.includes('--explore');
  const luna = live
    ? new Luna(apiKey, { onUsage: r => calls.push(r.model) })
    : {
        async request({ input }) {
          // Let Chromium paint after layout even with the zero-latency planner.
          await wait(320);
          const { options, history, body } = JSON.parse(input);
          calls.push(history.length);
          if (search) {
            if (history.length < 2) {
              const row = options.find(row => row.kind === (history.length ? 'find' : 'siteSearch'));
              assert.ok(row, 'missing search or page-find option');
              return { output: JSON.stringify({ action: 'use', option: row.option, value: '' }) };
            }
            assert.match(body, /Results/);
            return {
              output: JSON.stringify({ action: 'done', summary: '站内搜索结果已打开。', quote: 'Results' }),
            };
          }
          const option = options.find(
            row => row.kind === 'follow' && /^math .+ mathematical functions/i.test(row.label),
          );
          if (history.length === 0) {
            assert.ok(option, 'expected mathematical functions link');
            return { output: JSON.stringify({ action: 'use', option: option.option, value: '' }) };
          }
          const section = options.find(row => row.kind === 'section' && /^(math\.)?floor\(/i.test(row.label));
          if (history.length === 1 && section)
            return { output: JSON.stringify({ action: 'use', option: section.option, value: '' }) };
          const quote = body.match(/Return the floor of x/i)?.[0];
          assert.ok(quote, 'expected floor() source text');
          return { output: JSON.stringify({ action: 'done', summary: 'floor() 向下取整。', quote }) };
        },
      };
  if (live && process.argv.includes('--inspect-choices')) {
    const request = luna.request.bind(luna);
    luna.request = async (req, ...more) => {
      const { options, remaining } = JSON.parse(req.input);
      const r = await request(req, ...more);
      const { action, option } = JSON.parse(r.output);
      console.log(
        'Observation',
        JSON.stringify([remaining.named?.[0], options?.length, options?.[0], action, option]),
      );
      return r;
    };
  }
  try {
    const docs = 'https://docs.python.org/3.13/library/';
    const url = search ? 'https://www.python.org/' : tabs ? docs + 'math.html' : docs;
    const payload = {
      kind: 'computer',
      target: 'browser',
      url,
      approved: true,
      goal: search
        ? '在 https://www.python.org/ 站内搜索「Django」，然后在结果页执行页内查找「Results」，请引用结果页一句英文原文。'
        : '请依次执行两个点击。先点 math — Mathematical functions 链接，再点该页的 floor(x) 页内链接定位到该函数，然后说明用途并引用一句原文。',
    };
    const surfaces = webSurfaces({ BaseWindow, WebContentsView, session });
    if (tabs) {
      assert.ok(live);
      payload.pages = [url, docs + 'statistics.html'];
      payload.goal =
        '分别打开 ' +
        url +
        ' 和 ' +
        payload.pages[1] +
        ' ，在第二页滚动到页底，再滚动到页首，切回第一个标签页，页内查找「Mathematical functions」。请对比这两页各自介绍的 Python 模块，用两个英文模块名并引用当前页原文。';
    }
    if (history) {
      assert.ok(live);
      payload.goal =
        '在 ' +
        url +
        ' 点击「math — Mathematical functions」，再返回上一页，浏览器前进，最后页内查找「Return the floor of x」，引用这一句，说明对应函数。';
    }
    if (explore) {
      assert.ok(live);
      payload.goal =
        '请在 ' +
        url +
        ' 这个目录自主查找 Python 的 math 模块和 zipfile 模块。先实际进入 math 模块的文档阅读介绍，然后从原目录找到 zipfile 的独立文档，阅读后用两句概括各自用途并分别引用两份文档的英文原文。';
    }
    const engine = {
      previews: new Previews(),
      luna,
      device: {
        browserContext: webClient((_method, request, signal) =>
          surfaces.web(request, signal || new AbortController().signal),
        ),
      },
    };
    const job = { id: 'web', space: 'public', kind: 'computer', payload };
    if (resume) {
      const abort = new AbortController();
      let log;
      await assert.rejects(
        runComputer({
          engine,
          job,
          signal: abort.signal,
          progress(_note, _goal, record) {
            if (record?.next === 1) {
              log = record;
              abort.abort();
            }
          },
        }),
        { name: 'AbortError' },
      );
      assert.equal(log?.page, docs + 'math.html');
      assert.equal(BaseWindow.getAllWindows().length, 0);
      const next = resumeOperation({ ...job, state: 'interrupted', payload: { ...payload, operation: log } });
      assert.ok(!next.approved);
      assert.equal(next.url, log.page);
      job.payload = { ...next, approved: true };
    }
    const current = () => engine.previews.current(job.space, engine.control?.snapshot());
    const frames = new Set();
    const positions = new Set();
    let done = false;
    const run = runComputer({
      engine,
      job,
      signal: new AbortController().signal,
      progress: note => console.log(note),
    }).finally(() => {
      done = true;
    });
    let since = 0,
      ref;
    while (!done) {
      await wait(52);
      const active = current();
      if (!active) continue;
      ref = active;
      const f = await engine.previews.pull({ ...ref, since }, current);
      if (!f.bytes) continue;
      assert.ok(f.sequence > since);
      since = f.sequence;
      assert.equal(f.bytes.readUInt16BE(), 0xffd8);
      if (f.pointer) {
        assert.equal(f.pointer.length, 2);
        assert.ok(f.pointer.every(n => n >= 0 && n <= 1));
        positions.add(f.pointer.join(','));
      }
      frames.add(createHash('sha256').update(f.bytes).digest('hex'));
    }
    const result = await run;
    assert.ok(!result.attention, result.summary);
    assert.ok(frames.size >= 2, 'expected changing browser frames, received ' + frames.size);
    assert.ok(positions.size >= (resume ? 1 : 2), 'missing cursor positions, got ' + positions.size);
    assert.ok(!JSON.stringify(result).includes('"pointer":'));
    console.log('PASS local viewport cursor positions', positions.size);
    assert.deepEqual(await engine.previews.pull(ref, current), { hidden: true });
    assert.equal(BaseWindow.getAllWindows().length, 0);
    console.log('PASS distinct live browser frames', frames.size, 'and disposal');
    if (tabs) {
      assert.deepEqual(
        result.links.map(x => x.url),
        payload.pages,
      );
      assert.match(
        result.summary,
        /已打开标签页 2[\s\S]*已滚动到页底[\s\S]*已滚动到页首[\s\S]*已切回标签页 1[\s\S]*已在本页找到/,
      );
      assert.match(result.headline, /statistics/i);
      assert.match(result.headline, /math/i);
      assert.ok(result.quote);
      assert.ok(result.links.every(l => l.quote?.length >= 6));
      assert.notEqual(result.links[0].quote, result.links[1].quote);
      console.log(
        'PASS two retained tabs, scroll both ways, return, text lookup and separate citations',
        calls,
      );
    } else if (resume) {
      assert.deepEqual(
        result.links.map(p => p.url),
        [docs + 'math.html'],
      );
      assert.equal(result.receipts.length, 2);
      assert.match(result.summary, /已打开并回读[\s\S]*已定位并回读「floor\(x\)」/i);
      assert.match(result.quote, /floor of x|largest integer/i);
      console.log('PASS interrupted web task, fresh tab at approved URL, no replay of first link', calls);
    } else if (explore) {
      assert.deepEqual(
        result.links.map(p => p.url),
        [docs, docs + 'math.html', docs + 'zipfile.html'],
      );
      assert.match(result.summary, /已返回上层文档/);
      assert.match(result.headline, /math/i);
      assert.match(result.headline, /zipfile/i);
      assert.ok(result.quote);
      assert.equal(result.links[0].quote, undefined);
      assert.ok(result.links[1].quote);
      assert.equal(result.links[2].quote, result.quote);
      assert.notEqual(result.links[1].quote, result.quote);
      console.log(
        'PASS browser retained one separate verified quotation per branch of the same public index',
        calls,
      );
    } else if (history) {
      assert.match(result.summary, /已后退[\s\S]*已前进[\s\S]*已在本页找到/);
      assert.match(result.quote, /floor of x/i);
      console.log('PASS back and forward re-validated against current origin', calls);
    } else if (search) {
      assert.deepEqual(
        result.links.map(link => link.url),
        [url, url + 'search/?q=Django'],
      );
      assert.match(result.summary, /已填入并回读「Django」[\s\S]*已在本页找到并定位「Results」/);
      assert.ok(result.quote);
      assert.ok(calls.length >= 3);
      console.log('PASS isolated GET search, DOM field readback, results page range and quote', calls);
    } else {
      assert.ok(
        result.links.length >= 2 &&
          result.links.every(p => new URL(p.url).origin === 'https://docs.python.org'),
      );
      assert.match(result.quote, /floor of x|largest integer/i);
      assert.ok(calls.length >= 3);
      assert.match(result.summary, /已定位并回读「floor\(x\)」/i);
      console.log('Private public-web session, real same-site navigation and quote readback OK', calls);
    }
    await surfaces.clear();
    app.exit(0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
});
