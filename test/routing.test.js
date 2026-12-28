import test from 'node:test';
import assert from 'node:assert/strict';
import { publicPage, options, sourceMatch } from '../desktop/browser.mjs';
import { plannerInput, validatePlan } from '../desktop/luna.mjs';
import { directLaunch } from '../desktop/actions.mjs';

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
