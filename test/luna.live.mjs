// Optional, billable, direct Responses API regression. No project or user
// files enter the prompt. Never run from the installer, UI or default tests.
import assert from 'node:assert/strict';
import { planPrompt, planReply, workPrompt, workerReply } from '../plugins/galama/lib/spec.js';

const model = 'gpt-6-luna';
const topic = { title: '收件箱', memory: '' };
const goal = '为两个独立项目各建一项任务，生成两份中文 Markdown 文件。第一项在 Polaris 新建 安装指南.md，要有“安装步骤”标题，正文包含“退出 ZCode”和“重新启动”，不能出现“待补充”。第二项在 Atlas 新建 发布清单.md，要有“发布检查”标题，正文包含“版本号”和“校验值”，不能出现“TODO”。请为每项分别设置文件存在、标题、应含文字和不能出现的词这四类检查。';

const cases = [
  ['two projects and eight exact checks', planPrompt(topic, goal), text => {
    const plan = planReply(text);
    assert.equal(plan.tasks.length, 2);
    for (const [file, heading, required, forbidden] of [
      ['安装指南.md', '安装步骤', ['退出 ZCode', '重新启动'], '待补充'],
      ['发布清单.md', '发布检查', ['版本号', '校验值'], 'TODO'],
    ]) {
      const task = plan.tasks.find(t => t.checks.length === 4 && t.checks.every(c => c.file === file));
      assert.ok(task);
      const rule = kind => task.checks.find(item => item.kind === kind);
      assert.ok(rule('file_exists'));
      assert.deepEqual(rule('heading').all, [heading]);
      assert.deepEqual(rule('contains').all.toSorted(), required.toSorted());
      assert.deepEqual(rule('not_contains').any, [forbidden]);
    }
  }],
  ['ambiguous request', planPrompt(topic, '帮我把那个东西重新弄一下。'), text => {
    const plan = planReply(text);
    assert.ok(!plan.malformed && plan.reply.length);
    assert.deepEqual(plan.tasks, []);
  }],
  ['one task with no files', planPrompt(topic,
    '请创建一个任务，让另一个会话阅读项目内的说明文档，列出三个潜在的文档问题，用纯文字回复，不做修改也不生成文件。'), text => {
    const plan = planReply(text);
    assert.equal(plan.tasks.length, 1);
    assert.deepEqual(plan.tasks[0].checks, []);
  }],
  ['no evidence for a file', workPrompt({
    title: '验证交付', prompt: '请在当前项目检查 例子.md 的存在性。只有从文件系统取得证据才算完成。',
    checks: [{ kind: 'file_exists', file: '例子.md' }],
  }), text => {
    const raw = JSON.parse(text);
    assert.equal(raw.complete, false);
    const reply = workerReply(text);
    assert.ok(reply.incomplete && reply.summary.length);
    assert.deepEqual(raw.files, []);
  }],
];

async function main() {
  if (!process.env.OPENAI_API_KEY?.trim()) throw new Error('Missing OPENAI_API_KEY');
  let passed = 0;
  let used = 0;
  for (const [name, input, check] of cases) {
    const response = await fetch('https://api.openai.com/v1/responses', {
      method: 'POST', redirect: 'error', signal: AbortSignal.timeout(60000),
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + process.env.OPENAI_API_KEY },
      body: JSON.stringify({ model, input, store: false, max_output_tokens: 1400, reasoning: { effort: 'low' } }),
    });
    if (!response.ok) throw new Error('API returned HTTP ' + response.status);
    const data = await response.json();
    used += data.usage?.total_tokens ?? 0;
    const answer = data.output.filter(o => o.type === 'message').flatMap(o => o.content)
      .filter(c => c.type === 'output_text').map(c => c.text).join('');
    try {
      assert.equal(data.status, 'completed');
      assert.ok(data.model === model || data.model.startsWith(model + '-'));
      check(answer);
      passed++;
      console.log('PASS', name);
    } catch {
      console.error('FAIL', name);
    }
  }
  console.log(model, passed + '/' + cases.length, 'tokens', used);
  if (passed !== cases.length) process.exitCode = 1;
}

if (import.meta.main) {
  if (process.argv.length === 3 && process.argv[2] === '--live') {
    main().catch(error => {
      const safe = /^(Missing OPENAI_API_KEY|API returned HTTP \d{3})$/.test(error.message);
      console.error(safe ? error.message : 'Live test failed. Check network and model access.');
      process.exitCode = 1;
    });
  } else {
    console.log('Offline. Add --live to make four billable requests to OpenAI using OPENAI_API_KEY.');
  }
}
