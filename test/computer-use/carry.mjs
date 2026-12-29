// Real isolated Electron renderers with public static pages. No model,
// existing user profile, login or out-of-app browser is involved.
import { app, nativeImage, BaseWindow, WebContentsView, session } from 'electron';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { webSurfaces } from '../../desktop/main/web-surfaces.mjs';
import { webClient } from '../../desktop/host/web-client.mjs';
import { BrowserDesk } from '../../desktop/host/browser-desk.mjs';
import { Previews } from '../../desktop/host/previews.mjs';

delete process.env.OPENAI_API_KEY;
app.setPath('userData', mkdtempSync(join(tmpdir(), 'galama-browse-')));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app
  .whenReady()
  .then(async () => {
    const main = webSurfaces({ BaseWindow, WebContentsView, session });
    const client = webClient((_, args, signal) => main.web(args, signal || new AbortController().signal));
    const previews = new Previews();
    const desk = new BrowserDesk(previews, () => {});
    const abort = new AbortController();
    const space = 'QA';
    let surface;
    try {
      const single = process.argv.includes('--single');
      const docs = 'https://docs.python.org/3.13/library/';
      const pages = single ? [docs + 'math.html'] : [docs + 'math.html', docs + 'statistics.html'];
      const url = pages[0];
      const term = 'Mathematical functions';
      const goal = (single ? '打开 ' : '分别打开 ') + pages.join(' 和 ') + ' ，页内查找「' + term + '」。';
      const payload = { kind: 'computer', target: 'browser', goal, url, pages, approved: true };
      const job = { id: 'original', kind: 'computer', space, payload };
      const start = async () => client.interactive(payload, abort.signal, () => {});
      surface = await start();
      const original = await surface.observe();
      console.log(
        'Loaded',
        original.title.slice(0, 90),
        'characters',
        original.body.length,
        'search enabled',
        original.choices.some(c => c.kind === 'find'),
      );
      if (single) assert.ok(original.choices.some(c => c.kind === 'find'));
      if (!single) {
        await surface.perform(original.choices.find(c => c.kind === 'page'));
        assert.ok((await surface.observe()).previous.length);
      }
      assert.ok(await desk.keep(job, surface));
      surface = null;
      abort.abort();
      const current = () => desk.view(space);
      const click = (op, value) => desk.control({ op, space, turn: current().turn, value });
      assert.equal(current().tabs.length, pages.length);
      assert.ok(!current().visible);
      assert.ok(!desk.view('different'));
      await click('show');
      const ref = previews.current(space);
      assert.equal(ref.target, 'retained');
      const first = await previews.pull(ref, () => previews.current(space));
      assert.ok(first.bytes);
      if (!single) await click('tab', 0);
      const checkSize = async width => {
        const active = previews.current(space);
        for (let n = 0; n < 10; n++) {
          const shot = await previews.pull(active, () => previews.current(space));
          const dim = shot.bytes ? nativeImage.createFromBuffer(shot.bytes).getSize() : null;
          if (n === 0 || n === 9) console.log('Expected width', width, 'got', dim);
          if (dim?.width === width) return;
          await new Promise(r => setTimeout(r, 200));
        }
        throw Error('page not resized');
      };
      await checkSize(1050);
      const old = current().turn;
      await click('mobile', true);
      assert.ok(current().mobile);
      await checkSize(390);
      assert.deepEqual(await previews.pull(ref, () => previews.current(space)), { hidden: true });
      await assert.rejects(desk.control({ op: 'close', space, turn: old }));
      await click('mobile', false);
      await checkSize(1050);
      await click('scroll', '下一屏');
      await click('scroll', '页首');
      let selected;
      for (let i = 1; i < 19 && !selected; i++) {
        try {
          selected = await click('quote', [0.4, i / 20]);
        } catch {}
      }
      assert.ok(selected);
      console.log(
        'PASS per-tab selection, size, scrolling, prior frame invalidation, local point quote length',
        selected.length,
      );
      await click('hide');
      assert.equal(previews.current(space), undefined);
      const next = '在当前网页，页内查找「' + term + '」。';
      const [step] = desk.plan(space, desk.intent(space, next), next).steps;
      await assert.rejects(desk.checkout({ ...job, payload: step }, new AbortController().signal));
      surface = await desk.checkout(
        { ...job, payload: { ...step, approved: true } },
        new AbortController().signal,
      );
      const view = await surface.observe();
      assert.equal(view.url, url);
      assert.ok(!view.previous?.length, 'a retained task cannot inherit other tabs as evidence');
      const find = view.choices.find(c => c.kind === 'find');
      assert.ok(find);
      assert.match(await surface.perform(find), /定位/);
      console.log(
        'PASS same live, re-observed page, fresh confirmation and second find, zero inherited quote',
      );
      await surface.dispose();
      surface = null;
      assert.equal(current(), undefined);
      console.log('PASS closed all retained pages');
    } finally {
      await surface?.dispose();
      await desk.clear();
      await main.clear();
    }
  })
  .then(
    () => app.exit(0),
    e => {
      console.error(e);
      app.exit(1);
    },
  );
