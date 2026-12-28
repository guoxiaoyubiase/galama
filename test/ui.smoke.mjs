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
      return [...document.querySelectorAll('#app,main,nav,#composer,#rail,#stage,#desktop-input,dialog[open],.panel-body')].filter(
        node => node.scrollWidth - node.clientWidth > 2).map(node => node.id || node.className);
    });
    assert.deepEqual(overflows, [], name + ' overflow ' + overflows);
    assert.doesNotMatch(await page.locator('body').innerText(), /(^|\s)(undefined|null|true|false|NaN)(?=\s|$)/,
      'invalid UI value at ' + name);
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
  for (const item of await page.locator('.suggest span').all()) {
    assert.ok(await item.evaluate(node => node.offsetHeight < 27), 'each shortcut label fits one line at 300px');
  }
  await page.setViewportSize({ width: 404, height: 802 });
  await button('设个提醒').click();
  await button('设提醒').click();
  assert.equal(await modal.getByLabel('提醒内容').inputValue(), '核对安装包签名');
  await button('取消', modal).click();
  await button('做张表格').click();
  await button('本机预览').click();
  await page.locator('table').getByText('签名复核').waitFor();
  await button('放弃').click();
  await button('管家').click();
  for (const example of ['用记事本写下：个人记录', '搜索：周末天气']) {
    await page.locator('#goal').fill(example);
    await button('本机预览').click();
    await button('放弃').click();
    await button('管家').click();
  }
  assert.equal(f.calls.length, 0);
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
  await button('管家').click();
  await page.locator('#nudge').getByText('正在跟进 2 项').waitFor();
  await page.locator('#nudge .inflight').click();
  await modal.getByText('正在跟进', { exact: true }).waitFor();
  await button('关闭', modal).click();
  await page.locator('nav button').nth(1).click();
  await writeFile(join(f.dataPath, 'p0', 'README.md'), '# 安装\n');
  for (const [index, item] of f.calls.entries()) {
    if (!index) continue;
    if (item.project.projectId === 'p0') {
      f.finish(index, { complete: true, summary: '已补充安装步骤，并核对安装标题。', files: ['README.md'] });
    } else {
      f.ops.get(item.operation.commandId).status = 'needs_attention';
    }
  }
  await refresh();
  await page.getByText('检查通过', { exact: true }).first().waitFor();
  await snap('work');
  await button('管家').click();
  await page.mouse.move(2, 2);
  await snap('nudge');
  await button('查看动态').click();
  await modal.getByText('ZCode 等你审批', { exact: true }).waitFor();
  await snap('activity');
  await button('进度表预览', modal).click();
  await page.locator('table').getByText('核对桌面端启动流程').waitFor();
  await snap('progress-sheet');
  await button('放弃').click();
  await page.locator('#desktop-input').waitFor();
  await page.setViewportSize({ width: 300, height: 582 });
  await snap('desk-narrow');
  await button('管家').click();
  await snap('nudge-narrow');
  await page.setViewportSize({ width: 920, height: 790 });
  await page.locator('#rail').waitFor();
  await snap('activity-wide');
  await page.locator('nav button').nth(1).click();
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
  await writeFile(join(f.dataPath, 'p0', 'README.md'), '# 安装\n');
  await button('重新检查', modal).click();
  await modal.getByText('需修改', { exact: true }).first().waitFor();
  await button('关闭', modal).click();
  await button('查看动态').click();
  await button('拟好返工要求', modal).click();
  assert.match(await modal.getByLabel('返工要求').inputValue(), /第 2 条.*核对签名/);
  await snap('follow-revision');
  await button('取消', modal).click();
  assert.equal(f.calls.length, 4);
  await writeFile(join(f.dataPath, 'p0', 'README.md'), '# 安装\n- 核对签名\n');
  await button('查看验收').click();
  await button('重新检查', modal).click();
  await modal.getByText('检查通过', { exact: true }).first().waitFor();
  await button('验收', modal).click();
  await button('确认验收', modal).click();
  await page.locator('#main').getByText('已验收', { exact: true }).waitFor();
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
  await page.evaluate(() => { window.zcode.theme = 'light'; window.zcode.listener(); });
  await page.locator('#goal').fill('15分钟后提醒我核对安装包签名');
  await page.locator('#goal').press('Control+Enter');
  await modal.getByText('提醒内容', { exact: true }).waitFor();
  assert.equal(await modal.getByLabel('提醒内容').inputValue(), '核对安装包签名');
  await snap('reminder');
  await button('保存提醒', modal).click();
  await button('查看动态').click();
  await modal.getByText('核对安装包签名', { exact: true }).waitFor();
  const tool = f.ctx.view.tools;
  const activeTopic = (await tool.snapshot.run({})).topic.id;
  const quick = await tool.change.run({ action: 'remind', title: '在动态里等提醒', at: Date.now() + 900, topic: activeTopic });
  assert.ok(quick.ok, quick.error);
  await modal.getByText('提醒到时间了', { exact: true }).waitFor();
  await button('完成提醒', modal).click();
  await modal.waitFor({ state: 'hidden' });
  await button('查看动态').click();
  assert.equal(await modal.getByText('在动态里等提醒').count(), 0);
  await modal.getByText('核对安装包签名', { exact: true }).waitFor();
  await button('15 分钟后', modal).click();
  await modal.waitFor({ state: 'hidden' });
  await page.waitForFunction(() => !document.body.hasAttribute('aria-busy'));
  assert.equal(await page.locator('#nudge .nudge').count(), 0);
  await page.locator('#goal').fill('电脑：记事本写下：发布清单 <img onerror=alert(1)>');
  await button('本机预览').click();
  await page.locator('.doc-body').getByText('发布清单').waitFor();
  assert.equal(await page.locator('img').count(), 0);
  await button('修改').click();
  await modal.getByLabel('内容', { exact: true }).fill('发布清单\n版本号 · 签名');
  await button('更新预览', modal).click();
  await page.locator('.doc-body').getByText(/版本号/).waitFor();
  await button('确认新建').click();
  await page.locator('.local-file').waitFor();
  await button('制作表格').click();
  await page.locator('#instruction').press('Control+Enter');
  await page.locator('table').getByText('小林').waitFor();
  await page.locator('#toast').evaluate(n => { n.hidden = true; });
  await page.mouse.move(2, 2);
  await snap('desktop-preview');
  await page.setViewportSize({ width: 300, height: 582 });
  await snap('desk-table-small');
  await button('放弃').click();
  await page.locator('#instruction').fill('打开 https://example.org/');
  await page.locator('#instruction').press('Control+Enter');
  await button('确认访问').click();
  await modal.getByText('https://example.org/', { exact: true }).waitFor();
  await button('取消', modal).click();
  await button('放弃').click();
  await page.locator('#instruction').fill('请整理一份发布说明。');
  await page.setViewportSize({ width: 404, height: 802 });
  await button('模型规划').click();
  await snap('writer');
  await button('生成预览', modal).click();
  await page.locator('#main').getByText('进行中', { exact: true }).waitFor();
  assert.equal(f.calls.length, 5);
  f.finish(4, { text: '发布说明\n第一轮验收完成。' });
  await refresh();
  await page.locator('.doc-body').getByText(/第一轮验收/).waitFor();
  await button('确认新建').click();
  await page.locator('.local-file').nth(1).waitFor();
  await button('管家').click();
  await page.locator('#main .local-file').nth(1).waitFor();
  await snap('desk-chat');
  await button('电脑').click();
  await button('选取控件').click();
  await snap('choose-control');
  await button('取消', modal).click();
  await button('试试连续操作').click();
  await page.locator('#instruction').press('Control+Enter');
  await page.getByText('第 1 步，共 2 步').waitFor();
  await button('确认新建').click();
  await button('下一步预览').waitFor();
  assert.equal(await button('确认新建').count(), 0);
  await snap('between-steps');
  await button('下一步预览').click();
  await page.getByText('第 2 步，共 2 步').waitFor();
  await page.mouse.move(1, 1);
  await snap('sequence');
  await button('取消剩余').click();
  await page.locator('#instruction').waitFor();
  assert.equal(await page.locator('#main .local-file').count(), 3);
  assert.equal(f.calls.length, 5);
  assert.deepEqual(errors, []);
  console.log('galama UI: portraits, planning, dispatch, delivery, review, settings, reminders, activity, office previews, cancellation and writer, light/dark, narrow/wide OK');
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
