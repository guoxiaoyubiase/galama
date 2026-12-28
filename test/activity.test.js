import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import { fixture } from './fixture.js';
import { Manager } from '../plugins/galama/lib/manager.js';
import { activity, nextDelay, quiet } from '../plugins/galama/lib/activity.js';

const minute = 60000;
test('next reminder and snoozed deadlines can shorten a tick, but past items cannot spin the scheduler', () => {
  const state = { follow: { reminders: [{ at: 3000 }, { at: 26000 }], marks: { x: { until: 2000 }, y: { sent: 2100 } } } };
  assert.equal(nextDelay(state, 8000, 1800), 200);
  assert.equal(nextDelay(state, 8000, 2000), 1000);
  assert.equal(nextDelay(state, 3000, 3000), 3000);
  assert.equal(nextDelay(state, 8000, 28000), 8000);
});
const ref = job => ({ id: job.id, version: job.version });
function clock(m, at = Date.now()) {
  let now = at;
  m.now = () => now;
  return (minutes = 1) => now += minutes * minute;
}

test('group simultaneous attention and review; resolve, silence and restore without changing the jobs', async t => {
  const { m, action, draft, dispatch, calls, ops, finish, notifications, badges } = await fixture(t);
  const a = await draft({ title: '私密文档' }), b = await draft({ title: '隐藏的标题' });
  await dispatch([a, b], [0, 1]);
  await m.tick();
  const next = clock(m);
  const op = ops.get(calls[0].operation.commandId);
  op.status = 'needs_attention';
  op.attention = { kind: 'question' };
  finish(1, { complete: true, summary: '请保密', files: [] });
  await m.tick();
  const feed = m.snapshot().feed;
  assert.deepEqual(feed.active.map(x => x.reason), ['attention', 'review']);
  assert.equal(badges.at(-1)[1].badge, 2);
  assert.equal(notifications.length, 1);
  assert.doesNotMatch(JSON.stringify(notifications), /隐藏|私密|保密|Atlas/);
  assert.match(notifications[0].body, /1 项需处理，1 项待验收/);
  const key = feed.active[0].key;
  await action('mark', { key, mode: 'snooze', minutes: 15 });
  assert.equal(badges.at(-1)[1].badge, 1);
  await action('accept', ref(b));
  assert.equal(m.snapshot().feed.active.length, 0);
  next(14);
  await m.tick();
  assert.equal(notifications.length, 1);
  next(1);
  await m.tick();
  assert.equal(notifications.length, 2);
  assert.equal(a.status, 'attention');
  await action('mark', { key, mode: 'hide' });
  next(60);
  await m.tick();
  assert.equal(m.snapshot().feed.active.length, 0);
  await action('mark', { key, mode: 'restore' });
  assert.equal(m.snapshot().feed.active.length, 1);
  op.status = 'running';
  await m.tick();
  await assert.rejects(action('mark', { key, mode: 'hide' }), /变化/);
  assert.equal(Object.keys(m.state.follow.marks).length, 0);
  assert.equal(calls.length, 2);
});

test('one follow-up at the configured interval; de-duplicated across cold start', async t => {
  const { m, ctx, action, draft, dispatch, finish, notifications, calls } = await fixture(t);
  const next = clock(m);
  await action('settings', { ...m.state.settings, cadence: 5 });
  const job = await draft();
  await dispatch([job]);
  await m.tick();
  finish(0, { complete: true, summary: '交付', files: [] });
  await m.tick();
  assert.equal(notifications.length, 1);
  const reloaded = new Manager(ctx, { now: m.now });
  await reloaded.init();
  await reloaded.refresh();
  next(4);
  await reloaded.tick();
  assert.equal(notifications.length, 1);
  next();
  await reloaded.tick();
  assert.equal(notifications.length, 2);
  next(60);
  await reloaded.tick();
  assert.equal(notifications.length, 2);
  assert.equal(calls.length, 1);
  assert.equal(reloaded.job(job.id).status, 'review');
});

test('a blocked project queues behind a long task and pausing does not send more work', async t => {
  const { m, action, draft, dispatch, calls, notifications } = await fixture(t);
  const a = await draft(), b = await draft();
  await dispatch([a, b]);
  await m.tick();
  await m.tick();
  const next = clock(m);
  next(31);
  await m.tick();
  assert.deepEqual(m.snapshot().feed.active.map(x => x.reason), ['running', 'queued']);
  assert.match(m.snapshot().feed.active[1].note, /同一项目/);
  assert.equal(notifications.length, 1);
  await action('pause', { paused: true });
  await m.tick();
  assert.ok(m.snapshot().feed.active.some(x => x.reason === 'paused'));
  assert.equal(calls.length, 1);
  await action('settings', { ...m.state.settings, cadence: 0 });
  await m.tick();
  assert.deepEqual(m.snapshot().feed.active.map(x => x.reason), ['paused']);
  assert.equal(a.status, 'running');
  assert.equal(b.status, 'queued');
});

test('quiet hours including midnight defer reminders and remove private text from notifications', async t => {
  const { m, action, notifications, calls } = await fixture(t);
  const next = clock(m, new Date(2026, 3, 15, 22, 55).getTime());
  await assert.rejects(action('settings', { ...m.state.settings, quietStart: '18:00' }));
  await assert.rejects(action('settings', { ...m.state.settings, quietStart: '18:00', quietEnd: '18:00' }));
  await action('settings', { ...m.state.settings, quietStart: '23:00', quietEnd: '07:00' });
  assert.equal(quiet(m.state.settings, m.now()), false);
  const { id } = await action('remind', { title: '内部验收日期', at: m.now() + 5 * minute });
  await assert.rejects(action('remind', { title: '错误', at: m.now() - 1 }));
  assert.equal(m.snapshot().feed.upcoming[0].id, id);
  m.access = 'denied';
  next(5);
  await m.tick();
  const current = m.snapshot().feed;
  assert.ok(current.quiet && current.active.length === 1);
  assert.equal(notifications.length, 0);
  next(479);
  await m.tick();
  assert.equal(notifications.length, 0);
  next();
  await m.tick();
  assert.equal(notifications.length, 1);
  assert.doesNotMatch(JSON.stringify(notifications), /内部验收/);
  assert.equal(quiet({ quietStart: '06:00', quietEnd: '08:00' }, m.now()), true);
  await action('finishReminder', { id });
  await m.tick();
  assert.equal(m.snapshot().feed.active.length, 0);
  assert.equal(calls.length, 0);
});

test('disabled OS notifications keep the inbox, missing grants do not consume model quota', async t => {
  const { m, action, dispatch, draft, notifications, calls } = await fixture(t);
  const job = await draft();
  await dispatch([job]);
  await action('settings', { ...m.state.settings, notify: false });
  m.access = 'offline';
  await m.tick();
  assert.equal(activity(m.state, m.access).active[0].reason, 'offline');
  assert.equal(notifications.length, 0);
  assert.equal(calls.length, 0);
});

test('0.1 ledger upgrade retains tasks and settings and does not replay sending intents', async t => {
  const { m, ctx, action, draft, calls } = await fixture(t);
  const job = await draft();
  await action('pause', { paused: true });
  const old = JSON.parse(await readFile(m.ledger.file));
  for (const k of ['writer', 'follow', 'documents']) delete old[k];
  for (const k of ['cadence', 'quietStart', 'quietEnd']) delete old.settings[k];
  old.tasks[0].status = 'sending';
  await writeFile(m.ledger.file, JSON.stringify(old));
  const recovered = new Manager(ctx);
  await recovered.init();
  await recovered.refresh();
  await recovered.tick();
  assert.ok(recovered.state.settings.paused);
  assert.equal(recovered.state.settings.cadence, 30);
  assert.equal(recovered.job(job.id).status, 'unknown');
  assert.equal(recovered.snapshot().feed.active[0].reason, 'unknown');
  assert.equal(calls.length, 0);
});

test('monitor accepts only current single-use navigation tickets, never actions', async t => {
  const { m, action, calls, ctx } = await fixture(t);
  const open = [];
  ctx.views.open = async view => open.push(view);
  await action('settings', { ...m.state.settings, monitor: true });
  const old = m.ledger.ticket;
  const send = async command => {
    await writeFile(m.ledger.request, command);
    await m.openPanelRequest();
  };
  await send('GALAMA2|' + old + '|approveComputer');
  assert.deepEqual(open, []);
  await send('GALAMA2|' + old + '|1');
  assert.equal(m.snapshot().focus.tab, 'activity');
  assert.notEqual(old, m.ledger.ticket);
  await send('GALAMA2|' + old + '|2');
  assert.deepEqual(open, ['home']);
  await send('GALAMA2|' + m.ledger.ticket + '|2');
  assert.equal(m.snapshot().focus.tab, 'desk');
  await action('settings', { ...m.state.settings, monitor: false });
  await send('GALAMA2|' + m.ledger.ticket + '|1');
  assert.deepEqual(open, ['home', 'home']);
  assert.equal(calls.length, 0);
});
