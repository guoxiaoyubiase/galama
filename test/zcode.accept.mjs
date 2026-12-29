// UI tests run the delivered Windows executable with a fresh profile.
// A real model call is possible only when --live is explicitly supplied.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { setTimeout as sleep } from 'node:timers/promises';
import { DatabaseSync } from 'node:sqlite';
const { _electron } = createRequire(import.meta.url)(process.env.GALAMA_PLAYWRIGHT || 'playwright-core');
const testDir = process.env.GALAMA_TEST_DIR || tmpdir();
const runtime = resolve(process.env.GALAMA_TEST_RUNTIME);
const exe = join(runtime, 'ZCode-Win7.exe');
const profile = await mkdtemp(join(testDir, 'zui-'));
const home = join(profile, 'ZCode-Win7'),
  zprofile = join(home, 'profile');
await mkdir(zprofile, { recursive: true });
const flag = key => process.argv.includes('--' + key);
const live = flag('live'),
  shortcut = flag('shortcut'),
  baseline = flag('baseline');
const env = { ZCODE_DISABLE_FIXED_REMOTE_DEBUGGING_PORT: '1', LANG: 'zh_CN.UTF-8' };
for (const k of [
  'SystemRoot',
  'SystemDrive',
  'COMSPEC',
  'PATH',
  'PATHEXT',
  'WINDIR',
  'ProgramFiles',
  'ProgramFiles(x86)',
  'ProgramData',
  'USERNAME',
  'COMPUTERNAME',
  'PROCESSOR_ARCHITECTURE',
])
  if (process.env[k]) env[k] = process.env[k];
for (const k of ['HOME', 'USERPROFILE', 'LOCALAPPDATA', 'APPDATA', 'TEMP', 'TMP']) env[k] = profile;
if (live) {
  env.OPENAI_API_KEY = process.env.OPENAI_API_KEY;
  assert.ok(env.OPENAI_API_KEY);
}
console.log('Fresh Desktop profile', profile);
let app, page, frame, nav;
const errors = [];
const shoot = async (name, p = page) =>
  p.screenshot({ path: join(profile, name + '.png'), animations: 'disabled', scale: 'css', timeout: 7000 });
const enableErrors = p => {
  p.on('pageerror', e => {
    const msg = e.message.slice(0, 260);
    if (!errors.includes(msg)) errors.push(msg);
  });
  p.on('console', m => {
    if (
      (m.type() === 'error' || m.type() === 'warning') &&
      /galama|inlay|sandboxed|blocked script|unhandled|not allowed to load local|content security policy|preload/i.test(
        m.text(),
      )
    ) {
      const msg = m.text().slice(0, 200);
      if (!errors.includes(msg)) errors.push(msg);
    }
  });
};
async function onboard() {
  for (let i = 0; i < 48 && !(await nav.isVisible()); i++) {
    for (const text of ['使用 API key', '暂时跳过', '跳过', 'Use API key', 'Skip for now', 'Skip']) {
      const el = page.getByText(text, { exact: true }).first();
      if (await el.isVisible()) {
        await el.click({ timeout: 2000 }).catch(() => {});
        await sleep(550);
        break;
      }
    }
    if (await page.getByTestId('plugin-store-sidebar-open').isVisible()) break;
    await sleep(450);
  }
  await sleep(550);
}
const boot = async () => {
  app = await _electron.launch({
    executablePath: exe,
    env,
    cwd: profile,
    chromiumSandbox: true,
    timeout: 30000,
    args: [
      '--force-device-scale-factor=1',
      '--disable-background-networking',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-extensions',
      '--user-data-dir=' + zprofile,
      '--lang=zh-CN',
      ...(shortcut ? ['--galama'] : []),
      ...(live ? [] : ['--proxy-server=http://127.0.0.1:9']),
    ],
  });
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(18000);
  enableErrors(page);
  const actual = await app.evaluate(({ app }) => app.getPath('userData'));
  assert.equal(actual, zprofile);
  await page.waitForLoadState('domcontentloaded');
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(w =>
      w.webContents.getURL().includes('/renderer/index.html'),
    );
    if (w) {
      if (w.isMaximized()) w.unmaximize();
      w.setContentSize(1260, 816);
      w.showInactive();
    }
  });
  nav = page.getByTestId(baseline ? 'plugin-store-sidebar-open' : 'galama-sidebar-open');
  await onboard();
  await shoot('navigation');
  await nav.waitFor({ timeout: 5000 });
  assert.equal(await nav.count(), 1);
  if (!shortcut) await nav.click();
  if (baseline) {
    await sleep(1200);
    await app.evaluate(({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows().find(win =>
        win.webContents.getURL().includes('/renderer/index.html'),
      );
      win.setContentSize(1000, 690);
    });
    await sleep(500);
    console.log('Unmodified ZCode diagnostics', errors);
    return;
  }
  await page.getByTestId('galama-desktop-main').waitFor();
  if (shortcut) console.log('PASS --galama direct navigation');
  frame = page.frameLocator('[data-galama-main]');
  await frame.locator('#send svg').waitFor();
  await frame.locator('#avatar').evaluate(el => el.decode());
  await sleep(550);
  assert.equal(await nav.getAttribute('aria-pressed'), 'true');
  const rect = await page.getByTestId('galama-desktop-main').boundingBox();
  assert.ok(rect.width > 580);
  await shoot('main');
  console.log('PASS native sidebar to main view', Math.round(rect.width), Math.round(rect.height));
};
const button = (where, name) => where.getByRole('button', { name, exact: true });
async function close() {
  if (app) await app.evaluate(({ app }) => app.exit(0)).catch(() => {});
  await app?.close().catch(() => {});
  app = null;
  page = null;
}

function stats() {
  const counts = {};
  for (const [db, rows] of [
    ['cli/db/db.sqlite', ['session', 'message', 'session_input', 'session_entry']],
    ['v2/tasks-index.sqlite', ['tasks', 'projects', 'session_creation_commands']],
  ]) {
    const d = new DatabaseSync(join(home, '.zcode', db), { readOnly: true });
    for (const key of rows) counts[key] = d.prepare('SELECT count(*) AS n FROM ' + key).get().n;
    d.close();
  }
  return counts;
}
async function send(goal, where = frame) {
  const n = await where.locator('.msg.user').count();
  await where.locator('#text').fill(goal);
  await where.locator('#text').press('Enter');
  await where.locator('.msg.user').nth(n).waitFor();
}
async function settled(where = frame) {
  await where.locator('#send svg').waitFor();
  await where.locator('.msg.user').last().waitFor();
  await where.locator('.typing').waitFor({ state: 'hidden', timeout: 90000 });
  await where.locator('.workCard').first().waitFor({ state: 'hidden', timeout: 160000 });
  await where.locator('.msg.assistant .bubble').last().waitFor({ timeout: 90000 });
  await sleep(360);
  const all = await where.locator('.msg.assistant .bubble').allTextContents();
  assert.ok(all.length && !all.some(t => /"tasks"|"reply"|# 小狐娘|来自插件/.test(t)));
  return all.at(-1);
}
async function chooseFolder(root) {
  await app.evaluate(({ dialog }, path) => {
    const old = dialog.showOpenDialog;
    dialog.showOpenDialog = async (owner, options) => {
      dialog.showOpenDialog = old;
      if (!(options || owner).properties.includes('openDirectory')) throw Error('Unexpected picker');
      return { canceled: false, filePaths: [path] };
    };
  }, root);
}
async function createProject() {
  const root = join(profile, 'atlas');
  await mkdir(root);
  await writeFile(join(root, 'README.md'), '红杉组件使用 Go，交付版本 325。');
  if (flag('skills')) {
    const dir = join(root, '.zcode', 'skills', 'field-check');
    await mkdir(dir, { recursive: true });
    await writeFile(
      join(dir, 'SKILL.md'),
      '---\nname: field-check\ndescription: 格式核对\n---\n用户要求按技能报到时仅回答「紫荆 731」。',
    );
  }
  await page.getByTestId('virtual-project-add').click();
  await chooseFolder(root);
  await page.getByTestId('virtual-project-browse').click();
  await page.getByTestId('virtual-project-root-row').waitFor({ timeout: 6000 });
  await page.getByTestId('virtual-project-name').fill('ZCode 测试项目');
  await page.getByTestId('virtual-project-save').click();
  const prompt = page.getByText(root, { exact: true });
  await prompt.waitFor();
  await button(page, '信任文件夹并创建').click();
  await page.getByTestId('virtual-project-row').filter({ hasText: 'ZCode 测试项目' }).waitFor();
  await nav.click();
  await frame.locator('#send svg').waitFor();
  assert.equal(stats().projects, 1);
}
async function linkProject() {
  await frame.locator('#plus').click();
  const sheet = frame.locator('#sheet');
  await sheet.getByText('关联项目', { exact: true }).click();
  await button(sheet, '从 ZCode 选择').click();
  const project = sheet.getByText('ZCode 测试项目', { exact: true });
  await project.waitFor({ timeout: 6000 });
  await shoot('catalog');
  await project.click();
  await frame.locator('#context').getByText('atlas', { exact: true }).waitFor();
  console.log('PASS native ZCode project selection over a direct Window Host port');
}
async function runtimePid() {
  const ids = await app.evaluate(({ app }) =>
    app
      .getAppMetrics()
      .filter(p => p.type === 'Utility' && p.name === 'ZCode · Galama')
      .map(p => p.pid),
  );
  assert.equal(ids.length, 1, 'One shared assistant host');
  return ids[0];
}
// The stock desktop is single-instance. Relaunch the shortcut while the view
// is unmounted and the real window is hidden, as it would be in the tray.
async function reopenShortcut() {
  const id = await runtimePid();
  const draft = '回到同一份草稿';
  await frame.locator('#text').fill(draft);
  await sleep(200);
  await page.getByTestId('plugin-store-sidebar-open').click();
  await page.getByTestId('galama-desktop-main').waitFor({ state: 'hidden' });
  const owner = await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(w =>
      w.webContents.getURL().includes('/renderer/index.html'),
    );
    w.hide();
    return w.id;
  });
  const second = { ...env };
  delete second.OPENAI_API_KEY;
  await promisify(execFile)(
    exe,
    ['--user-data-dir=' + zprofile, '--galama', '--disable-background-networking'],
    {
      cwd: profile,
      env: second,
      windowsHide: true,
      timeout: 20000,
    },
  );
  await frame.locator('#send svg').waitFor();
  assert.equal(await frame.locator('#text').inputValue(), draft);
  await frame.locator('#text').fill('');
  assert.equal(await runtimePid(), id);
  assert.deepEqual(
    await app.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows()
        .filter(w => w.isVisible())
        .map(w => w.id),
    ),
    [owner],
  );
  console.log('PASS second shortcut reuses original desktop, draft and singleton host');
}
async function recovery() {
  const id = await runtimePid();
  // This intentionally terminates only the isolated QA utility owned by
  // this fresh Electron instance, after checking identity in the main process.
  await app.evaluate(
    ({ app }, { id, zprofile }) => {
      if (
        app.getPath('userData') !== zprofile ||
        !app.getAppMetrics().some(p => p.type === 'Utility' && p.name === 'ZCode · Galama' && p.pid === id)
      )
        throw Error('QA child mismatch');
      process.kill(id);
    },
    { id, zprofile },
  );
  await sleep(2500);
  const fresh = await runtimePid();
  assert.notEqual(fresh, id);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await onboard();
  await page.getByTestId('galama-sidebar-open').click({ timeout: 20000 });
  await frame.locator('#send svg').waitFor();
  // --chief can also link two directories without the native catalog fixture.
  const linked = flag('catalog') || flag('chief');
  if (linked)
    await frame
      .locator('#context')
      .getByText(flag('chief') ? '2 个项目' : 'atlas', { exact: true })
      .waitFor();
  assert.equal(await runtimePid(), fresh);
  await frame.locator('#plus').click();
  const sheet = frame.locator('#sheet');
  await sheet.getByText(linked ? '管理项目' : '关联项目', { exact: true }).click();
  await button(sheet, '从 ZCode 选择').click();
  await sheet.getByText(/没有其他 ZCode 项目/).waitFor();
  await button(sheet, '关闭').click();
  console.log('PASS new host after failure, same host after reload, restored Window Host port');
}
async function coordination() {
  const rail = frame.locator('#railBody'),
    sheet = frame.locator('#sheet');
  const tab = name => frame.getByRole('tab', { name, exact: true }).click();
  const dismiss = () => button(sheet, '关闭').click();
  await tab('自定义');
  await rail.getByText('模型搭配', { exact: true }).click();
  for (const name of ['管家模型 ID', '任务模型 ID'])
    assert.equal(await sheet.getByLabel(name).inputValue(), 'gpt-6-luna');
  const check = async (profile, a, w) => {
    await sheet.getByLabel('模型预设').selectOption(profile);
    assert.equal(await sheet.getByLabel('管家推理强度').inputValue(), a);
    assert.equal(await sheet.getByLabel('任务推理强度').inputValue(), w);
  };
  await check('fast', 'low', 'low');
  await check('deep', 'high', 'high');
  await check('balanced', 'auto', 'medium');
  await button(sheet, '保存').click();
  await rail.getByText(/均衡 · gpt-6-luna/).waitFor();
  await rail.getByText('模型搭配', { exact: true }).click();
  assert.equal(await sheet.getByLabel('模型预设').inputValue(), 'balanced');
  assert.equal(await sheet.getByLabel('任务推理强度').inputValue(), 'medium');
  await dismiss();
  console.log('PASS three model presets and persisted coordinator / worker effort');
  const parallel = rail.locator('label').filter({ hasText: '后台并发上限' }).locator('select');
  await parallel.selectOption('4');
  await sleep(250);
  assert.equal(await parallel.inputValue(), '4');
  await tab('活动');
  for (const [index, [name, body]] of [
    ['atlas', '红杉组件使用 Go，交付版本 325。'],
    ['pole', '石竹组件使用 Python，交付版本 817。'],
  ].entries()) {
    if (index === 0 && flag('catalog')) {
      await linkProject();
      continue;
    }
    const root = join(profile, name);
    await mkdir(root);
    await writeFile(join(root, 'README.md'), body);
    await chooseFolder(root);
    await frame.locator('#plus').click();
    await sheet.getByText(index ? '管理项目' : '关联项目', { exact: true }).click();
    await button(sheet, index ? '再关联一个项目' : '选择文件夹').click();
    await frame
      .locator('#context')
      .getByText(index ? '2 个项目' : name, { exact: true })
      .waitFor();
  }
  await rail.getByText('我的事项', { exact: true }).click();
  await sheet.locator('#panelBody').getByText('新建事项', { exact: true }).click();
  await sheet.getByLabel('事项名称').fill('双端交付核对');
  await sheet.getByLabel('希望达成的目标').fill('根据项目内的 README 核对发布版本');
  await sheet.getByLabel(/事项简报/).fill('一个组件一行。');
  const approved = '版本号保持原文。';
  await writeFile(join(profile, 'pole', 'AGENTS.md'), approved + '\n其他不需要导入的约定。');
  await button(sheet, '项目约定').last().click();
  const text = sheet.getByLabel('项目根目录 AGENTS.md');
  await text.evaluate((el, length) => el.setSelectionRange(0, length), approved.length);
  await button(sheet, '加入简报').click();
  assert.equal(await sheet.getByLabel(/事项简报/).inputValue(), '一个组件一行。\n' + approved);
  console.log('PASS only chosen AGENTS.md text enters the workline brief');
  const choices = sheet.getByRole('checkbox');
  assert.equal(await choices.count(), 2);
  for (const item of await choices.all()) await item.check();
  await shoot('line-edit');
  await button(sheet, '保存').click();
  await frame.locator('#context').getByText('双端交付核对', { exact: true }).waitFor();
  console.log('PASS coordinator settings, two real project roots, create a pinned workline');
  if (live) {
    await send(
      '请分别派发两项并行的只读任务，让 ZCode 读取 atlas 和 pole 项目各自的 README.md，找出组件名、语言和版本号。等这两项都返回之后，用真实结果汇总成一份 Excel 表格，三列是组件名、语言和版本号。',
    );
    const approve = frame.locator('#thread .workCard').getByText('确认执行', { exact: true });
    await approve.nth(1).waitFor({ timeout: 90000 });
    const requests = await frame.locator('#thread .workCard .summary').allTextContents();
    assert.equal(requests.length, 2);
    for (const name of ['atlas', 'pole']) assert.ok(requests.some(x => x.includes('「' + name + '」')));
    await shoot('line-confirm');
    await approve.first().click();
    await approve.first().click();
    if (flag('reopen')) await reopenShortcut();
    const table = frame.locator('#thread .fileCard table').last();
    const blocker = frame.locator('#thread .workCard').getByText('查看前一步', { exact: true }).first();
    await Promise.race([
      table.waitFor({ timeout: 220000 }),
      blocker.waitFor({ timeout: 220000 }).then(() => {
        throw new Error('A prerequisite failed review');
      }),
    ]);
    await frame
      .locator('#thread .msg.assistant')
      .filter({ has: frame.locator('table') })
      .getByText('已完成', { exact: true })
      .last()
      .waitFor({ timeout: 6000 });
    const rows = await table
      .locator('tr')
      .evaluateAll(lines => lines.map(line => Array.from(line.cells, el => el.textContent)));
    assert.equal(rows.length, 3);
    assert.deepEqual(
      rows.slice(1).sort(),
      [
        ['红杉组件', 'Go', '325'],
        ['石竹组件', 'Python', '817'],
      ].sort(),
    );
    await frame.locator('#thread .msg.assistant').last().hover();
    await frame.locator('#thread .msg.assistant').last().getByRole('button', { name: '用表情回应' }).click();
    await frame.locator('.reactionPicker:visible').getByText('👍', { exact: true }).click();
    await frame.locator('.meta .reaction').waitFor();
    for (const [name, language, version] of rows.slice(1)) {
      const activity = await rail.innerText();
      assert.ok(
        activity.includes(name) && activity.includes(language) && activity.includes(version),
        'Full extracted fields must also appear in activity',
      );
    }
    await shoot('line-delivered');
    await tab('文件');
    await rail.locator('.fileLine').first().waitFor();
    await tab('活动');
    console.log('PASS UI approved reads and verified real Excel output, local reaction and workline files');
  }
  await frame.locator('#context').getByText('双端交付核对', { exact: true }).click();
  await sheet.getByText('关联项目', { exact: true }).waitFor();
  assert.match(await sheet.innerText(), /atlas、pole/);
  if (live) {
    await sheet.getByText('最新进展', { exact: true }).waitFor();
    assert.ok((await sheet.locator('.fileCard').count()) >= 1);
  }
  await shoot('line-detail');
  await dismiss();
  await button(frame, '取消固定事项').click();
  await rail.getByText('我的事项', { exact: true }).waitFor();
  assert.equal(await frame.locator('#thread .workCard').count(), 0);
  console.log('PASS workline detail, progress, project restrictions and unpinning');
}
async function quick() {
  await send('你好，请记住我的称呼是星河。');
  console.log('Live hello', await settled());
  await send('请把读书计划整理成 Excel 表格。两列为书名和进度。小王子已读，海底两万里在读，山海经待读。');
  console.log('Live Excel', await settled(frame));
  await frame.locator('.fileCard table').waitFor();
  assert.match(await frame.locator('.fileCard table').innerText(), /山海经/);
  assert.doesNotMatch(await frame.locator('.fileCard .label').innerText(), /\.xlsx\.xlsx/);
  await shoot('sheet-main');
  await frame.locator('.fileCard .row').last().click();
  await frame.locator('#sheet .tableWrap').waitFor();
  await shoot('preview');
  await frame.locator('#sheet').getByRole('button', { name: '关闭', exact: true }).click();
  await send('每天早上九点提醒我读书二十分钟。');
  await settled();
  await frame.locator('#thread').getByText('暂停', { exact: true }).last().waitFor();
  await frame.locator('#rail .jobLine').first().waitFor();
  await shoot('schedule');
  await frame.locator('#tab-files').click();
  await frame.locator('#railBody .fileLine').first().waitFor();
  await shoot('files');
  await frame.locator('#tab-activity').click();
  await page.getByTestId('plugin-store-sidebar-open').click();
  await nav.click();
  await frame.locator('#send svg').waitFor();
  await send('我叫什么名字？哪些书还没读完？简短回答。');
  const answer = await settled();
  assert.match(answer, /星河/);
  assert.match(answer, /海底两万里|山海经/);
  await shoot('memory');
  console.log('PASS main chat, verified sheet, scheduled reminder, persisted recall');
}
async function revision() {
  const mini = page.frameLocator('[data-galama-mini]');
  await button(frame, '菜单').click();
  await frame.locator('#sheet').getByText('显示迷你界面', { exact: true }).click();
  await frame.locator('#toast').getByText('切到其他 ZCode 页面时会显示小狐娘。', { exact: true }).waitFor();
  await send(
    '请交给 ZCode 新建一份 读书计划.md，标题为“春季读书计划”，正文包含“周一读《小王子》”和“周五复盘”。只创建这一份文件。',
  );
  await frame.locator('.workCard').waitFor({ timeout: 60000 });
  await frame.locator('#rail .jobLine').first().waitFor();
  await shoot('working');
  await page.getByText('自动化', { exact: true }).first().click();
  await mini.locator('#avatar').evaluate(el => el.decode());
  const b = await mini.locator('#avatar').boundingBox();
  await page.mouse.move(b.x + b.width / 2, b.y + b.height / 2);
  await page.mouse.down();
  await page.mouse.move(b.x + b.width / 2 + 90, b.y + b.height / 2 + 68, { steps: 6 });
  await page.mouse.up();
  await mini.locator('#miniTools button').last().click();
  await mini.locator('.miniItem').first().waitFor();
  await page.mouse.move(750, 530);
  await mini.locator('#avatar').evaluate(el => el.decode());
  await sleep(500);
  await shoot('mini-job');
  await shoot('pet-job', page.locator('[data-galama-mini]'));
  await mini.locator('.miniItem').first().click();
  await frame.locator('#railBody[data-page=detail]').waitFor();
  await frame.locator('#railHeading button').click();
  console.log('PASS live ZCode progress and activity deep link from PET');
  console.log('First delivery', await settled());
  await frame.locator('.fileCard').last().waitFor();
  const firstFile = await frame.locator('.fileCard').first().getAttribute('data-file');
  assert.ok(firstFile);
  await frame.locator('.fileCard .row').last().click();
  await frame.locator('#sheet[open][data-file="' + firstFile + '"]').waitFor();
  const source = await frame.locator('#sheet .readout').last().innerText();
  assert.match(source, /周五复盘/);
  await frame.locator('#sheet').getByRole('button', { name: '关闭', exact: true }).click();
  await frame.locator('#rail .jobLine').first().click();
  await frame.getByText('引用这项工作', { exact: true }).click();
  await frame.locator('#replying .reference').waitFor();
  await shoot('reference');
  await frame.locator('#railHeading button').click();
  await send(
    '让 ZCode 接着修改上一版的 读书计划.md，保留原有安排，增加“周三阅读《海底两万里》”，只改这个文件。',
  );
  await frame.locator('.workCard').waitFor({ timeout: 60000 });
  console.log('Revision', await settled());
  assert.equal(await frame.locator('.fileCard').count(), 2);
  await shoot('revision');
  const secondFile = await frame.locator('.fileCard').last().getAttribute('data-file');
  assert.ok(secondFile && firstFile !== secondFile);
  await frame.locator('.fileCard .row').last().click();
  await frame.locator('#sheet[open][data-file="' + secondFile + '"]').waitFor();
  const result = await frame.locator('#sheet .readout').last().innerText();
  assert.match(result, /周三阅读《海底两万里》/);
  assert.match(result, /周五复盘/);
  await shoot('version');
  await frame.locator('#sheet').getByRole('button', { name: '关闭', exact: true }).click();
  await frame.locator('.fileCard .row').first().click();
  await frame.locator('#sheet[open][data-file="' + firstFile + '"]').waitFor();
  assert.equal(await frame.locator('#sheet .readout').last().innerText(), source);
  await frame.locator('#sheet').getByRole('button', { name: '关闭', exact: true }).click();
  assert.equal(await frame.locator('#thread').getByText('已完成', { exact: true }).count(), 2);
  await frame.locator('.msg.assistant').last().getByText('已完成', { exact: true }).click();
  await frame.locator('#railBody').getByText('复核通过', { exact: true }).waitFor();
  await shoot('review');
  assert.ok(await frame.locator('.msg.user .reference').count());
  await frame.locator('#railHeading button').click();
  console.log('PASS new file, revision, original retained and both independent reviews passed');
  await frame.locator('.fileCard .row').first().click();
  await frame.locator('#sheet[open][data-file="' + firstFile + '"]').waitFor();
  await frame.locator('#sheet').getByText('引用这份文件', { exact: true }).click();
  await frame.locator('#replying .reference').waitFor();
  await send('只看我引用的这份文件，按原文告诉我提到了哪几本书，仅列书名。');
  const answer = await settled();
  assert.match(answer, /小王子/);
  assert.doesNotMatch(answer, /海底两万里/);
  await shoot('old-version');
  console.log('PASS cited an earlier same-name Markdown delivery after editing it');
}

async function layout() {
  const check = async where => {
    const overflow = await where
      .locator('body')
      .evaluate(n =>
        [
          ...n.querySelectorAll(
            '#chat,#shell,#bottom,#compose,#history,#thread,#sheet,#panelBody,#rail,#railBody,#sections',
          ),
        ]
          .filter(el => el.clientWidth && el.scrollWidth > el.clientWidth + 2)
          .map(el => el.id),
      );
    assert.deepEqual(overflow, []);
  };
  const resize = (width, height) =>
    app.evaluate(
      ({ BrowserWindow }, [w, h]) => {
        const win = BrowserWindow.getAllWindows().find(win =>
          win.webContents.getURL().includes('/renderer/index.html'),
        );
        win.setContentSize(w, h);
      },
      [width, height],
    );
  await check(frame);
  await resize(1000, 690);
  await sleep(350);
  await frame.locator('#profile').waitFor();
  await frame.locator('#profile').click();
  await frame.locator('#rail').waitFor();
  await check(frame);
  await shoot('narrow');
  await frame.locator('#railDismiss').click();
  await resize(flag('wide') ? 1600 : 1260, flag('wide') ? 945 : 816);
  await sleep(400);
  await frame.locator('#rail').waitFor();
  await check(frame);
}
async function vision() {
  const b64 = (await readFile('desktop/art/study.png')).toString('base64');
  await frame.locator('body').evaluate((el, input) => {
    const raw = Uint8Array.from(atob(input), c => c.charCodeAt(0));
    const dt = new DataTransfer();
    dt.items.add(new File([raw], 'study.png', { type: 'image/png' }));
    el.ownerDocument.dispatchEvent(
      new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer: dt }),
    );
  }, b64);
  await frame.locator('.thumbnail').waitFor();
  await shoot('attachment');
  await page.getByTestId('plugin-store-sidebar-open').click();
  await nav.click();
  await frame.locator('.thumbnail').waitFor();
  if (live) {
    await send('看看这张图。角色手里拿的是什么东西？请用一句话回答。');
    const response = await settled(frame);
    console.log('Image read', response);
    assert.match(response, /书|册|本/);
    await frame.locator('.sentPhoto').waitFor();
    await frame.locator('#tab-files').click();
    await frame.locator('#railBody .fileLine').waitFor();
    await shoot('vision');
    await frame.locator('#railBody .fileLine').click();
    await frame.locator('#sheet .photoFull').waitFor();
    await frame.locator('#sheet').getByText('再次添加到消息').click();
    await frame.locator('.thumbnail').waitFor();
  }
  await frame.locator('#selected button').click();
  await frame.locator('.thumbnail').waitFor({ state: 'hidden' });
  const db = new DatabaseSync(join(profile, 'Galama/data/galama.db'), { readOnly: true });
  for (const [table, col] of [
    ['messages', 'extra'],
    ['jobs', 'payload'],
  ])
    assert.equal(
      db.prepare('SELECT COUNT(*) n FROM ' + table + ' WHERE ' + col + " LIKE '%;base64,%'").get().n,
      0,
    );
  db.close();
  console.log('PASS image drag, restored thumbnail after navigation, removal, no image bytes retained in DB');
}
async function appearance() {
  const theme = frame.locator('#rail select').first();
  await theme.selectOption('light');
  await frame.locator('html[data-theme=light]').waitFor();
  const old = frame.locator('#portrait');
  const buttons = frame.locator('#rail .poses button');
  assert.equal(await buttons.count(), 7);
  const poseImages = new Set();
  for (const id of ['托腮', '招手', '日常', '阅读', '专注', '开心']) {
    await button(frame, id).click();
    await frame.locator('#rail .poses .on').getByText(id, { exact: true }).waitFor();
    await old.evaluate(el => el.decode());
    poseImages.add(await old.evaluate(el => el.currentSrc.slice(-84)));
  }
  assert.equal(poseImages.size, 6);
  await button(frame, '轮换').click();
  await frame.locator('#rail .poses .on').getByText('轮换', { exact: true }).waitFor();
  await theme.selectOption('dark');
  await frame.locator('html[data-theme=dark]').waitFor();
  await theme.selectOption('system');
  await frame
    .locator('#rail select')
    .first()
    .evaluate(el => el.blur());
  console.log('PASS six distinct portraits, rotation and both themes');
}
async function pet() {
  const workIds = () => {
    const db = new DatabaseSync(join(profile, 'Galama', 'data', 'galama.db'), { readOnly: true });
    try {
      return db
        .prepare("SELECT id FROM jobs WHERE kind!='turn' ORDER BY rowid")
        .all()
        .map(j => j.id);
    } finally {
      db.close();
    }
  };
  const existing = workIds();
  const mini = page.frameLocator('[data-galama-mini]');
  const active = page.getByTestId('galama-desktop-main');
  const elsewhere = page.getByText('自动化', { exact: true }).first();
  assert.equal(await page.locator('[data-galama-mini]').count(), 0);
  await frame.locator('#text').fill('这是一条来自主页面的草稿');
  await button(frame, '菜单').click();
  await frame.locator('#sheet').getByText('显示迷你界面', { exact: true }).click();
  await frame.locator('#toast').getByText('切到其他 ZCode 页面时会显示小狐娘。', { exact: true }).waitFor();
  await elsewhere.click();
  await active.waitFor({ state: 'hidden' });
  await mini.locator('#miniTools button').first().waitFor();
  await mini.locator('#avatar').evaluate(el => el.decode());
  await sleep(500);
  assert.equal(await mini.locator('#miniTools button').count(), 2);
  assert.equal(await mini.getByText(/麦克风|语音/).count(), 0);
  const avatar = mini.locator('#avatar');
  const box = await avatar.boundingBox();
  const before = await page.locator('[data-galama-mini]').boundingBox();
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.down();
  await page.mouse.move(box.x + box.width / 2 + 92, box.y + box.height / 2 - 38, { steps: 8 });
  await page.mouse.up();
  await page.mouse.move(700, 420);
  await sleep(340);
  const after = await page.locator('[data-galama-mini]').boundingBox();
  assert.ok(
    after.x > before.x + 35 && after.y < before.y - 18,
    'Dragging the pet should move it inside the window',
  );
  assert.equal(await mini.locator('html').evaluate(el => getComputedStyle(el).colorScheme), 'normal');
  const capture = name => shoot(name, page.locator('[data-galama-mini]'));
  await shoot('mini');
  await capture('pet-rest');
  await button(mini, '写消息').click();
  assert.equal(await mini.locator('#text').inputValue(), '这是一条来自主页面的草稿');
  await mini.locator('#text').fill('请帮我整理一下读书计划');
  await sleep(220);
  await shoot('mini-write');
  await capture('pet-input');
  if (live) {
    const greet = flag('portrait');
    const badge = mini.locator('.miniBadge');
    const before = Number((await badge.allTextContents())[0] || 0);
    await mini
      .locator('#text')
      .fill(
        greet
          ? '我终于忙完了。小狐娘，说句俏皮的晚安吧，15 个字以内。不要安排任何任务。'
          : '请用简短的中文告诉我，10 加 31 是多少？',
      );
    await mini.locator('#text').press('Enter');
    // The previous delivery can still be legitimately unread. Wait for
    // this turn, not the notification left behind by a different job.
    const count = before < 99 ? String(before + 1) : '99+';
    await mini.getByText(count, { exact: true }).and(badge).waitFor({ timeout: 55000 });
    await page.mouse.move(520, 430);
    await mini.locator('#avatar').evaluate(el => el.decode());
    await sleep(360);
    await shoot('mini-unread');
    await capture('pet-wave');
    await mini.locator('#miniTools button').last().click();
    await mini.locator('.miniItem').first().waitFor();
    await sleep(240);
    await shoot('mini-progress');
    await capture('pet-updates');
    const expected = greet ? /晚安|睡|梦|安啦|好眠|好觉|安安|歇|被窝/ : /41/;
    const latest = mini.locator('.miniItem').first().locator('small');
    await latest.filter({ hasText: expected }).waitFor();
    const reply = await latest.textContent();
    assert.match(reply, expected);
    await mini.locator('.miniItem').first().click();
    await frame.locator('.msg.assistant .bubble').last().waitFor();
    assert.equal(await frame.locator('.msg.assistant .bubble').last().textContent(), reply);
    assert.deepEqual(workIds(), existing);
    console.log('Verified mini reply:', reply);
  } else {
    await button(mini, '收起输入栏').click();
    await mini.locator('#profile').click();
    await frame.locator('#send svg').waitFor();
    assert.equal(await frame.locator('#text').inputValue(), '请帮我整理一下读书计划');
  }
  await active.waitFor();
  await page.locator('[data-galama-mini]').waitFor({ state: 'detached' });
  // A receipt is emitted only for an actually visible reply after a short dwell.
  await sleep(850);
  await elsewhere.click();
  await mini.locator('#miniTools button').first().waitFor();
  if (flag('history')) {
    assert.equal(await mini.locator('.miniBadge').innerText(), '99+');
    console.log('PASS PET retains the unread count outside the viewport');
  } else assert.equal(await mini.locator('.miniBadge').count(), 0);
  await mini.locator('#avatar').hover();
  await button(mini, '隐藏迷你界面').click();
  await page.locator('[data-galama-mini]').waitFor({ state: 'detached' });
  await nav.click();
  await frame.locator('#send svg').waitFor();
  await elsewhere.click();
  await sleep(360);
  assert.equal(await page.locator('[data-galama-mini]').count(), 0);
  await nav.click();
  await frame.locator('#send svg').waitFor();
  console.log('PASS optional PET, same composer, return to main view and hide');
}
async function interactWeb() {
  await send(
    '@browser-use 请在 https://docs.python.org/3.13/library/ 上实际依次执行两个点击。先点击 math — Mathematical functions 链接，再点击该页的 floor(x) 页内链接定位到该函数，然后说明用途并引用一句原文。',
  );
  const card = frame.locator('.workCard');
  await card.waitFor({ timeout: 60000 });
  assert.match(await card.innerText(), /隔离浏览器/);
  await card.getByText('确认执行', { exact: true }).click();
  await sleep(700);
  const result = await settled();
  await shoot('interact');
  assert.match(result, /已定位并回读「floor\(x\)」/i);
  assert.match(await frame.locator('.quotation').last().innerText(), /floor of x|largest integer/i);
  console.log('PASS @browser-use in packaged app with two navigations and a verified quote');
}
async function readWeb() {
  await send(
    '用浏览器从 https://docs.python.org/3.11/library/filesys.html 进入 pathlib 模块文档，查一下它主要用来做什么。请用一句中文回答并附一小段原文。',
  );
  await frame.locator('.workCard').waitFor({ timeout: 60000 });
  await shoot('confirm');
  assert.match(await frame.locator('.workCard').innerText(), /同站公开网页/);
  await frame.locator('.workCard').getByText('确认执行', { exact: true }).click();
  await frame.locator('.workCard').getByText('确认执行', { exact: true }).waitFor({ state: 'hidden' });
  await sleep(1200);
  await shoot('browsing');
  console.log('Read page', await settled());
  await shoot('result');
  assert.ok(await frame.locator('.quotation').count());
  assert.ok((await frame.locator('.sources button').count()) >= 2);
  assert.match(await frame.locator('.sources button').last().getAttribute('title'), /pathlib\.html/);
  console.log('PASS real public page reading, verified quote and multiple pages');
}

async function seedHistory() {
  const { Store } = await import('../desktop/host/store.mjs');
  const db = new Store(join(profile, 'Galama', 'data'));
  try {
    const space = db.pref('current');
    db.tx(() => {
      for (let n = 1; n <= 620; n++)
        db.say(
          space,
          n % 2 ? 'user' : 'assistant',
          n === 163 ? '冬青签收单的编号是 7128' : n === 244 ? '覆核过的交付凭证' : '项目进度消息 ' + n,
          null,
          { folded: n === 244 },
        );
      db.say(space, 'user', '可以继续看上次的票据吗？', null, {
        reference: { message: 163, title: '查阅签收单' },
      });
    });
    if (flag('materials')) {
      const { materialize } = await import('../desktop/host/actions.mjs');
      for (const text of ['白松回执 719', '苦橙回执 532']) {
        const file = await materialize(db.dir, { format: 'note', title: '收据', content: text });
        const job = db.create(space, 'document', '本机存档', 'done', { format: 'note' });
        db.file(job, file.title, file.path, file.size, file.digest, file.meta);
        db.say(space, 'assistant', '已交付', job.id);
      }
    }
  } finally {
    db.close();
  }
}
async function checkHistory() {
  const thread = frame.locator('#thread');
  const locate = n => thread.locator('[data-n="' + n + '"]');
  const latest = locate(621);
  await latest.waitFor();
  assert.equal(await locate(163).count(), 0);
  const unread = frame.locator('#unread');
  await unread.waitFor();
  assert.ok(parseInt(await unread.innerText(), 10) > 200);
  await unread.click();
  await locate(2).waitFor();
  await frame.locator('#jump').click();
  await latest.waitFor();
  console.log('PASS background replies beyond the viewport remain unread and first unread is reachable');
  await latest.getByText('查阅签收单').click();
  await locate(163).waitFor();
  assert.match(await locate(163).innerText(), /7128/);
  await button(thread, '查看更早的消息').click();
  await locate(36).waitFor();
  await button(thread, '查看后续消息').click();
  await locate(163).waitFor();
  await frame.locator('#jump').click();
  await latest.waitFor();
  await button(frame, '菜单').click();
  const sheet = frame.locator('#sheet');
  await sheet.getByRole('searchbox').fill('交付凭证');
  await sheet.getByText('覆核过的交付凭证', { exact: true }).click();
  await locate(244).waitFor();
  await shoot('history-match');
  await frame.locator('#jump').click();
  await latest.waitFor();
  assert.equal(await locate(244).count(), 0);
  console.log(
    'PASS old quote, back/forward, exact folded search result and return to latest in 621 messages',
  );
  if (flag('materials')) {
    await frame.locator('#text').fill('查看之前交付的收据.txt，告诉我上面的回执编号。');
    await frame.locator('#text').press('Enter');
    const choices = thread
      .locator('.msg.assistant')
      .filter({ hasText: '我找到了几份' })
      .locator('button.reference');
    await choices.nth(1).waitFor();
    assert.equal(await choices.count(), 2);
    await choices.nth(1).click();
    await sheet.getByText('白松回执 719', { exact: true }).waitFor();
    await button(sheet, '引用这份文件').click();
    await frame.locator('#replying').getByText('收据.txt', { exact: true }).waitFor();
    await button(frame, '取消引用').click();
    console.log('PASS same-name local result pick, verified preview, quote and deselect');
  }
}
try {
  if (flag('history')) await seedHistory();
  await boot();
  if (!baseline) {
    const originalPid = await runtimePid();
    await frame.locator('#text').fill('主页面还没有发送的文字');
    await button(frame, '菜单').click();
    assert.equal(
      await frame
        .locator('#sheet')
        .getByText(/小窗|置顶/)
        .count(),
      0,
    );
    await frame.locator('#sheet').getByRole('button', { name: '关闭', exact: true }).click();
    await frame.locator('#text').fill('继续编辑');
    await sleep(100);
    await page.getByTestId('plugin-store-sidebar-open').click();
    await page.getByTestId('galama-desktop-main').waitFor({ state: 'hidden' });
    await nav.click();
    await frame.locator('#send svg').waitFor();
    assert.equal(await frame.locator('#text').inputValue(), '继续编辑');
    await frame.locator('#text').fill('');
    await frame.locator('#rail').waitFor();
    await frame.getByRole('tab', { name: '自定义' }).click();
    await frame.locator('#rail .poses').waitFor();
    await shoot('customize');
    if (flag('portrait')) await appearance();
    await frame.getByRole('tab', { name: '文件' }).click();
    await frame.locator('#railBody[data-page=files]').waitFor();
    await frame.getByRole('tab', { name: '活动' }).click();
    await frame.locator('#railBody[data-page=activity]').waitFor();
    await shoot('activity');
    await frame.locator('#railDismiss').click();
    await frame.locator('#profile').waitFor();
    await shoot('collapsed');
    await frame.locator('#profile').click();
    await frame.locator('#rail').waitFor();
    await frame.locator('#text').focus();
    await frame.locator('#text').fill('');
    await layout();
    console.log('PASS docked activity, files, customize, collapse, wide and narrow layout');
    console.log('PASS single embedded view + retained draft after navigating away and back');
    const windows = () =>
      app.evaluate(({ BrowserWindow }) =>
        BrowserWindow.getAllWindows()
          .filter(w => w.isVisible())
          .map(w => w.id)
          .sort(),
      );
    const original = await windows();
    if (flag('policy')) {
      const sheet = frame.locator('#sheet');
      for (const label of ['主动询问', '智能授权', '始终授权常规操作', '跟随全局']) {
        await button(frame, '授权模式').click();
        await sheet.getByText(label, { exact: true }).click();
        await frame.locator('#permission[title$="' + label + '"]').waitFor();
      }
      console.log('PASS four modes with persistent selection');
    }
    if (flag('pairing')) {
      const sheet = frame.locator('#sheet');
      await frame.getByRole('tab', { name: '自定义' }).click();
      await frame.locator('#railBody').getByText('远程协作', { exact: true }).click();
      await button(sheet, '允许一次配对').click();
      await sheet.getByText(/小狐娘 配对/).waitFor();
      await button(sheet, '取消配对').click();
      await frame.locator('#railBody').getByText('未启用', { exact: true }).waitFor();
      await frame.getByRole('tab', { name: '活动' }).click();
      console.log('PASS opt-in and cancel before any external connection');
    }
    if (flag('history')) await checkHistory();
    if (flag('native')) {
      const sheet = frame.locator('#sheet');
      await frame.locator('#plus').click();
      await sheet.getByText('操作电脑', { exact: true }).click();
      await button(sheet, '开始选取').click();
      await sheet
        .locator('#pickHint')
        .filter({ hasText: /还剩 [45] 秒/ })
        .waitFor();
      // Confirm the bundled helper starts; cancel before it samples any target.
      await button(sheet, '关闭').click();
      await sheet.waitFor({ state: 'hidden' });
      console.log('PASS packaged UIA compiler and countdown, cancelled before reading a target');
    }
    if (flag('catalog')) await createProject();
    const before = stats();
    if (flag('reopen') && !(live && flag('chief'))) await reopenShortcut();
    if (flag('catalog') && !flag('chief')) await linkProject();
    if (flag('chief')) await coordination();
    if (flag('skills')) {
      await frame.locator('#text').fill('@');
      const choice = frame.locator('#sheet').getByText('@field-check', { exact: true });
      await choice.waitFor();
      await shoot('skills');
      await choice.click();
      assert.equal(await frame.locator('#text').inputValue(), '@field-check ');
      if (live) {
        await send('@field-check 按这个技能报到，只回复对应的名称和号码，不安排工作。');
        assert.match(await settled(), /紫荆\s*731/);
        console.log('PASS real ZCode SKILL.md used by the assistant');
      }
      await frame.locator('#text').fill('/new-bunny');
      await frame.locator('#text').press('Enter');
      await frame.getByText(/新一段对话已开始/).waitFor();
      await frame.locator('#context').getByText('atlas', { exact: true }).waitFor();
      console.log('PASS @ picker, reset keeps project bindings');
    }
    if (flag('pet')) await pet();
    if (flag('image')) await vision();
    if (live && !flag('skills') && !flag('image') && !flag('pet') && !flag('chief')) {
      if (flag('work')) await revision();
      else if (flag('browse')) await readWeb();
      else if (flag('interact')) await interactWeb();
      else if (flag('open-browser')) {
        await send('帮我打开浏览器');
        const result = await settled();
        console.log('Browser action', result.slice(0, 120));
        await shoot('browser');
        assert.match(result, /新窗口|已在前台/);
      } else await quick();
    }
    assert.equal(await runtimePid(), originalPid);
    if (flag('recovery')) await recovery();
    if (flag('policy') && live) {
      await frame.getByRole('tab', { name: '自定义' }).click();
      await frame.locator('#railBody').getByText('模型用量', { exact: true }).click();
      const sheet = frame.locator('#sheet');
      await sheet.getByText(/管家与复核 · gpt-6-luna/).waitFor();
      if (flag('chief')) await sheet.getByText(/后台 ZCode · gpt-6-luna/).waitFor();
      console.log('Metered', await sheet.locator('.row').allInnerTexts());
      await button(sheet, '关闭').click();
    }
    const after = stats();
    console.log('ZCode Desktop tables', before, after);
    assert.deepEqual(after, before);
    assert.deepEqual(await windows(), original);
    if (errors.length) console.log('Renderer diagnostics', errors.slice(0, 4));
    assert.equal(await page.locator('[data-side-pane-tab-id^="extension-view:galama"]').count(), 0);
  }
} catch (e) {
  console.log('FAIL', e.message.slice(0, 1300), errors.slice(0, 7));
  if (page) await shoot('exception').catch(() => {});
  process.exitCode = 1;
} finally {
  await close();
}
