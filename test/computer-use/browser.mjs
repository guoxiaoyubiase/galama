// Launch this file with a standalone Electron 44 executable, not the user's
// ZCode process. Contacts public documentation only. --live additionally
// uses the configured OpenAI API and consumes the user's quota.
import { app, WebContentsView, session } from 'electron';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { webSurfaces } from '../../desktop/main/web-surfaces.mjs';
import { webClient } from '../../desktop/host/web-client.mjs';
import { runComputer } from '../../desktop/host/computer.mjs';
import { Luna } from '../../desktop/host/luna.mjs';

const apiKey = process.argv.includes('--live') ? process.env.OPENAI_API_KEY : null;
delete process.env.OPENAI_API_KEY;
app.setPath('userData', mkdtempSync(join(tmpdir(), 'galama-isolated-web-')));
app.disableHardwareAcceleration();
app.whenReady().then(async () => {
  const live = process.argv.includes('--live');
  const calls = [];
  const luna = live
    ? new Luna(apiKey, { onUsage: r => calls.push(r.model) })
    : {
        async request({ input }) {
          const { options, history, body } = JSON.parse(input);
          calls.push(history.length);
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
  try {
    const url = 'https://docs.python.org/3.13/library/';
    const payload = {
      kind: 'computer',
      target: 'browser',
      url,
      approved: true,
      goal: '请依次执行两个点击。先点 math — Mathematical functions 链接，再点该页的 floor(x) 页内链接定位到该函数，然后说明用途并引用一句原文。',
    };
    const surfaces = webSurfaces({ WebContentsView, session });
    const result = await runComputer({
      engine: {
        luna,
        device: {
          browserContext: webClient((_method, request, signal) =>
            surfaces.web(request, signal || new AbortController().signal),
          ),
        },
      },
      job: { payload },
      signal: new AbortController().signal,
      progress: note => console.log(note),
    });
    assert.ok(!result.attention, result.summary);
    assert.ok(
      result.links.length >= 2 &&
        result.links.every(p => new URL(p.url).origin === 'https://docs.python.org'),
    );
    assert.match(result.quote, /floor of x|largest integer/i);
    assert.ok(calls.length >= 3);
    assert.match(result.summary, /已定位并回读「floor\(x\)」/i);
    console.log('Private public-web session, real same-site navigation and quote readback OK', calls);
    app.exit(0);
  } catch (e) {
    console.error(e);
    app.exit(1);
  }
});
