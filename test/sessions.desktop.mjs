// Isolated real ZCode task. Never opt the user's existing profile in to a test.
import assert from 'node:assert/strict';
import { DatabaseSync } from 'node:sqlite';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

export async function sessions({
  page,
  frame,
  button,
  shoot,
  stats,
  nav,
  live,
  home,
  send,
  extended,
  connectModel,
}) {
  const native = () => {
    const db = new DatabaseSync(join(home, '.zcode', 'v2', 'tasks-index.sqlite'), { readOnly: true });
    try {
      return db
        .prepare(
          'SELECT task_id,task_status,title,pinned,archived,forked_from_task_id FROM tasks WHERE updated_at>0 OR forked_from_task_id IS NOT NULL',
        )
        .all();
    } finally {
      db.close();
    }
  };
  const sheet = frame.locator('#sheet'),
    rail = frame.locator('#rail');
  const catalog = async () => {
    await rail.getByText('ZCode 任务', { exact: true }).click();
    await sheet.getByLabel('选择 ZCode 项目').selectOption({ label: 'ZCode 测试项目' });
  };
  const approve = async () => {
    const check = button(frame, '确认执行').first();
    await check.waitFor();
    await check.click();
    await check.waitFor({ state: 'hidden' });
  };
  const response = async pattern => {
    const last = frame.locator('.msg.assistant').last();
    await last
      .getByText(
        /ZCode 已确认|已完成本轮|无法|没有|失败|等待回答|拒绝|尚未|未返回|未能|还没有|任务.*变化|已失效/,
      )
      .first()
      .waitFor({ timeout: 120000 });
    const body = await last.innerText();
    console.log('Native reply', body.slice(0, 280));
    assert.match(body, pattern);
  };
  const before = stats();
  await catalog();
  await button(sheet, '新建原生任务').click();
  const model = sheet.getByLabel('原生任务模型');
  if (connectModel) {
    assert.ok(live);
    const prompt = sheet.getByLabel('要发给 ZCode 的内容');
    await prompt.fill('保留模型接入前的草稿');
    const configure = sheet.locator('.modelSetup');
    await configure.locator('summary').click();
    await shoot('model-opt-in');
    await button(configure, '确认接入').click();
    await configure.waitFor({ state: 'hidden', timeout: 11000 });
    assert.equal(await model.inputValue(), 'galama-openai/gpt-6-luna');
    assert.equal(await prompt.inputValue(), '保留模型接入前的草稿');
    const settings = await readFile(join(home, '.zcode/v2/provider_config.json'), 'utf8');
    assert.ok(settings.includes('env:OPENAI_API_KEY'));
    assert.ok(!settings.includes(process.env.OPENAI_API_KEY));
    assert.deepEqual(stats(), before);
    console.log('PASS opted in to native model, reference only and no task sent');
  }
  const options = await model.locator('option').allTextContents();
  console.log(
    'ZCode test model present',
    options.some(t => t.includes('gpt-6-luna')),
  );
  if (!live) {
    await button(sheet, '关闭').click();
    return;
  }
  if (process.argv.includes('--native-question')) {
    await model.selectOption({ value: 'galama-openai/gpt-6-luna' });
    await sheet
      .getByLabel('要发给 ZCode 的内容')
      .fill(
        '这是选择题流程测试。必须先调用一次 AskUserQuestion 工具，问题是「清点用哪种颜色？」给两个单选选项「蓝灰」和「深绿」。必须等待用户选择后，最后仅回复所选颜色和数字 714。不要猜答案，不调其他工具，不读写任何文件。',
      );
    await button(sheet, '核对派单').click();
    await approve();
    const follow = process.argv.includes('--question-follow');
    const thread = frame.locator('#thread');
    const answer = button(thread, '回答原任务');
    const enter = async () => {
      await catalog();
      await sheet.locator('.sessionResults button.row').filter({ hasNotText: '未命名任务' }).first().click();
    };
    const take = async () => {
      await enter();
      const request = button(sheet, '跟进并处理');
      for (let i = 0; i < 30 && !(await request.isVisible()); i++) {
        await sleep(500);
        await button(sheet, '刷新状态').click();
      }
      await shoot('task-needs-answer');
      await request.click({ timeout: 2000 });
      await sheet.waitFor({ state: 'hidden', timeout: 12000 });
      const side = frame.locator('#railBody[data-page=detail]');
      await button(side, '回答原任务').waitFor({ timeout: 9000 });
      assert.equal(await answer.count(), 1);
      await shoot('task-in-chat');
      if (process.argv.includes('--reconnect')) {
        const sent = stats().session_input;
        await button(side, '结束跟进').click();
        const again = button(thread, '重新跟进');
        await again.waitFor({ timeout: 5000 });
        assert.equal(await answer.count(), 0);
        assert.equal(await button(thread, '已结束跟进').count(), 1);
        await side.getByText('已结束跟进', { exact: true }).waitFor({ timeout: 5000 });
        assert.equal(stats().session_input, sent);
        await shoot('task-detached');
        await again.click();
        await answer.waitFor({ timeout: 12000 });
        assert.equal(await answer.count(), 1);
        assert.equal(await again.count(), 0);
        assert.equal(stats().session_input, sent);
        console.log('PASS detached and reconnected to the original pending question with no duplicate input');
      }
      await button(frame, '返回活动').click();
    };
    const pick = async (value, expected) => {
      await answer.click({ timeout: 8000 });
      const submit = button(sheet, '把回答发给原任务');
      await submit.waitFor();
      assert.ok(await submit.isDisabled());
      await sheet.locator('.nativeChoices button').filter({ hasText: value }).last().click();
      assert.ok(await submit.isEnabled());
      await shoot('native-answer');
      await submit.click();
      await sheet.waitFor({ state: 'hidden', timeout: 10000 });
      await response(expected);
      assert.equal(stats().session, before.session + 1);
    };
    await answer.waitFor({ timeout: 65000 });
    await shoot('native-question');
    if (follow) await take();
    await pick('深绿', /深绿\s*714/);
    console.log('PASS explicit AskUserQuestion selection delivered to the same native turn');
    if (follow) {
      await enter();
      await button(sheet, '打开原任务').click();
      await page.getByTestId('galama-desktop-main').waitFor({ state: 'hidden' });
      const editor = page.locator('[contenteditable=true]:visible').last();
      await editor.waitFor();
      await sleep(1250);
      await editor.click();
      const n = stats().session_input;
      await page.keyboard.insertText(
        '第二次独立选择题。必须使用一次 AskUserQuestion 工具询问「把样本分到哪一组？」只给「石英」「云母」两个单选项。等待人选择后，只返回所选组名和 932。不猜答案，不访问文件，不调其他工具。',
      );
      await editor.press('Enter');
      for (let i = 0; i < 40 && stats().session_input === n; i++) await sleep(200);
      assert.equal(stats().session_input, n + 1);
      await nav.click();
      await page.getByTestId('galama-desktop-main').waitFor();
      await frame.locator('#send svg').waitFor();
      await sleep(600);
      await frame.locator('#text').fill('保留第二轮草稿');
      await take();
      await pick('石英', /石英\s*932/);
      assert.equal(await frame.locator('#text').inputValue(), '保留第二轮草稿');
      assert.equal(stats().session_input, n + 1);
      console.log(
        'PASS one existing card reused, then a second task started in the original ZCode tab was answered and followed in chat',
      );
    }
    return;
  }
  const goal = '这是隔离测试，不需要访问文件或运行工具。记住本任务代号为「松塔」，请只回答“松塔 728”。';
  await model.selectOption({ value: 'galama-openai/gpt-6-luna' });
  await sheet.getByLabel('要发给 ZCode 的内容').fill(goal);
  await button(sheet, '核对派单').click();
  await shoot('native-review');
  assert.deepEqual(stats(), before);
  await approve();
  await response(/松塔\s*728/);
  await shoot('native-completed');
  assert.equal(stats().session, before.session + 1);
  await catalog();
  await sheet.locator('.sessionResults button.row').filter({ hasNotText: '未命名任务' }).first().click();
  await button(sheet, '查看原对话').click();
  await sheet.getByText(goal, { exact: true }).waitFor();
  await shoot('native-original');
  await button(sheet, '补充要求').click();
  await sheet
    .getByLabel('要发给 ZCode 的内容')
    .fill('继续刚才的对话，不调用工具。把刚才的代号与 19 加 28 的和用空格拼起来，只回答这两项。');
  await button(sheet, '核对派单').click();
  await approve();
  await response(/松塔\s*47/);
  assert.equal(stats().session, before.session + 1);
  await catalog();
  await sheet.locator('.sessionResults button.row').filter({ hasNotText: '未命名任务' }).first().click();
  await button(sheet, '打开原任务').click();
  await page.getByTestId('galama-desktop-main').waitFor({ state: 'hidden' });
  await page
    .getByText(/松塔\s*47/)
    .first()
    .waitFor();
  await shoot('native-open');
  await nav.click();
  await frame.locator('#send svg').waitFor();
  console.log('PASS native create, first round, same-session continuation and open');
  const original = native()[0];
  const current = () => native().find(t => t.task_id === original.task_id);
  const select = async (archived = false) => {
    await catalog();
    if (archived) await button(sheet, '已归档').click();
    await sheet
      .locator('.sessionResults button.row')
      .filter({ hasText: original.task_id.slice(-6) })
      .click({ timeout: 8000 });
  };
  const apply = async title => {
    await button(sheet, title).first().click();
    await approve();
    await response(/ZCode 已确认/);
  };
  await select();
  await button(sheet, '重命名').click();
  await sheet.getByLabel('新任务名').fill('松塔 验收项目');
  await apply('核对名称');
  assert.equal(current().title, '松塔 验收项目');
  await select();
  await apply('置顶');
  assert.equal(current().pinned, 1);
  await select();
  await apply('取消置顶');
  assert.equal(current().pinned, 0);
  await select();
  await apply('归档');
  assert.equal(current().archived, 1);
  await select(true);
  await apply('恢复任务');
  assert.equal(current().archived, 0);
  console.log('PASS rename, pin/unpin, archive/restore reflected in the actual ZCode index');
  await select();
  await button(sheet, '查看原对话').click();
  await sheet.getByText(goal, { exact: true }).waitFor();
  await apply('从此处分支');
  const branch = native().find(t => t.forked_from_task_id === original.task_id);
  assert.ok(branch);
  assert.equal(stats().session, before.session + 2);
  const cli = new DatabaseSync(join(home, '.zcode', 'cli', 'db', 'db.sqlite'), { readOnly: true });
  try {
    const replies = cli
      .prepare(
        "SELECT json_extract(p.data,'$.text') AS body FROM part p JOIN message m ON m.id=p.message_id WHERE p.session_id=? AND json_extract(p.data,'$.type')='text' AND json_extract(m.data,'$.role')='assistant' ORDER BY m.sequence",
      )
      .all(branch.task_id)
      .map(row => row.body)
      .join('\n');
    assert.match(replies, /松塔\s*728/);
    assert.doesNotMatch(replies, /松塔\s*47/);
  } finally {
    cli.close();
  }
  console.log('PASS new branch from existing assistant message');
  const projectSettings = async (name = 'ZCode 测试项目') => {
    await rail.getByText('ZCode 任务', { exact: true }).click();
    await sheet.getByLabel('选择 ZCode 项目').selectOption({ label: name });
    await button(sheet, '项目设置').click();
  };
  await projectSettings();
  await apply('置顶项目');
  await projectSettings();
  await apply('取消项目置顶');
  await projectSettings();
  await sheet.getByLabel('新项目名').fill('原生改名验收');
  await apply('核对项目名');
  await page.getByText('原生改名验收', { exact: true }).first().waitFor();
  await projectSettings('原生改名验收');
  await sheet.getByLabel('新项目名').fill('ZCode 测试项目');
  await apply('核对项目名');
  console.log('PASS project pin and rename through ZCode service');
  if (!extended) return;
  const openOriginal = async goal => {
    await page.getByText('松塔 验收项目', { exact: true }).filter({ visible: true }).first().click();
    await page.getByTestId('galama-desktop-main').waitFor({ state: 'hidden' });
    const editor = page.locator('[contenteditable=true]:visible').last();
    await editor.waitFor();
    await sleep(1250);
    await editor.click();
    const n = stats().session_input;
    await page.keyboard.insertText(goal);
    await editor.press('Enter');
    for (let i = 0; i < 40 && stats().session_input === n; i++) await sleep(200);
    assert.equal(stats().session_input, n + 1);
    await nav.click();
    await page.getByTestId('galama-desktop-main').waitFor();
    await frame.locator('#send svg').waitFor();
    await sleep(590);
    await select();
    for (let i = 0; i < 8 && !(await button(sheet, '停止本轮').isVisible()); i++) {
      await sleep(260);
      if (await button(sheet, '刷新状态').isVisible()) await button(sheet, '刷新状态').click();
    }
  };
  const request = '这是隔离测试，不访问文件或工具。逐行写出 1 到 150 的数字及对应平方，使用纯数字空格分隔。';
  await openOriginal(request + '最后单独写「核对完毕 861」。');
  await button(sheet, '跟进状态').click();
  await button(frame, '结束跟进').first().waitFor();
  await send('向左侧「松塔 验收项目」任务追加：这是新一轮，不用工具，只回答 帆船 297。');
  await approve();
  await shoot('queued');
  const reply = frame.locator('.msg.assistant').filter({ hasText: '已完成本轮' });
  await reply
    .filter({ hasText: /帆船\s*297/ })
    .last()
    .waitFor({ timeout: 120000 });
  await reply
    .filter({ hasText: /核对完毕\s*861/ })
    .last()
    .waitFor({ timeout: 20000 });
  assert.equal(stats().session, 2);
  console.log('PASS follow an existing desktop-originated task and queue a distinct turn');
  await openOriginal(request.replace('150', '240') + '最后写出总和。');
  await button(sheet, '跟进状态').click();
  await sheet.waitFor({ state: 'hidden' });
  const stop = button(frame.locator('#thread .workCard'), '停止本轮').last();
  await stop.waitFor({ timeout: 15000 });
  await shoot('tracked-turn');
  await stop.click();
  await approve();
  await response(/ZCode 已确认/);
  for (let i = 0; i < 30 && current().task_status !== 'interrupted'; i++) await sleep(200);
  assert.equal(current().task_status, 'interrupted');
  console.log('PASS interrupt specific user-initiated execution');
}
