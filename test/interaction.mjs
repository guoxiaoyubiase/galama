// Run from the Galama repository root. Offline renderer audit with a simulated host.
// Record the requested actions only, never launch a control session or send to a model.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
const { chromium } = createRequire(resolve('package.json'))('playwright-core');
const { html, pet } = JSON.parse(
  execFileSync(
    'python',
    [
      '-B',
      '-c',
      [
        "import json,sys; sys.path.insert(0,'scripts'); import desktop,bridge",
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
  const page = await browser.newPage({ offline: true, viewport: { width: 740, height: 750 } });
  page.setDefaultTimeout(4000);
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.route('**/*', route => route.fulfill({ contentType: 'text/html', body: html }));
  await page.evaluate(pet => {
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
      jobs: [
        {
          id: 'a',
          space: 'x'.repeat(36),
          kind: 'computer',
          livePaused: true,
          title: '网页操作',
          state: 'running',
          note: '等待改口',
          ts: Date.now(),
        },
      ],
      lines: [],
      files: [],
      memories: [],
      uploads: [],
      typing: [],
      panelVisible: false,
      modelReady: true,
      control: {
        token: 'test-only',
        id: 'a',
        space: 'x'.repeat(36),
        target: 'browser',
        revision: 1,
        paused: true,
        goal: '搜索 Flask',
        count: 1,
      },
    };
    window.commands = [];
    window.addEventListener('message', e => {
      if (e.source !== view.contentWindow || e.data !== 'galama:mount') return;
      const port = e.ports[0];
      port.onmessage = ({ data: { id, input } }) => {
        const action = input.action;
        if (action === 'control') commands.push([input.operation, input.goal ?? null]);
        if (action === 'control' && input.operation === 'replace' && commands.length === 1) {
          port.postMessage({ id, ok: false, error: '演练目标拒绝' });
          return;
        }
        const value =
          action === 'snapshot' ? state : action === 'portrait' ? 'data:image/png;base64,' + pet : true;
        port.postMessage({ id, ok: true, value });
      };
    });
    view.src = 'https://galama.invalid/index.html';
    document.body.append(view);
  }, pet);
  const ui = page.frameLocator('iframe');
  const button = name => ui.getByRole('button', { name, exact: true });
  await ui.locator('#send svg').waitFor();
  await ui.locator('#text').fill('主对话草稿');
  await button('改口').click();
  const edit = ui.locator('#amend textarea');
  await edit.fill('改为搜索 Django');
  assert.equal(await button('继续').isVisible(), false);
  assert.equal(await button('改口').isVisible(), false);
  assert.equal(await button('停止').isVisible(), true);
  await button('确认改口并继续').click();
  await ui.locator('#toast').filter({ hasText: '演练目标拒绝' }).waitFor();
  assert.equal(await edit.inputValue(), '改为搜索 Django');
  await button('确认改口并继续').click();
  await ui.locator('#amend').waitFor({ state: 'hidden' });
  assert.equal(await ui.locator('#text').inputValue(), '主对话草稿');
  await button('改口').click();
  await button('取消改口，保持暂停').click();
  assert.deepEqual(await page.evaluate(() => commands), [
    ['replace', '改为搜索 Django'],
    ['replace', '改为搜索 Django'],
  ]);
  assert.match(await ui.locator('#status').textContent(), /已暂停/);
  await button('打开资料栏').click();
  await ui.locator('#tab-activity[aria-selected=true]').waitFor();
  assert.ok(await ui.locator('#railStop').isVisible());
  await ui.locator('#tab-activity').focus();
  for (const tab of ['files', 'settings', 'activity']) {
    await page.keyboard.press('ArrowRight');
    await ui.locator('#tab-' + tab + '[aria-selected=true]').waitFor();
    await page.waitForTimeout(140);
    assert.equal(await ui.locator('body').evaluate(el => el.ownerDocument.activeElement.id), 'tab-' + tab);
  }
  await button('收起资料栏').click();
  assert.equal(await ui.locator('body').evaluate(el => el.ownerDocument.activeElement.id), 'railButton');
  await button('打开资料栏').click();
  assert.ok(await ui.locator('#chat').evaluate(el => el.inert));
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => commands.length === 3);
  assert.deepEqual(await page.evaluate(() => commands.at(-1)), ['stop', null]);
  assert.deepEqual(errors, []);
  console.log(
    'PASS narrow rail keyboard focus and visible emergency stop, draft retained after failed correction, cancel stays paused',
  );
} finally {
  await browser.close();
}
