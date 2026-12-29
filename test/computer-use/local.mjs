// Real offscreen fixture with no model, network, user files or user profile.
import { app, BaseWindow, WebContentsView, session, webContents, nativeImage } from 'electron';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as wait } from 'node:timers/promises';
import { webSurfaces } from '../../desktop/main/web-surfaces.mjs';
import { webClient } from '../../desktop/host/web-client.mjs';
import { BrowserDesk } from '../../desktop/host/browser-desk.mjs';
import { Previews } from '../../desktop/host/previews.mjs';

delete process.env.OPENAI_API_KEY;
const dir = mkdtempSync(join(tmpdir(), 'galama-local-'));
app.setPath('userData', dir);
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
const file = join(dir, '排版检查.html');
writeFileSync(
  file,
  '<!doctype html><title>internal-title</title><style>body{margin:0}p{margin:0;height:100vh;background:#a7dbd8} @media (max-width:450px){p{background:#efa588}}</style><p>第一段文字</p><p>第二段文字</p><form><input value="not a quotation"></form><a href="https://other.invalid/">no navigation</a><script>document.title="script-ran"</script><img src="https://other.invalid/logo.png"><iframe srcdoc="<h1>nested</h1>"></iframe>',
);
app
  .whenReady()
  .then(async () => {
    let selected = file,
      id;
    const main = webSurfaces({
      BaseWindow,
      WebContentsView,
      session,
      chooseHtml: async win => {
        assert.equal(win, 111);
        return selected;
      },
    });
    const send = (args, signal) => main.web(args, signal || new AbortController().signal);
    const client = webClient(async (_, args, signal) => {
      id = args.id;
      const result = await send(args, signal);
      if (args.kind !== 'frame' && args.op !== 'quote')
        assert.doesNotMatch(
          JSON.stringify(result) || '',
          /internal-title|not a quotation|第一段文字|第二段文字|script-ran|galama-local-/,
        );
      return result;
    });
    const previews = new Previews();
    const desk = new BrowserDesk(previews, () => {});
    const space = 'local-space',
      open = () =>
        desk.openLocal(
          space,
          signal => client.local({ windowId: 111, url: 'https://ignored.invalid/' }, signal),
          () => true,
        );
    const view = () => desk.view(space);
    const manual = (op, value) => desk.control({ space, turn: view().turn, op, value });
    async function frame(width) {
      const ref = previews.current(space);
      for (let i = 0; i < 15; i++) {
        const result = await previews.pull(ref, () => previews.current(space));
        if (result.bytes) {
          const image = nativeImage.createFromBuffer(result.bytes);
          assert.equal(image.getSize().width, width);
          const [blue, , red] = image.toBitmap().subarray(4 * width * 80 + 160);
          const page = webContents
            .getAllWebContents()
            .find(w => w.getURL() === 'https://galama-preview.invalid/');
          const layout = await page.executeJavaScriptInIsolatedWorld(1002, [
            {
              code: '[innerWidth,innerHeight,getComputedStyle(document.querySelector("p")).backgroundColor]',
            },
          ]);
          console.log('Local page', width, red, blue, layout);
          assert.ok(Math.abs(layout[0] - width) <= 3);
          assert.ok(width === 390 ? red > blue : blue > red, 'responsive inline CSS');
          return;
        }
        await wait(100);
      }
      throw Error('frame unavailable');
    }
    try {
      selected = null;
      assert.equal(await open(), false);
      assert.ok(!view());
      selected = file;
      assert.ok(await open());
      assert.ok(view().visible && view().local && view().tabs[0].owner === 'user');
      assert.equal(view().title, '排版检查.html');
      assert.ok(!view().tabs[0].url);
      assert.ok(!desk.intent(space, '在当前网页，页内查找「第一」'));
      assert.throws(() => desk.plan(space, view().turn, '看当前网页'));
      const before = previews.current(space);
      await frame(1050);
      const web = webContents.getAllWebContents().find(w => w.getURL() === 'https://galama-preview.invalid/');
      assert.ok(web);
      assert.equal(web.getTitle(), 'internal-title');
      const isolation = await web.executeJavaScriptInIsolatedWorld(1002, [
        {
          code: '[document.images[0].naturalWidth,typeof require,document.querySelector("iframe").contentDocument?.body?.innerText||""]',
        },
      ]);
      assert.deepEqual(isolation, [0, 'undefined', '']);
      for (const kind of ['renew', 'page', 'use', 'observe', 'park'])
        await assert.rejects(
          send({ id, kind, request: { goal: 'no' }, index: 0, url: 'https://other.invalid/' }),
        );
      assert.equal(await manual('quote', [0.2, 0.15]), '第一段文字');
      assert.equal(await manual('quote', [0, 0, 0.7, 0.18]), '第一段文字');
      await manual('find', '第二段文字');
      const top = await web.executeJavaScriptInIsolatedWorld(1002, [{ code: 'scrollY' }]);
      assert.ok(top > 0);
      await assert.rejects(manual('find', '没有的字词'));
      await manual('scroll', '页首');
      await manual('scroll', '下一屏');
      assert.equal(await manual('quote', [0.3, 0.5]), '第二段文字');
      await manual('scroll', '页首');
      await manual('mobile', true);
      await frame(390);
      if (process.argv.includes('--repeat'))
        for (let i = 0; i < 8; i++) {
          await manual('mobile', false);
          await frame(1050);
          await manual('mobile', true);
          await frame(390);
        }
      assert.deepEqual(await previews.pull(before, () => previews.current(space)), { hidden: true });
      for (const op of ['reload', 'back', 'forward', 'tab', 'navigate', 'section'])
        await assert.rejects(manual(op, 'no'));
      await manual('hide');
      assert.equal(previews.current(space), undefined);
      await manual('show');
      await manual('close');
      assert.ok(web.isDestroyed() && !view() && !previews.current(space));
      console.log(
        'PASS local HTML offline, script/frame/remote-resource blocks, responsive CSS, scroll, quote, cancel, no agent capability, close',
      );
    } finally {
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
