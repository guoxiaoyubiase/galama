import test from 'node:test';
import assert from 'node:assert/strict';
import { publicPage, options, sourceMatch } from '../desktop/shared/web-policy.mjs';
import { Luna, plannerInput, validatePlan } from '../desktop/host/luna.mjs';
import { directLaunch } from '../desktop/host/actions.mjs';

test('public reading follows only relevant, unvisited same-site pages and verifies literal quotations', () => {
  const site = 'https://docs.python.org';
  const start = publicPage(site + '/3/library/filesys.html#section');
  assert.equal(start, site + '/3/library/filesys.html');
  const choices = options(
    [
      { label: 'Home', url: start },
      { label: 'Elsewhere', url: 'https://www.python.org/' },
      { label: 'Navigation', url: site + '/3/library/functions.html' },
      { label: 'pathlib', url: site + '/3/library/pathlib.html#paths' },
      { label: 'pathlib', url: site + '/3/library/pathlib.html' },
    ],
    site,
    new Set([start]),
    'pathlib',
  );
  assert.deepEqual(
    choices.map(c => c.label),
    ['pathlib', 'Navigation'],
  );
  assert.ok(sourceMatch('These are path classes.', 'are  path\nclasses.'));
  assert.ok(!sourceMatch('These are path classes.', 'are file classes.'));
  assert.ok(!sourceMatch('These are path classes.', 'path'));
});
test('the model cannot swap a URL, extend a plan beyond five steps, or delegate a shell action', () => {
  const step = { kind: 'link', url: 'https://www.python.org/' };
  const encode = steps => JSON.stringify({ reply: '准备处理', steps, remember: [], intentOnly: true });
  const goal = '请打开 ' + step.url;
  assert.deepEqual(validatePlan(encode([step]), goal).steps, [step]);
  assert.throws(() => validatePlan(encode([step]), '请打开 https://docs.python.org/'));
  assert.throws(() => validatePlan(encode(Array(6).fill(step)), goal));
  assert.throws(() => validatePlan(encode([{ kind: 'terminal' }]), goal));
  assert.throws(() => validatePlan('no reply', goal));
});
test('one interactive visit includes the reading and quotation, without double approval', () => {
  const url = 'https://docs.python.org/3.13/library/';
  const goal =
    '@browser-use 请在 ' +
    url +
    ' 上执行两个点击。先点数学链接，再点该页的 floor(x) 页内链接，最后附上引用。';
  const op = { kind: 'computer', target: 'browser', url, goal: '先点数学链接，再点该页的 floor(x) 页内链接' };
  const read = { kind: 'browse', url, question: '说明 floor(x) 用途并附原文' };
  const encode = steps => JSON.stringify({ reply: '查阅', steps, remember: [] });
  for (const steps of [
    [read, op],
    [op, read],
    [{ kind: 'link', url }, op],
  ]) {
    const plan = validatePlan(encode(steps), goal);
    assert.equal(plan.steps.length, 1);
    assert.equal(plan.steps[0].kind, 'computer');
    assert.equal(plan.steps[0].goal, goal);
  }
  const other = 'https://docs.python.org/3.11/';
  assert.equal(validatePlan(encode([op, { ...read, url: other }]), goal + ' 另读 ' + other).steps.length, 2);
});
test('plain launch requests and questions about launching are distinct', () => {
  const step = { kind: 'launch', app: 'browser' };
  assert.equal(directLaunch(step, '帮我打开浏览器'), true);
  for (const goal of [
    '先别打开浏览器',
    '如何打开浏览器',
    '比如打开浏览器',
    '打开记事本',
    'Please do not open my browser',
  ]) {
    assert.equal(directLaunch(step, goal), false);
  }
});
test('planner records project selection and sends an image as an independent input part', () => {
  const img = { name: 'photo.png', image: 'data:image/png;base64,AAAA' };
  const plan = plannerInput({ projectConnected: true, userAttachment: img }, '这是什么？', Date.now());
  assert.match(plan.instructions, /本轮已关联项目/);
  const parts = plan.input[0].content;
  assert.equal(parts[1].image_url, img.image);
  assert.equal(JSON.parse(parts[0].text).userAttachment.name, img.name);
  assert.equal(parts[0].text.includes(img.image), false);
  assert.equal(plan.text.format.strict, true);
});

test('the model can select only visible existing worklines, projects and continuation tasks', () => {
  const assignment = context =>
    plannerInput(context, '只读检查', Date.now()).text.format.schema.properties.steps.items.anyOf.find(
      step => step.properties.kind.enum[0] === 'assignment',
    ).properties;
  const empty = assignment({});
  assert.deepEqual(empty.lineIndex.enum, [0]);
  assert.deepEqual(empty.project.enum, [0]);
  assert.deepEqual(empty.continueItem.enum, [0]);
  const options = assignment({
    worklines: [{ index: 1 }],
    projects: [{ index: 1 }, { index: 2 }],
    activity: [
      { item: 1, kind: 'reminder' },
      { item: 2, kind: 'assignment' },
    ],
  });
  assert.deepEqual(options.lineIndex.enum, [0, 1]);
  assert.deepEqual(options.project.enum, [0, 1, 2]);
  assert.deepEqual(options.continueItem.enum, [0, 2]);
  assert.deepEqual(assignment({}).project.enum, [0]);
});

test('a planner URL cannot stand in for a fresh web lookup or silently send the original query', async () => {
  const luna = new Luna('test');
  const planned = {
    reply: '根据官方网站 https://docs.python.org/',
    steps: [],
    remember: [],
    intentOnly: false,
  };
  const requests = [];
  luna.request = async body => {
    requests.push(body);
    return {
      output: JSON.stringify(
        requests.length === 1 ? planned : { question: 'Python 官方文档路径处理模块的用途' },
      ),
    };
  };
  const plan = await luna.plan({ memory: ['本机偏好'] }, '查一下 Python 官方文档，附出处，别打开浏览器。');
  assert.equal(requests.length, 2);
  assert.doesNotMatch(requests[1].input, /本机偏好/);
  assert.deepEqual(plan.steps, [
    { kind: 'research', question: 'Python 官方文档路径处理模块的用途', confirmQuery: true },
  ]);
  assert.doesNotMatch(plan.reply, /https/);
  requests.length = 0;
  const offline = await luna.plan({}, '不要联网查询，解释我发的官方网址。');
  assert.deepEqual(offline.steps, []);
  assert.equal(requests.length, 1);
});

test('a research answer requires both a completed search event and an HTTPS source', async () => {
  let event, citations;
  const model = 'gpt-6-luna';
  const luna = new Luna('test', {
    transport: async () => ({
      ok: true,
      json: async () => ({
        model,
        status: 'completed',
        output: [
          ...(event ? [{ type: 'web_search_call', status: event }] : []),
          {
            type: 'message',
            role: 'assistant',
            content: [{ type: 'output_text', text: '答复', annotations: citations }],
          },
        ],
      }),
    }),
  });
  citations = [{ type: 'url_citation', url: 'https://docs.python.org/', title: '文档' }];
  await assert.rejects(() => luna.research('查询'), /来源/);
  event = 'failed';
  await assert.rejects(() => luna.research('查询'), /来源/);
  event = 'completed';
  assert.equal((await luna.research('查询')).citations[0].title, '文档');
  citations = [];
  await assert.rejects(() => luna.research('查询'), /来源/);
});

test('a live review keeps the model and effort with which its task started', async () => {
  const sent = [];
  const luna = new Luna('test', {
    transport: async (_, options) => {
      const { model, reasoning } = JSON.parse(options.body);
      sent.push([model, reasoning.effort]);
      return {
        ok: true,
        json: async () => ({
          model,
          status: 'completed',
          output: [{ type: 'message', role: 'assistant', content: [{ type: 'output_text', text: '完成' }] }],
        }),
      };
    },
  });
  const gate = Promise.withResolvers();
  luna.effort = 'low';
  const first = luna.forJob(async () => {
    await gate.promise;
    await luna.request({ input: '复核' });
  });
  luna.effort = 'medium';
  luna.model = 'gpt-local-test';
  await luna.forJob(() => luna.request({ input: '下一个问题' }));
  gate.resolve();
  await first;
  assert.deepEqual(sent, [
    ['gpt-local-test', 'medium'],
    ['gpt-6-luna', 'low'],
  ]);
});
