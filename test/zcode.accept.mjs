// UI tests run the delivered Windows executable with a fresh profile.
// A real model call is possible only when --live is explicitly supplied.
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { mkdtemp, mkdir, readFile } from 'node:fs/promises';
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
      '--disable-extensions',
      '--user-data-dir=' + zprofile,
      '--lang=zh-CN',
      ...(shortcut ? ['--galama'] : []),
      ...(live ? [] : ['--proxy-server=http://127.0.0.1:9']),
    ],
  });
  page = await app.firstWindow({ timeout: 30000 });
  page.setDefaultTimeout(10000);
  enableErrors(page);
  const actual = await app.evaluate(({ app }) => app.getPath('userData'));
  assert.equal(actual, zprofile);
  await page.waitForLoadState('domcontentloaded');
  await app.evaluate(({ BrowserWindow }) => {
    const w = BrowserWindow.getAllWindows().find(w => w.webContents.getURL().includes('/renderer/index.html'));
    if (w) {
      if (w.isMaximized()) w.unmaximize();
      w.setContentSize(1260, 816);
      w.showInactive();
    }
  });
  nav = page.getByTestId(baseline ? 'plugin-store-sidebar-open' : 'galama-sidebar-open');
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
    await mini
      .locator('#text')
      .fill(
        greet
          ? '我终于忙完了。小狐娘，说句俏皮的晚安吧，15 个字以内。不要安排任何任务。'
          : '请用简短的中文告诉我，10 加 31 是多少？',
      );
    await mini.locator('#text').press('Enter');
    await mini.locator('.miniBadge').waitFor({ timeout: 55000 });
    assert.equal(await mini.locator('.miniBadge').innerText(), '1');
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
    const reply = await mini.locator('.miniItem').first().locator('small').textContent();
    assert.match(reply, expected);
    await mini.locator('.miniItem').first().click();
    await frame.locator('.msg.assistant .bubble').waitFor();
    assert.equal(await frame.locator('.msg.assistant .bubble').last().textContent(), reply);
    assert.equal(await frame.locator('#rail .jobLine').count(), 0);
    console.log('Verified mini reply:', reply);
  } else {
    await button(mini, '收起输入栏').click();
    await mini.locator('#profile').click();
    await frame.locator('#send svg').waitFor();
    assert.equal(await frame.locator('#text').inputValue(), '请帮我整理一下读书计划');
  }
  await active.waitFor();
  await page.locator('[data-galama-mini]').waitFor({ state: 'detached' });
  await elsewhere.click();
  await mini.locator('#miniTools button').first().waitFor();
  assert.equal(await mini.locator('.miniBadge').count(), 0);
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
try {
  await boot();
  if (!baseline) {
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
    const before = stats();
    if (flag('pet')) await pet();
    if (flag('image')) await vision();
    if (live && !flag('image') && !flag('pet')) {
      if (flag('work')) await revision();
      else if (flag('browse')) await readWeb();
      else if (flag('open-browser')) {
        await send('帮我打开浏览器');
        const result = await settled();
        console.log('Browser action', result.slice(0, 120));
        await shoot('browser');
        assert.match(result, /新窗口|已在前台/);
      } else await quick();
    }
    const after = stats();
    console.log('ZCode Desktop tables', before, after);
    assert.deepEqual(after, before);
    assert.deepEqual(await windows(), original);
    if (errors.length) console.log('Renderer diagnostics', errors.slice(0, 4));
    assert.equal(await page.locator('[data-side-pane-tab-id^="extension-view:galama"]').count(), 0);
  }
} catch (e) {
  console.log('FAIL', e.message.slice(0, 420), errors.slice(0, 7));
  if (page) await shoot('exception').catch(() => {});
  process.exitCode = 1;
} finally {
  await close();
}
