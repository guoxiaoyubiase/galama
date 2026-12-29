// Standalone Electron test. The page and all of its controls are local.
import { app, BaseWindow, WebContentsView } from 'electron';
import assert from 'node:assert/strict';
import { join } from 'node:path';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { inspect } from '../../desktop/main/web-dom.mjs';

app.setPath('userData', mkdtempSync(join(tmpdir(), 'galama-viewport-')));
app.disableHardwareAcceleration();
app.on('window-all-closed', () => {});
app.whenReady().then(async () => {
  const owner = new BaseWindow({ show: false, frame: false, width: 900, height: 600 });
  const view = new WebContentsView({ webPreferences: { sandbox: true, offscreen: true } });
  owner.contentView.addChildView(view);
  view.setBounds({ x: 0, y: 0, width: 900, height: 600 });
  const web = view.webContents;
  const run = code => web.executeJavaScriptInIsolatedWorld(1001, [{ code }]);
  const use = (index = -1, text = '') =>
    run('(' + inspect.toString() + ')(' + index + ',"' + Buffer.from(text).toString('base64') + '")');
  const state = () =>
    run(`[scrollX,scrollY,getSelection().toString(),document.getAnimations().length,
  document.activeElement === document.body,document.documentElement.scrollWidth,innerWidth,innerHeight]`);
  const hit = ([x, y], selector) =>
    run(`!!document.elementFromPoint(${x}*innerWidth,${y}*innerHeight)?.closest('${selector}')`);
  const html = `<!doctype html><meta charset=utf-8><style>main{padding:38px 20px 200vh}
  input{width:190px} summary{width:135px} .gap{height:150vh}</style>
  <main><form method=get><input type=search name=q></form>
  <h2><span id=title>Viewport</span></h2>
  <a href="https://example.org/" id=link>Another page</a>
  <details><summary>Show</summary>Opened.</details>
  <div style="height:60px; overflow:auto" id="scroller"><div style="height:120px"></div>
    <span id="nested">Nested</span></div>
  <div class=gap></div><p><span id=below>Outside</span></p>
  <p id=inline>Return the <strong>floor</strong> of <em>x</em>.</p></main>`;
  try {
    await web.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent(html));
    const original = await state();
    for (const [kind, selector] of [
      ['siteSearch', 'input'],
      ['follow', '#link'],
      ['expand', 'summary'],
    ]) {
      const option = (await use()).controls.find(row => row.kind === kind);
      assert.ok(option);
      const response = await use(option.key, kind === 'siteSearch' ? 'Test' : '');
      assert.ok(await hit(response.pointer, selector));
      assert.deepEqual(await state(), original, 'no focus, zoom, scroll, selection or animation for ' + kind);
    }
    assert.ok(await hit((await use(-2, 'Viewport')).pointer, '#title'));
    assert.deepEqual(await state(), original);
    assert.ok(await hit((await use(-2, 'Nested')).pointer, '#nested'));
    assert.ok(await run("document.getElementById('scroller').scrollTop > 0"));
    assert.deepEqual(await state(), original, 'only scroll the clipped inner container');
    await run(`{
      const panel = document.getElementById('scroller');
      panel.innerHTML = '<p style="margin:0;line-height:20px">' + 'Line<br>'.repeat(7) + 'Needle</p>';
      panel.scrollTop = 0;
    }`);
    const needle = await use(-2, 'Needle');
    assert.ok(await hit(needle.pointer, '#scroller p'));
    const stats = await run(`(() => {
      const panel = document.getElementById('scroller');
      const range = document.createRange();
      range.selectNodeContents(panel.firstChild.lastChild);
      const r = range.getBoundingClientRect(), box = panel.getBoundingClientRect();
      return [panel.scrollTop, r.top - box.top, box.bottom - r.bottom];
    })()`);
    assert.ok(stats[0] > 0 && stats[1] >= 0 && Math.abs(stats[2]) < 1.1, 'reveal only the line: ' + stats);
    assert.deepEqual((await use(-2, 'Needle')).pointer, needle.pointer);
    assert.deepEqual(await state(), original, 'search leaves page, selection and focus untouched');
    assert.ok(await hit((await use(-2, 'Outside')).pointer, '#below'));
    const moved = await state();
    assert.ok(moved[1] > 0);
    assert.deepEqual(moved.slice(2), original.slice(2));
    assert.ok(await hit((await use(-2, 'Outside')).pointer, '#below'));
    assert.deepEqual(await state(), moved, 'locating visible text again must not move it');
    const mixed = await use(-2, 'Return the floor of x');
    assert.ok(await hit(mixed.pointer, '#inline'));
    assert.equal((await state())[2], '');
    assert.equal((await use(-2, 'OutsideReturn')).missing, true);
    console.log('PASS cursor hit testing, no focus, highlight or recenter, reveal only when offscreen');
  } catch (e) {
    console.error(e);
    process.exitCode = 1;
  } finally {
    web.close({ waitForBeforeUnload: false });
    owner.destroy();
    app.exit(process.exitCode || 0);
  }
});
