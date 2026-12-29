// Optional offline startup regression. Load the real packaged iframe in a
// temporary headless browser and fail only synthetic MessagePort requests.
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { chromium } from 'playwright-core';

const { html, pet } = JSON.parse(
  execFileSync(
    'python',
    [
      '-B',
      '-c',
      [
        "import json,sys; sys.path.insert(0,'scripts')",
        'import desktop,bridge',
        'art=dict(desktop.portraits())',
        "print(json.dumps(dict(html=bridge.inlay(art['sidebar.png']).decode(),pet=bridge.b64(art['pet.png']))))",
      ].join('\n'),
    ],
    { encoding: 'utf8' },
  ),
);

const browser = await chromium.launch({
  channel: 'msedge',
  headless: true,
  args: ['--disable-background-networking', '--disable-sync'],
});
try {
  for (const failures of [1, 2]) {
    const page = await browser.newPage({ offline: true, viewport: { width: 740, height: 750 } });
    page.setDefaultTimeout(6000);
    const errors = [];
    page.on('pageerror', e => errors.push(e.message));
    await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }));
    await page.evaluate(
      ({ pet, failures }) => {
        const view = document.createElement('iframe');
        view.width = '710';
        view.height = '700';
        view.setAttribute('sandbox', 'allow-scripts');
        const state = {
          space: { id: 'x'.repeat(36), title: '小狐娘' },
          spaces: [],
          permission: 'follow',
          settings: { pose: 'pet', theme: 'dark', proactive: true },
          paging: {},
          messages: [],
          projects: [],
          jobs: [],
          lines: [],
          files: [],
          typing: [],
          panelVisible: false,
          modelReady: true,
        };
        window.calls = { snapshot: 0, portrait: 0, send: 0 };
        window.addEventListener('message', e => {
          if (e.source !== view.contentWindow || e.data !== 'galama:mount') return;
          const port = (window.port = e.ports[0]);
          port.onmessage = ({ data: { id, input } }) => {
            const action = input.action;
            if (Object.hasOwn(calls, action)) calls[action]++;
            const fail =
              (action === 'snapshot' && calls.snapshot <= failures) ||
              (action === 'portrait' && calls.portrait === 1);
            const value =
              action === 'snapshot' ? state : action === 'portrait' ? 'data:image/png;base64,' + pet : true;
            port.postMessage({
              id,
              ok: !fail,
              value: fail ? undefined : value,
              error: fail ? 'offline' : undefined,
            });
          };
        });
        view.src = 'https://galama.invalid/index.html';
        document.body.append(view);
      },
      { pet, failures },
    );
    const frame = page.frameLocator('iframe');
    const retry = frame.getByRole('button', { name: '重新连接' });
    await retry.waitFor();
    if (failures === 2) {
      await page.waitForFunction(() => calls.snapshot === 2);
      await retry.click();
    }
    await frame.locator('#send svg').waitFor();
    await frame.locator('#alert').waitFor({ state: 'hidden' });
    const avatar = frame.locator('#avatar');
    await page.waitForFunction(() => calls.portrait === 1);
    const view = page.frames().find(f => f.url() === 'https://galama.invalid/index.html');
    await view.waitForFunction(() => !document.getElementById('avatar').dataset.pose);
    await avatar.evaluate(img => img.decode());
    assert.equal(await avatar.evaluate(img => img.naturalHeight), 44);
    await frame.locator('#text').fill('未发送草稿');
    await page.evaluate(() => port.postMessage({ event: 'update' }));
    await page.waitForFunction(() => calls.portrait === 2);
    await view.waitForFunction(() => document.getElementById('avatar').naturalHeight === 372);
    assert.equal(await avatar.evaluate(img => img.naturalHeight), 372);
    assert.equal(await frame.locator('#text').inputValue(), '未发送草稿');
    assert.deepEqual(await page.evaluate(() => calls), { snapshot: failures + 2, portrait: 2, send: 0 });
    assert.deepEqual(errors, []);
    console.log(
      'PASS',
      failures === 1 ? 'automatic' : 'manual',
      'snapshot retry, same pose and unsent draft',
    );
    await page.close();
  }
} finally {
  await browser.close();
}
