// Exercise the official ZCode plugin in an empty test profile. The random
// receipt doesn't exist in the prompt, static HTML or served JavaScript.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { randomInt } from 'node:crypto';
import { setTimeout as wait } from 'node:timers/promises';

export async function embedded({ page, frame, button, shoot }) {
  const sheet = frame.locator('#sheet');
  const marker = String(randomInt(100000, 1000000));
  const decline = process.argv.includes('--decline');
  let opened = false,
    clicked = false;
  const server = createServer((req, res) => {
    const out = (type, s) => {
      res.writeHead(200, { 'Content-Type': type + '; charset=utf-8', 'Cache-Control': 'no-store' });
      res.end(s);
    };
    if (req.method === 'GET' && req.url === '/') {
      opened = true;
      return out(
        'text/html',
        '<!doctype html><html lang=zh><meta charset=utf-8><title>书签核验</title><style>body{background:#e1f1fc;color:#174579;font:22px sans-serif;padding:2rem}button{font-size:20px}</style><h1>阅读进度</h1><button>查看页码</button><p>等待查询</p><script>document.querySelector("button").onclick=async e=>{if(!e.isTrusted)return;document.querySelector("p").textContent=await(await fetch("/page")).text()}</script></html>',
      );
    }
    if (
      opened &&
      req.method === 'GET' &&
      req.url === '/page' &&
      req.headers['sec-fetch-site'] === 'same-origin'
    ) {
      clicked = true;
      return out('text/plain', '当前页码 ' + marker);
    }
    res.writeHead(404);
    res.end();
  });
  try {
    await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
    const url = 'http://127.0.0.1:' + server.address().port + '/';
    const task =
      '在新建的内置浏览器标签里打开我的本地测试页 ' +
      url +
      ' ，用真正的浏览器点击「查看页码」，等网页显示数字后回复当前页码。只访问这个地址。不要读取项目文件，不要使用终端或直接请求数据，不要切换到外部浏览器。';
    await frame.locator('#text').fill('请用 ZCode 内置浏览器 ' + task);
    await frame.locator('#text').press('Enter');
    await frame.getByText('选择浏览器任务项目', { exact: true }).click();
    await sheet.getByText('ZCode 测试项目', { exact: true }).click();
    await sheet.getByLabel('原生任务模型').selectOption({ value: 'galama-openai/gpt-6-luna' });
    assert.equal(await sheet.getByLabel('要发给 ZCode 的内容').inputValue(), task);
    let video = false,
      reviews = 0;
    console.log('PASS direct natural-language native browser link and unchanged task');
    await button(sheet, '核对派单').click();
    const first = frame.locator('#thread .workCard').last();
    const instructions = first.locator('details').filter({ hasText: '附带的工具说明' });
    await instructions.waitFor();
    assert.ok((await first.innerText()).includes(task));
    assert.ok(!(await first.innerText()).includes('control-browser'));
    assert.ok((await instructions.textContent()).includes('control-browser'));
    await shoot('browser-native-card');
    const ok = button(frame, '确认执行').first();
    await ok.click();
    await ok.waitFor({ state: 'hidden' });
    const sample = async () => {
      const screen = frame.locator('#screen video');
      if (!(await screen.isVisible())) return 0;
      const state = await screen.evaluate(v => ({
        playing: !v.paused && !v.hidden && v.videoWidth > 100 && v.srcObject?.getVideoTracks().length === 1,
        frames: Number(v.closest('#screen').dataset.frames),
        color: Array.from(
          v.parentElement.querySelector('canvas').getContext('2d').getImageData(12, 12, 1, 1).data,
        ),
      }));
      if (!state.playing || !state.color.slice(0, 3).every((p, i) => Math.abs(p - [225, 241, 252][i]) < 9))
        return 0;
      if (!video) {
        video = true;
        await shoot('browser-native-video');
        console.log('PASS live embedded browser video shows the new guest');
      }
      return state.frames;
    };
    for (let i = 0; i < 190; i++) {
      await wait(500);
      if (!video) await sample();
      const latest = frame.locator('.msg.assistant').last();
      const line = await latest.innerText();
      const card = frame.locator('#thread .taskPrompt').last();
      const once = button(card, '仅允许这一次');
      if (await once.isVisible()) {
        reviews++;
        assert.ok(await frame.locator('#text').isVisible());
        if (reviews === 1) {
          await shoot('inline-permission');
          const draft = frame.locator('#text');
          await draft.fill('保留待发送草稿');
          await page.bringToFront();
          const fingerprint = await card.locator('.promptBody').textContent();
          const compare = async side => {
            const other = side.locator('.taskPrompt').first();
            await button(other, '仅允许这一次').waitFor({ timeout: 6000 });
            assert.equal(await other.locator('.promptBody').textContent(), fingerprint);
            assert.ok(await button(other, '拒绝').isVisible());
            assert.ok(await button(other, '更多选项').isVisible());
            assert.equal(await button(side, '已查看，归档').count(), 0);
          };
          const rail = frame.locator('#railBody');
          if (await rail.isVisible()) {
            await rail.locator('.jobLine').filter({ hasText: '等待你的许可' }).click({ timeout: 6000 });
            await compare(rail);
            assert.ok(await button(rail, '结束跟进').isVisible());
            assert.equal(await rail.getByText('等待你的许可', { exact: true }).count(), 1);
            assert.equal((await rail.innerText()).includes('control-browser'), false);
            await shoot('inline-activity');
            await button(frame, '返回活动').click();
          }
          await frame
            .locator('#context .decisionChip')
            .filter({ hasText: '待处理' })
            .click({ timeout: 6000 });
          await compare(sheet);
          await shoot('inline-inbox');
          await button(sheet, '关闭').click();
          await sheet.waitFor({ state: 'hidden' });
          console.log('PASS identical operation, scope and controls in chat, activity and pending list');
          await button(card, '更多选项').click();
          const panel = page.locator('[data-galama-review]');
          await panel.getByText('仅允许这一次', { exact: true }).waitFor({ timeout: 10000 });
          assert.ok(
            await panel
              .getByText(/本项目/)
              .first()
              .isVisible(),
          );
          assert.ok(await panel.getByText('拒绝', { exact: true }).isVisible());
          assert.ok(await page.locator('iframe[data-galama-main]').evaluate(v => v.inert));
          await shoot('inline-native');
          await button(panel, '暂不处理').click();
          await panel.waitFor({ state: 'hidden' });
          assert.equal(await page.locator('iframe[data-galama-main]').evaluate(v => v.inert), false);
          assert.equal(await draft.inputValue(), '保留待发送草稿');
          assert.equal(opened, false);
          assert.ok(await once.isVisible());
          console.log(
            'PASS native grant options rendered without navigating, original request and draft preserved',
          );
          if (decline) {
            await button(card, '拒绝').click();
            await once.waitFor({ state: 'hidden', timeout: 6000 });
            assert.equal(await draft.inputValue(), '保留待发送草稿');
            await shoot('inline-denied');
            assert.equal(opened, false);
            console.log('PASS rejected the first browser action within Galama');
            return;
          }
        }
        // Inspect every requested operation. The test never chooses an
        // approval option and never requests a persistent mode change.
        console.log('Review this request in the disposable Galama chat.', url);
        const current = await once.elementHandle();
        const hidden = current.waitForElementState('hidden', { timeout: 180000 }).then(() => true);
        let start = 0,
          before = 0,
          verified = false;
        while (!(await Promise.race([hidden, wait(550, false)]))) {
          if (!opened || clicked || verified) continue;
          if (!start) start = Date.now();
          const frames = await sample();
          if (frames && !before) before = frames;
          if (before && frames >= before + 3 && Date.now() - start > 3000) {
            verified = true;
            await shoot('browser-waiting');
            console.log('PASS new guest video remains live while awaiting approval');
          }
          if (!clicked && Date.now() - start > 9000) assert.ok(verified, 'Guest video stopped during review');
        }
        continue;
      }
      if (await button(frame, '去原任务处理').isVisible()) throw Error('The card left the conversation');
      if (
        /已完成本轮|没有核实到|未能核对全部|报告执行失败|状态异常|和要求不符|未收到可核实的结果/.test(line)
      ) {
        console.log('Browser result', line.slice(0, 220));
        assert.ok(reviews > 0 && !decline);
        assert.equal(await frame.locator('#text').inputValue(), '保留待发送草稿');
        assert.ok(opened && clicked, 'the isolated page did not observe a trusted DOM click');
        assert.ok(line.includes(marker));
        assert.ok(!line.includes('mcp__node_repl__js'));
        assert.ok(line.includes('已核对内置浏览器打开的指定网址'));
        assert.match(line, /已记录 [1-9]\d* 次点击/);
        assert.ok(video, 'No verified native guest video during test');
        await frame.locator('#screen video').waitFor({ state: 'hidden' });
        await shoot('browser-native-result');
        console.log(
          'PASS official ZCode Browser Use opened the temporary page and retrieved its fresh receipt',
        );
        return;
      }
      if (i === 39 || i === 97) await shoot('browser-native-progress');
    }
    throw Error('Native browser did not return its checked output');
  } finally {
    console.log('Temporary page opened', opened, 'trusted click', clicked);
    server.closeAllConnections();
    server.close();
  }
}
