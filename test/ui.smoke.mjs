// Optional local visual test. No browser or mock code ships with the plugin.
// Provide playwright-core via GALAMA_PLAYWRIGHT and a Chromium binary via GALAMA_BROWSER.
import { createRequire } from 'node:module';
import { mkdir, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { strict as assert } from 'node:assert';
import { fakeHost } from './fixture.js';
import { activate, deactivate } from '../plugins/galama/extension.js';

const { chromium } = createRequire(import.meta.url)(process.env.GALAMA_PLAYWRIGHT || 'playwright-core');
const f = await fakeHost();
f.ctx.extension.path = join(f.dataPath, 'plugin');
const debug = process.env.GALAMA_DEBUG === '1';
const browser = await chromium.launch({ headless: true, executablePath: process.env.GALAMA_BROWSER,
  args: ['--disable-background-networking', '--disable-component-update', '--disable-sync', '--no-first-run'] });
const errors = [];
try {
  await activate(f.ctx);
  const page = await browser.newPage({ viewport: { width: 404, height: 802 }, deviceScaleFactor: 1 });
  page.on('pageerror', e => errors.push(e.message));
  page.on('console', msg => { if (msg.type() === 'error' || debug) console.log(msg.text().slice(0, 250)); });
  page.setDefaultTimeout(9000);
  await page.route(/^https?:/, route => { errors.push('unexpected network request'); return route.abort(); });
  await page.exposeFunction('tool', async (name, args) => {
    const value = await f.ctx.view.tools[name].run(args);
    if (debug) console.log(name, args.action || '', value.error || value.access || value.ok || '');
    return { structuredContent: value };
  });
  await page.exposeFunction('resources', () => ({ resources: Object.keys(f.ctx.view.resources).map(uri => ({ uri })) }));
  await page.exposeFunction('resource', async uri => ({ contents: [{ uri, text: await f.ctx.view.resources[uri].read() }] }));
  await page.addInitScript(() => {
    window.zcode = {
      ready: async () => {}, subscribe(fn) { this.listener = fn; }, theme: 'light',
      listResources: () => window.resources(), readResource: uri => window.resource(uri),
      callTool: (name, args) => window.tool(name, args),
    };
  });
  await mkdir('dist/qa', { recursive: true });
  const snap = async name => {
    const overflows = await page.evaluate(() => {
      return [...document.querySelectorAll('#app,main,nav,#composer,dialog[open],.panel-body')].filter(
        node => node.scrollWidth - node.clientWidth > 2).map(node => node.id || node.className);
    });
    assert.deepEqual(overflows, [], name + ' overflow ' + overflows);
    await page.screenshot({ path: 'dist/qa/' + name + '.png' });
  };
  const button = (name, root = page) => root.getByRole('button', { name, exact: true });
  const modal = page.getByRole('dialog');
  const refresh = async () => {
    await button('刷新项目与会话').click();
    await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
  };
  await page.goto(new URL('../plugins/galama/view.html', import.meta.url).href);
  await page.waitForSelector('body[data-ready="true"]');
  const waitPortrait = name => page.waitForSelector('html[data-portrait="' + name + '"]');
  await waitPortrait('glm');
  const artLoaded = () => page.locator('.illustration').evaluate(async node => {
    const style = getComputedStyle(node).backgroundImage;
    if (!style.startsWith('url("data:image/png;base64,')) return false;
    const img = new Image();
    img.src = style.slice(5, -2);
    await img.decode();
    return img.naturalWidth > 512;
  });
  assert.equal(await artLoaded(), true, 'GLM artwork must decode');
  assert.equal(await page.locator('.brand').textContent(), '小狐娘');
  await refresh();
  await snap('home');
  const geometry = async () => Promise.all(['.brand', '.illustration', 'h1', '#composer'].map(s => page.locator(s).boundingBox()));
  const baseline = await geometry();
  for (const name of ['study', 'focus', 'success', 'glm']) {
    await page.locator(name === 'focus' ? '.illustration' : '#next-art').click();
    await waitPortrait(name);
    assert.equal(await artLoaded(), true, name);
    assert.deepEqual(await geometry(), baseline, 'Changing artwork must not shift text or controls.');
    await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
    await page.locator('#toast').evaluate(n => { n.hidden = true; });
    await page.mouse.move(1, 1);
    await snap('portrait-' + name);
  }
  await page.setViewportSize({ width: 300, height: 582 });
  await snap('narrow');
  await page.setViewportSize({ width: 404, height: 802 });
  await button('补齐安装文档').click();
  await button('发送').click();
  await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
  assert.equal(f.calls.length, 1);
  await waitPortrait('study');
  const spec = { title: '补齐安装指南', prompt: '整理安装要求和运行步骤，写入 README.md。',
    checks: [{ kind: 'heading', file: 'README.md', all: ['安装'] }] };
  f.finish(0, { reply: '先整理安装步骤，再独立核对桌面端启动流程。两个项目可以并行处理。',
    tasks: [spec, { title: '核对桌面端启动流程', prompt: '核对首次启动流程，记录缺失的依赖和验证步骤。', checks: [] }] });
  await refresh();
  await button('选择项目并派发').waitFor();
  assert.equal(await page.locator('.byline strong').first().textContent(), '小狐娘');
  await snap('plan');
  await button('选择项目并派发').click();
  const projects = modal.getByRole('combobox');
  await projects.nth(0).selectOption({ index: 1 });
  await projects.nth(1).selectOption({ index: 2 });
  await snap('dispatch');
  await button('确认派发', modal).click();
  await page.getByText('进行中', { exact: true }).first().waitFor();
  assert.equal(f.calls.length, 3);
  await waitPortrait('focus');
  await writeFile(join(f.dataPath, 'p0', 'README.md'), '# 安装\n');
  for (const [index, item] of f.calls.entries()) {
    if (!index) continue;
    if (item.project.projectId === 'p0') {
      f.finish(index, { complete: true, summary: '补充安装步骤 <img onerror=alert(1)>', files: ['README.md'] });
    } else {
      f.ops.get(item.operation.commandId).status = 'needs_attention';
    }
  }
  await refresh();
  await page.getByText('检查通过', { exact: true }).first().waitFor();
  await snap('work');
  await page.evaluate(() => { window.zcode.theme = 'dark'; window.zcode.listener(); });
  await page.setViewportSize({ width: 700, height: 540 });
  await snap('dark');
  await page.setViewportSize({ width: 404, height: 802 });
  await page.locator('nav button').nth(2).click();
  await snap('delivery');
  await button('查看验收').click();
  await modal.getByText(/补充安装步骤/).waitFor();
  assert.equal(await page.locator('img').count(), 0);
  await button('返工', modal).click();
  await modal.getByLabel('返工要求').fill('请在最后加一项签名检查。');
  await modal.getByText('新增“必须包含”检查').click();
  assert.equal(await modal.getByRole('combobox').inputValue(), 'README.md');
  await modal.getByLabel('必须包含的原文').fill('核对签名');
  await snap('revision');
  await button('确认返工', modal).click();
  await page.getByText('进行中', { exact: true }).first().waitFor();
  assert.equal(f.calls.length, 4);
  assert.match(f.calls[3].prompt, /"all":\["核对签名"\]/u);
  await writeFile(join(f.dataPath, 'p0', 'README.md'), '# 安装\n- 核对签名\n');
  f.finish(3, { complete: true, summary: '补充签名检查', files: ['README.md'] });
  await refresh();
  await page.getByText('检查通过', { exact: true }).first().waitFor();
  await button('查看验收').click();
  await modal.getByText(/包含.*核对签名/).first().waitFor();
  await button('验收', modal).click();
  await button('确认验收', modal).click();
  await page.getByText('已验收', { exact: true }).waitFor();
  await page.locator('nav button').nth(1).click();
  await button('新建任务').click();
  await modal.getByLabel('任务标题').fill('手动任务');
  await modal.getByLabel('任务说明').fill('运行检查');
  await button('添加规则').click();
  await modal.getByLabel('规则类型').selectOption('contains');
  await modal.getByLabel('相对文件路径').fill('test.txt');
  await modal.getByLabel('检查关键词').fill('ok');
  await snap('edit');
  await button('保存草稿').click();
  await page.getByText('手动任务', { exact: true }).waitFor();
  await button('设置').click();
  await modal.getByRole('radio', { name: '点赞' }).check();
  const info = modal.locator('.monitor-info');
  assert.equal(await info.isVisible(), false);
  const fitsBetweenBars = () => modal.evaluate(node => {
    const body = node.querySelector('.panel-body').getBoundingClientRect();
    return body.top >= node.querySelector('.panel-title').getBoundingClientRect().bottom - 1 &&
      body.bottom <= node.querySelector('.panel-actions').getBoundingClientRect().top + 1;
  });
  assert.ok(await fitsBetweenBars());
  assert.ok(await modal.locator('.panel-body').evaluate(n => n.scrollHeight <= n.clientHeight + 1));
  await page.locator('#toast').waitFor({ state: 'hidden' });
  await snap('settings');
  await page.setViewportSize({ width: 300, height: 582 });
  assert.ok(await fitsBetweenBars());
  await snap('settings-narrow');
  await page.setViewportSize({ width: 404, height: 802 });
  await modal.getByLabel('项目并发数').selectOption('1');
  await modal.getByText('生成桌面悬浮窗状态文件').click();
  assert.ok(await info.isVisible());
  assert.ok((await modal.getByLabel('悬浮窗启动文件').inputValue()).endsWith('galama-monitor.cmd'));
  assert.ok(await fitsBetweenBars());
  await button('保存', modal).click();
  await modal.waitFor({ state: 'hidden' });
  await waitPortrait('success');
  await button('新建话题').click();
  await modal.getByLabel('话题名称').fill('下个版本');
  await button('保存', modal).click();
  await modal.waitFor({ state: 'hidden' });
  await page.getByText('今天想完成什么？', { exact: true }).waitFor();
  await snap('dark-home');
  await page.reload();
  await waitPortrait('success');
  await button('设置').click();
  assert.ok(await modal.getByRole('radio', { name: '点赞' }).isChecked());
  assert.ok(await info.isVisible());
  assert.ok((await modal.getByLabel('状态文件', { exact: true }).inputValue()).endsWith('status.txt'));
  await modal.getByText('生成桌面悬浮窗状态文件').click();
  assert.equal(await info.isVisible(), false);
  await modal.getByRole('radio', { name: '自动轮换' }).check();
  await button('保存', modal).click();
  await modal.waitFor({ state: 'hidden' });
  await waitPortrait('study');
  assert.deepEqual(errors, []);
  console.log('galama UI: four portraits, stable layout, planning, dispatch, delivery, review, editing, settings, topics, light/dark, narrow/wide OK');
} catch (e) {
  const page = browser.contexts()[0]?.pages()[0];
  if (page) {
    console.log(await page.locator('body').innerText().then(s => s.slice(-800)));
    await page.screenshot({ path: 'dist/qa/failure.png' }).catch(() => {});
  }
  console.error(errors);
  throw e;
} finally {
  await browser.close();
  await deactivate();
  await f.dispose();
}
