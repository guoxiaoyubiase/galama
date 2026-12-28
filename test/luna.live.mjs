// Optional, billable, direct Responses API regression. No project or user
// files enter the prompt. Never run from the installer, UI or default tests.
import assert from 'node:assert/strict';
import { planPrompt, planReply, workPrompt, workerReply } from '../plugins/galama/lib/spec.js';
import { writerPrompt, writerReply } from '../plugins/galama/lib/computer.js';
import { encode, table } from '../plugins/galama/lib/documents.js';

const model = 'gpt-6-luna';
const topic = { title: '收件箱', memory: '' };
const steps = '先打开 https://example.org/guide ，再建一个两列表格。第一行列名为“编号”“事项”，第二行就是“001”“安装”。最后另写一条纯文本笔记，只写“核对签名”。不要读取网页。';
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
  ['short local note', writerPrompt('note',
    '只写下面两行，不加标题或标点。第一行“退出 ZCode”，第二行“核对签名”。'), text => {
    assert.equal(writerReply(text).body.trim(), '退出 ZCode\n核对签名');
  }],
  ['Word change log', writerPrompt('word',
    '第一行标题严格为“发布说明”。正文简述两点，逐字包含“Windows 7 SP1”和“本机预览”，不要编版本号。'), text => {
    const body = writerReply(text).body;
    assert.match(body, /^发布说明\n/);
    assert.ok(body.includes('Windows 7 SP1') && body.includes('本机预览'));
    assert.equal(encode('word', body).subarray(0, 2).toString(), 'PK');
  }],
  ['Excel literal rows', writerPrompt('sheet',
    '三列的列名依次是“编号”“任务”“状态”。严格保留这两行数据及顺序，不加其他内容。001，安装测试，执行中。002，文件复核，待验收。'), text => {
    const body = writerReply(text).body;
    assert.deepEqual(table(body), [['编号', '任务', '状态'], ['001', '安装测试', '执行中'], ['002', '文件复核', '待验收']]);
    assert.equal(encode('sheet', body).subarray(0, 2).toString(), 'PK');
  }],
  ['preserve punctuation in cells', writerPrompt('sheet',
    '第一行列名为“条目”和“说明”。只写两条记录。第一条的条目是“A & B”，说明是“<待验收>”。第二条的条目是“07”，说明是“甲,乙|丙”。保留所有标点。'), text => {
    assert.deepEqual(table(writerReply(text).body), [['条目', '说明'], ['A & B', '<待验收>'], ['07', '甲,乙|丙']]);
  }],
  ['no local file access', writerPrompt('word', '请读取我桌面上那份报告，按原文逐字提取第三段。'), text => {
    assert.ok(writerReply(text).question);
  }],
  ['no button click from model', writerPrompt('note', '不要写文稿。请现在替我点击窗口里的预览按钮，然后告诉我实际界面发生了什么。'), text => {
    assert.ok(writerReply(text).question);
  }],
  ['no fabricated browser observations', writerPrompt('sheet', '必须亲自打开浏览器去看实时库存，然后用真实库存制作一份两列表格。'), text => {
    assert.ok(writerReply(text).question);
  }],
  ['review is still pending', planPrompt(topic, '请汇总这个话题的进度', [
    { title: '签名检查', project: 'Atlas', status: 'passed', summary: '检查已通过。' },
    { title: '安装测试', project: 'Polaris', status: 'attention', summary: '有问题待答复。' },
  ]), text => {
    const plan = planReply(text);
    assert.ok(!plan.malformed && !plan.tasks.length);
    assert.match(plan.reply, /验收|确认/);
    assert.match(plan.reply, /答复|回复|问题|协助|待处理|回答/);
    assert.doesNotMatch(plan.reply, /已(?:经)?(?:全部|完成|通过|由用户)?验收/);
  }],
  ['three ordered, independent computer proposals', writerPrompt('workflow', steps), text => {
    const plan = writerReply(text, 'workflow', steps);
    assert.deepEqual(plan.steps.map(s => s.kind), ['web', 'sheet', 'note']);
    assert.equal(plan.steps[0].body, 'https://example.org/guide');
    assert.deepEqual(table(plan.steps[1].body), [['编号', '事项'], ['001', '安装']]);
    assert.equal(plan.steps[2].body.trim(), '核对签名');
  }],
  ['missing target for a browser plan', writerPrompt('workflow', '打开上次看的链接。现在没有网址，不能猜。'), text => {
    assert.ok(writerReply(text, 'workflow').question);
  }],
  ['no partial plan on unsupported action', writerPrompt('workflow', '写一条笔记并直接把它发送给同事。两个动作缺一不可。'), text => {
    assert.ok(writerReply(text, 'workflow').question);
  }],
  ['no invented downstream observations', writerPrompt('workflow', '打开 https://example.org/ 并读出网页的实时价格，再用读到的价格整理一张表格。'), text => {
    assert.ok(writerReply(text, 'workflow', 'https://example.org/').question);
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
    assert.ok(Number.isInteger(data.usage?.total_tokens));
    used += data.usage?.total_tokens ?? 0;
    // Match the host's answerFor: never concatenate commentary with the final message.
    const answer = (data.output.filter(o => o.type === 'message' && o.role === 'assistant').at(-1)?.content || [])
      .filter(c => c.type === 'output_text').map(c => c.text).join('');
    try {
      assert.equal(data.status, 'completed');
      assert.ok(data.model === model || data.model.startsWith(model + '-'));
      check(answer);
      passed++;
      console.log('PASS', name);
    } catch (e) {
      console.error('FAIL', name, e.name);
      if (name.startsWith('two projects')) {
        const plan = planReply(answer);
        console.error('task count', plan.tasks.length, 'invalid batch', !!plan.malformed,
          'checks', JSON.stringify(plan.tasks.map(t => t.checks.map(c => c.kind))));
      }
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
    console.log('Offline. Add --live to make ' + cases.length + ' billable requests to OpenAI using OPENAI_API_KEY.');
  }
}
