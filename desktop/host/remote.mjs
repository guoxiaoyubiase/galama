// A local, revocable grant for exactly one verified private conversation.
// Automatic summaries are off by default. Only a live authenticated private
// request can acquire a temporary return route. No provider client lives here.
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { ensure } from '../shared/spec.mjs';
import { sensitive } from '../shared/content.mjs';
import { states, networks } from '../shared/labels.mjs';
import { submit } from './turns.mjs';

const minutes = 60000;
const offline = '未配对。请先在小狐娘的「自定义 → 远程协作」允许配对，再私聊发送“小狐娘 配对”。';
const inactive = '已断开，未发送对话内容。';
const checkLater = '可以发送“小狐娘 进度”查询。';
const pref = 'privateChat';
function record(db) {
  const value = db.pref(pref);
  return value && (value.linked || value.until > db.now()) ? value : null;
}
export function remoteInfo(db, space) {
  const link = record(db);
  if (!link) return { phase: 'off' };
  const { provider, id, until } = link;
  return {
    phase: link.linked ? 'linked' : link.peer ? 'request' : 'open',
    current: link.space === space,
    title: db.thread(link.space).title,
    channel: networks[provider],
    id,
    until,
    returns: !!link.returns,
  };
}
export function pairing(engine, space, a) {
  const { db } = engine;
  const link = record(db);
  if (a.mode === 'open') {
    ensure(!link, '请先断开已有配对。');
    db.pref(pref, { space, until: db.now() + 10 * minutes, id: randomUUID() });
  } else {
    ensure(link && link.id === a.id, '配对已过期或变化，请重新打开。');
    if (a.mode === 'returns') {
      ensure(
        link.linked &&
          link.space === space &&
          typeof a.enabled === 'boolean' &&
          (!a.enabled || a.confirm === true),
        '请在关联的对话中确认回传范围。',
      );
      db.pref(pref, { ...link, returns: a.enabled ? randomUUID() : null });
      db.say(
        space,
        'system',
        a.enabled ? '已开启私聊回传，仅限此后由该私聊发起的工作。' : '已关闭私聊回传。',
      );
    } else if (a.mode === 'close') {
      db.pref(pref, null);
      // Revoking a private link also retracts unapproved proposals and queued
      // or in-flight turns. Locally authorized deliveries keep their own life.
      const outstanding = db.jobs(
        "space=? AND kind='turn' AND state IN ('queued','routing') " +
          'AND id IN (SELECT turn FROM private_requests WHERE grant_id=?)',
        link.space,
        link.id,
      );
      for (const job of outstanding) engine.stop(job);
      for (const job of db.jobs(
        "space=? AND state IN ('waiting','blocked') AND json_extract(payload,'$.grantId')=?",
        link.space,
        link.id,
      )) {
        if (!job.payload.approved) engine.stop(job);
      }
      if (link.linked) db.say(link.space, 'system', '已断开远程协作。');
    } else {
      ensure(
        a.mode === 'grant' && link.peer && !link.linked && link.space === space && a.confirm === true,
        '请在收到配对请求的对话中确认。',
      );
      db.pref(pref, { ...link, linked: true, until: null });
      db.say(
        space,
        'system',
        '已允许通过' + networks[link.provider] + '私聊与这段对话协作。所有操作仍需在本机确认。',
      );
    }
  }
}
function clean(s) {
  return sensitive(s) || /(?:[a-z]:[\\/]|\\\\[^\\\s]+\\|\/(?:Users|home)\/\S+)/i.test(s)
    ? '内容请在本机查看。'
    : s;
}
function privateJobs(db, turn) {
  return db.jobs(
    "space=? AND kind!='turn' AND json_extract(payload,'$.n')=? AND json_extract(payload,'$.grantId')=(SELECT grant_id FROM private_requests WHERE turn=?)",
    turn.space,
    turn.payload.n,
    turn.id,
  );
}
function reply(db, turn, detail, jobs = privateJobs(db, turn)) {
  const { id, space, payload, state } = turn;
  if (['queued', 'routing'].includes(state)) return '已收到，正在处理。' + checkLater;
  if (state !== 'done') return '该条消息' + (states[state] || '未处理') + '，请在本机查看。';
  const response = db.get(
    "SELECT body FROM messages WHERE space=? AND job=? AND role='assistant'",
    space,
    id,
  );
  const parts = detail && jobs.length ? [] : [response?.body || payload.ack || ''];
  for (const j of jobs.slice(0, 9)) {
    if (j.payload.intermediate && j.state === 'done') continue;
    parts.push([j.title, states[j.state]].join(' · '));
    if (detail && j.state === 'done') {
      const m = db.get(
        "SELECT body FROM messages WHERE job=? AND space=? AND role='assistant' AND coalesce(json_extract(extra,'$.private'),0)=0",
        j.id,
        space,
      );
      if (m) parts.push(m.body.slice(0, 580));
    }
  }
  if (jobs.some(j => j.state === 'waiting')) parts.push('请在电脑上确认后执行。');
  return parts.filter(Boolean).map(clean).join('\n').slice(0, 1700) || '已处理。';
}
export async function inbound(engine, data, signal, track) {
  const { db } = engine,
    { provider, peer, event, goal, at } = data;
  if (
    engine.closed ||
    engine.maintenance ||
    !Object.hasOwn(networks, provider) ||
    ![peer, event].every(x => /^[0-9a-f]{64}$/.test(x)) ||
    !goal ||
    goal.length > 3000 ||
    sensitive(goal)
  )
    return '';
  const link = record(db),
    now = db.now();
  if (!link || (link.peer && link.peer !== peer)) return offline;
  if (Number.isFinite(at) && (at < now - 10 * minutes || at > now + minutes))
    return '消息已经过期，请重新发送。';
  if (goal === '配对') {
    if (link.linked) return '已配对。发送“小狐娘 进度”查询最近的工作。';
    if (!link.peer) {
      db.pref(pref, { ...link, provider, peer, id: randomUUID() });
      db.say(
        link.space,
        'system',
        '收到' + networks[provider] + '私聊配对请求，请在「自定义 → 远程协作」核对。',
      );
      engine.alert({ space: link.space, payload: {} });
    }
    return '请回到电脑确认本次配对。';
  }
  if (!link.linked || link.provider !== provider) return offline;
  if (goal === '断开') {
    db.tx(() => pairing(engine, link.space, { mode: 'close', id: link.id }));
    engine.signal();
    return inactive;
  }
  if (goal === '进度') {
    const recent = db.all(
      'SELECT turn FROM private_requests WHERE grant_id=? ORDER BY rowid DESC LIMIT 3',
      link.id,
    );
    return (
      recent
        .map(({ turn }) => reply(db, db.job(turn), true))
        .join('\n\n')
        .slice(0, 1850) || '已连接，尚未收到这次配对发来的工作。'
    );
  }
  if (/^(?:确认|批准|通过|同意|允许|执行|继续执行|approve|yes)[。.!！]?$/i.test(goal))
    return '请在电脑上核对并确认，私聊无法授权执行。';
  if (db.get('SELECT 1 FROM private_requests WHERE event=?', event)) return '';
  if (!engine.luna.ready) return '模型尚未就绪，请在电脑上检查设置。';
  if (db.get('SELECT count(*) AS n FROM private_requests WHERE ts>?', now - minutes).n >= 8)
    return '消息较多，请稍后再试。';
  signal?.throwIfAborted();
  const turn = db.tx(() => {
    const id = submit(engine, db.thread(link.space), { goal }, provider);
    db.run('INSERT INTO private_requests VALUES(?,?,?,?)', event, link.id, id, now);
    return id;
  });
  engine.signal();
  engine.kick();
  for (let i = 0; i < 130; i++) {
    if (engine.closed || record(db)?.id !== link.id) return inactive;
    const job = db.job(turn);
    if (!['queued', 'routing'].includes(job.state)) {
      const jobs = privateJobs(db, job);
      if (jobs.some(j => pending(j.state))) track?.(link, turn, true);
      return reply(db, job, false, jobs);
    }
    await delay(150, null, { signal });
  }
  track?.(link, turn, false);
  return '已接收。' + checkLater;
}

const pending = state => ['queued', 'routing', 'running', 'checking', 'waiting', 'blocked'].includes(state);
// The return address stays on the originating Window Host. A route is
// invalidated when its grant, opt-in, process, port or two-hour lease changes.
function returnAllowed(engine, ticket) {
  if (!ticket || !ticket.lease || !engine || engine.closed || engine.now() >= ticket.until) return false;
  const link = record(engine.db);
  if (!link?.linked || link.id !== ticket.id || link.returns !== ticket.lease || link.peer !== ticket.peer)
    return false;
  const row = engine.db.get(
    'SELECT ts FROM private_requests WHERE event=? AND grant_id=? AND turn=?',
    ticket.event,
    link.id,
    ticket.turn,
  );
  return !!(row && ticket.until === row.ts + 120 * minutes);
}
export function deliveryStatus(engine, ticket) {
  if (!returnAllowed(engine, ticket)) return null;
  const { db } = engine;
  const turn = db.job(ticket.turn);
  if (pending(turn.state)) return;
  const jobs = privateJobs(db, turn);
  if (!jobs.some(j => pending(j.state))) {
    return { text: reply(db, turn, true, jobs), done: true };
  }
  if (!ticket.ack && jobs.some(j => j.state === 'waiting')) {
    return { text: reply(db, turn, false, jobs), ticket: { ...ticket, ack: true } };
  }
  if (
    !ticket.nudged &&
    jobs.some(
      j =>
        ['running', 'checking'].includes(j.state) &&
        db.get(
          "SELECT 1 FROM events WHERE job=? AND state='running' AND ts<=?",
          j.id,
          db.now() - 3 * minutes,
        ),
    )
  ) {
    return {
      text: '你交代的工作还在处理中，结束后会回报。' + checkLater,
      ticket: { ...ticket, nudged: true },
    };
  }
}
export function privateReplies(current) {
  return {
    async direct(data, signal) {
      const app = current();
      let ticket;
      const text = await inbound(app, data, signal, (link, turn, ack) => {
        if (link.returns) {
          const ts = app.db.get(
            'SELECT ts FROM private_requests WHERE event=? AND turn=?',
            data.event,
            turn,
          )?.ts;
          ticket = {
            turn,
            event: data.event,
            id: link.id,
            peer: link.peer,
            lease: link.returns,
            until: ts + 120 * minutes,
            ack,
          };
        }
      });
      return { text, ticket: returnAllowed(app, ticket) ? ticket : undefined };
    },
    async nextReply(ticket, signal) {
      // One cancellable local waiter per opted-in request. No provider polling.
      for (;;) {
        signal?.throwIfAborted();
        const result = deliveryStatus(current(), ticket);
        if (result !== undefined) return result;
        await delay(3000, null, { signal });
      }
    },
    canReply: ticket => returnAllowed(current(), ticket),
  };
}
