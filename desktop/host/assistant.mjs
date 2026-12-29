import { resetTools, selectTools, toolChoice } from './tools.mjs';
import { periodText } from './schedule.mjs';
import { newProfile } from './onboarding.mjs';
import { progress } from './state.mjs';
import { operationStatus, resumeInfo } from './operation.mjs';
import { webInputs } from '../shared/web-policy.mjs';
import { runtime } from './runtime.mjs';
import { checkpoints } from './checkpoints.mjs';
import { upkeep } from './upkeep.mjs';
import {
  projectRevision,
  canFileDelivery,
  projectRules,
  projects,
  connected,
  setAdditional,
  editLine,
  listLines,
  catalog,
} from './worklines.mjs';
import {
  canHandoff,
  handoffScope,
  sameHandoff,
  pauseWork,
  repeatAssignment,
  settleHandoff,
  offerOperation,
  wakeReady,
  redirect,
  blockedState,
  setLine,
} from './coordinator.mjs';
import { modelSettings, profileId } from './models.mjs';
// Only the local desktop can authorize an operation on an existing ZCode task.
import {
  desktopAction,
  confirmSession,
  pollSessions,
  endBrowser,
  canReconnect,
  reconnect,
} from './sessions.mjs';
import { petScales, poses, scheduled } from '../shared/labels.mjs';
import { basename } from 'node:path';
import { ensure, safeError, text, InputError } from '../shared/spec.mjs';
import { quiet, address } from '../shared/policy.mjs';
import { Store, defaults } from './store.mjs';
import { sensitive } from '../shared/content.mjs';
import { applyFile, projectFolder, verifiedFile, previewFile } from './files.mjs';
import { remoteProject } from '../shared/scope.mjs';
import { remoteInfo, pairing } from './remote.mjs';
import { listSkills } from '../shared/skills.mjs';
import { listAssets, dropAsset, openAsset } from './assets.mjs';
import { admit } from './queue.mjs';
import { follow } from './follow.mjs';
import { submit, recoverTurn, resolveReference, confirmChange, route } from './turns.mjs';
import { execute } from './execute.mjs';
import { BrowserDesk } from './browser-desk.mjs';
import { Previews } from './previews.mjs';

const active = new Set(['running', 'routing', 'checking']);

const fileAction = new Set(['openFile', 'reveal', 'apply', 'preview', 'export']);
const view = job => ({
  id: job.id,
  space: job.space,
  title: job.title,
  kind: job.kind,
  state:
    job.kind === 'session' && job.state === 'scheduled'
      ? job.payload.blocked
        ? 'attention'
        : 'running'
      : job.state,
  session: job.kind === 'session' ? job.payload.link : undefined,
  successor: job.payload.successor,
  canFile: canFileDelivery(job),
  recoverDraft: job.kind === 'turn' && !!job.payload.attachment && !job.payload.provider,
  canReconnect: canReconnect(job),
  handoffScope: handoffScope(job),
  tracking: job.kind === 'session' && job.state === 'scheduled',
  canInterrupt: !!(
    job.kind === 'session' &&
    job.state === 'scheduled' &&
    job.payload.activeExecution &&
    !job.payload.blocked
  ),
  nativePrompt:
    job.kind === 'session' &&
    job.state === 'scheduled' &&
    job.payload.blocked &&
    job.payload.promptStamp &&
    !job.payload.answered
      ? job.payload.promptKind
      : undefined,
  rev: job.rev,
  ts: job.ts,
  updated: job.updated,
  note: job.note,
  line: job.payload.line,
  origin: job.payload.origin,
  obstacle: job.payload.obstacle,
  question: job.kind === 'assignment' && job.state === 'attention' ? job.payload.question : undefined,
  verify: job.payload.verify,
  operation:
    job.kind === 'computer' && ['stopped', 'interrupted', 'failed', 'attention'].includes(job.state)
      ? operationStatus(job.payload)
      : undefined,
  resumeInfo: job.state === 'waiting' && job.kind === 'computer' ? resumeInfo(job.payload) : undefined,
  draftCount: job.kind === 'assignment' ? job.payload.checkpoint?.files?.length : undefined,
  canRecheck:
    job.kind === 'assignment' &&
    !!job.payload.reviewInput &&
    ['attention', 'interrupted'].includes(job.state),
  model: job.payload.workerModel,
  effort: job.payload.workerEffort,
  at: job.payload.at,
  repeat: job.payload.repeat,
  period: job.payload.repeat ? periodText(job.payload) : undefined,
  runs: job.payload.runCount,
  file: job.payload.file,
  hasProject: !!job.payload.root,
  instructions: job.kind === 'session' && job.state === 'waiting' ? job.payload.instructions : undefined,
  approval: job.state === 'waiting' ? job.payload.disclosure : undefined,
  web:
    job.state === 'waiting' &&
    job.payload.url &&
    (job.kind === 'browse' || (job.kind === 'computer' && job.payload.target === 'browser'))
      ? {
          url: job.payload.url,
          pages: job.payload.pages,
          goal: job.payload.goal,
          terms:
            job.kind === 'computer'
              ? webInputs(job.payload.goal)
                  .filter(i => i.kind === 'siteSearch')
                  .map(i => i.label)
              : [],
        }
      : undefined,
  format: job.payload.format,
  ongoing: job.payload.ongoing,
  explain: job.payload.explain,
  target:
    job.state === 'waiting'
      ? [
          job.payload.url,
          job.payload.goal ||
            job.payload.question ||
            job.payload.prompt ||
            job.payload.content ||
            job.payload.file,
        ]
          .filter(Boolean)
          .join('\n')
      : undefined,
});
const viewFile = f => {
  const m = JSON.parse(f.meta);
  return {
    id: f.id,
    space: f.space,
    job: f.job,
    line: f.line,
    title: f.title,
    size: f.size,
    ts: f.ts,
    applied: !!m.applied,
    canApply: !!(m.project && !remoteProject(m.project) && m.changed && !m.applied),
    format: m.format,
    imported: !!m.imported,
    snippet: m.preview?.slice(0, 720),
  };
};

export class Assistant {
  previews = new Previews();
  browserDesk = new BrowserDesk(this.previews, () => this.signal());
  constructor({ dir, legacy, luna, worker, device, now = Date.now, update = () => {}, notify = () => {} }) {
    this.db = new Store(dir, { legacy, now });
    this.runtime = runtime(this.db);
    this.luna = luna;
    this.luna.model = this.db.settings().assistantModel;
    this.luna.effort = this.db.settings().assistantEffort;
    this.worker = worker;
    this.device = device;
    this.now = now;
    this.startedAt = now();
    this.update = update;
    this.notify = notify;
    this.inflight = new Map();
    this.uploads = new Map();
    this.ticking = false;
    this.closed = false;
    this.compacting = new Set();
    this.pending = new Set();
    this.references = new Map();
    this.nextWatch = 0;
  }
  start() {
    this.timer = setInterval(() => this.kick(), 2000);
    this.timer.unref?.();
    this.kick();
  }
  run(promise) {
    this.pending.add(promise);
    promise.finally(() => this.pending.delete(promise)).catch(() => {});
  }
  kick() {
    if (!this.closed)
      this.run(
        this.tick().catch(e => {
          this.warning = safeError(e);
          this.signal();
        }),
      );
  }
  signal() {
    if (!this.closed) this.update();
  }
  async close() {
    this.closed = true;
    clearInterval(this.timer);
    for (const c of this.inflight.values()) c.abort();
    await Promise.allSettled(this.pending);
    if (this.maintenance) await Promise.allSettled([this.maintenance]);
    await this.browserDesk.clear();
    this.db.close();
  }
  alert(job) {
    const s = this.db.settings();
    this.signal();
    if (job?.payload.intermediate && this.db.job(job.id).state === 'done') return;
    if (!this.closed && s.notify && !quiet(s, this.now())) this.notify(job?.space, job?.id);
  }
  snapshot(id, count = 90, mini = false, cursor, fileCount, pastCount) {
    const db = this.db;
    const space = db.thread(id || db.pref('current'));
    const { messages, ...paging } = mini ? { messages: [] } : db.page(space.id, count, cursor);
    const notices = mini ? db.inbox() : [];
    const jobs = db.pageJobs(space.id, mini ? notices : messages, pastCount, mini).map(view);
    const control = mini
      ? this.control?.snapshot(true)
      : this.control?.job.space === space.id
        ? this.control.snapshot()
        : undefined;
    if (control?.paused) for (const job of jobs) if (job.id === control.id) job.livePaused = true;
    const typing = db.all(
      "SELECT id,space,state,rev FROM jobs WHERE kind='turn' AND state IN ('queued','routing') ORDER BY ts",
    );
    const reference = this.references.get(space.id);
    if (reference && reference.epoch !== db.epoch(space.id)) this.references.delete(space.id);
    const settings = db.settings();
    if (mini) {
      // Neither PET needs project paths, summaries, approvals, memory,
      // full model preferences or the history behind each event.
      const { theme, pose, petScale, petQuiet, petInertia, petMotion, petRoam, pause, proactive } = settings;
      return {
        space: { id: space.id, title: space.title },
        settings: { theme, pose, petScale, petQuiet, petInertia, petMotion, petRoam, pause, proactive },
        control,
        typing,
        notices,
        unread: db.get('SELECT count(*) AS n FROM unread').n,
        reference: this.references.get(space.id),
        jobs: jobs.map(
          ({ id, space, kind, title, state, at, period, note, obstacle, tracking, livePaused }) => ({
            id,
            space,
            kind,
            title,
            state,
            at,
            period,
            note: note?.slice(0, 150),
            obstacle: !!obstacle,
            tracking,
            livePaused,
          }),
        ),
      };
    }
    const spaces = db.all(
      'SELECT id,title,(SELECT count(*) FROM unread u WHERE u.space=spaces.id) AS unread,(SELECT min(n) FROM unread u WHERE u.space=spaces.id) AS firstUnread FROM spaces ORDER BY created',
    );
    return {
      space: { ...space, root: space.root ? basename(space.root) : '' },
      welcome: !messages.length && newProfile(db),
      uploads: listAssets(db, space.id),
      spaces,
      projectRevision: projectRevision(db, space.id),
      projects: projects(db, space.id).map((root, i) => ({
        index: i + 1,
        name: basename(root),
        remote: remoteProject(root),
      })),
      lines: listLines(db, space.id).map(l => ({
        ...l,
        context: l.context?.slice(0, 2400),
        long: l.context?.length > 2400,
      })),
      pinned: db.pref('pin:' + space.id),
      tools: toolChoice(db, space.id),
      desk: control ? undefined : this.browserDesk.view(space.id),
      remote: remoteInfo(db, space.id),
      messages,
      paging,
      files: db.pageFiles(space.id, messages, fileCount).map(viewFile),
      typing,
      control,
      preview: this.previews.current(space.id, control),
      jobs,
      settings,
      permission: this.runtime.mode(),
      home: db.pref('bunny.root'),
      memories: db.memories(space.id),
      upkeep: { running: !!this.upkeep, last: db.pref('upkeep.status') },
      reference: this.references.get(space.id),
      notices,
      unread: spaces.reduce((n, s) => n + s.unread, 0),
      modelPresetId: profileId(settings),
      modelReady: this.luna.ready,
      warning: this.warning || (db.pref('migrationWarning') ? '旧版记录未能全部导入，原文件已保留。' : ''),
    };
  }
  detail(id) {
    const db = this.db,
      job = db.job(id),
      p = job.payload;
    return {
      ...view(job),
      observation:
        this.control?.job.id === id && this.control.job.space === db.pref('current')
          ? this.control.observation
          : undefined,
      livePaused: this.control?.job.id === id && this.control.snapshot()?.paused,
      goal: [p.url, p.prompt || p.question || p.content || p.goal || p.file].filter(Boolean).join('\n'),
      attempts: p.attempts,
      build: p.build,
      scheduledRun: p.scheduledRun,
      buildTrigger: p.buildTrigger,
      depends: p.depends?.map(id => view(db.job(id))),
      predecessor: p.predecessor || p.continueSession || p.following || p.previous,
      project: remoteProject(p.root) ? '远程项目 · ' + basename(p.root) : p.root,
      reads: p.reads?.map(s => s.file),
      unverifiedReport: p.unverifiedReport,
      changes: p.changes,
      history: db.all('SELECT state,label,ts FROM events WHERE job=? ORDER BY n', id),
      receipts:
        job.kind === 'computer'
          ? (p.operation?.receipts ??
            JSON.parse(db.get('SELECT extra FROM messages WHERE job=?', id)?.extra || '{}').receipts)
          : undefined,
      files: db.all('SELECT * FROM files WHERE job=?', id).map(viewFile),
      checks: [...(p.initialChecks || []).map(c => ({ ...c, initial: true })), ...(p.checks || [])],
      results: [...(p.initialChecks || []).map((_, i) => p.initialResults?.[i]), ...(p.results || [])],
      review: p.review,
      use: p.use,
    };
  }
  settings(changes) {
    const s = this.db.settings();
    for (const [name, value] of Object.entries(changes)) {
      ensure(Object.hasOwn(defaults, name) && typeof defaults[name] === typeof value, '设置项无效。');
      if (name === 'instructions')
        ensure(value.length <= 1400 && !sensitive(value), '偏好仅可填写 1400 字以内的普通文字。');
      if (name === 'theme') ensure(['dark', 'light', 'system'].includes(value), '主题无效。');
      if (name === 'petScale') ensure(Object.hasOwn(petScales, value), '桌面形象大小无效。');
      if (name === 'pose') ensure(Object.hasOwn(poses, value), '形象无效。');
      if (name === 'watchInterval') ensure([5, 15, 30, 60].includes(value), '间隔无效。');
      if (name === 'quietStart' || name === 'quietEnd')
        ensure(!value || /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(value), '时间无效。');
      s[name] = value;
    }
    ensure(
      !!s.quietStart === !!s.quietEnd && (!s.quietStart || s.quietStart !== s.quietEnd),
      '请填写不同的起止时间。',
    );
    if (changes.desktopPet) s.mini = false;
    if (changes.mini) s.desktopPet = false;
    modelSettings(s);
    this.luna.model = s.assistantModel;
    this.luna.effort = s.assistantEffort;
    if (changes.memory === false) this.db.boundary('');
    else if (changes.retainAttachments === false) this.db.advanceEpoch('');
    if (changes.workerHistory === false) {
      this.db.run('DELETE FROM worker_history');
      this.db.advanceEpoch('', 'memoryVersion');
    }
    if (
      changes.memory === false ||
      changes.daily === false ||
      changes.proactive === false ||
      changes.pause === true
    )
      this.upkeep?.abort();
    this.db.pref('settings', s);
  }
  setProject(space, root, index = 1, append = false) {
    const db = this.db;
    let roots = projects(db, space.id);
    if (root && roots.includes(root)) return;
    if (root && !append && roots.length) {
      this.setProject(space, null, 1);
      roots = projects(db, space.id);
    }
    if (!root) ensure(Number.isSafeInteger(index) && roots[index - 1], '项目已变化，请重新选择。');
    const removed = root ? null : roots[index - 1];
    const next = root ? [...roots, root] : roots.filter(r => r !== removed);
    db.tx(() => {
      if (removed) {
        for (const j of db.jobs(
          "space=? AND state IN ('running','checking','scheduled','paused','queued','waiting','blocked')",
          space.id,
        ))
          if (j.kind !== 'turn' && j.payload.root === removed) this.stop(j);
        // Retain explicit scope when a project is disconnected. A previously
        // selected matter must not silently gain access to a different project.
        db.run(
          'UPDATE worklines SET rev=rev+1 WHERE space=? AND EXISTS(SELECT 1 FROM json_each(worklines.projects) WHERE value=?)',
          space.id,
          removed,
        );
        this.references.delete(space.id);
        db.boundary(space.id);
      }
      db.run('UPDATE spaces SET root=? WHERE id=?', next[0] || null, space.id);
      setAdditional(db, space.id, next.slice(1));
      db.say(
        space.id,
        'system',
        root
          ? '已关联 ' + basename(root) + '，项目任务将在副本里工作。'
          : '已断开 ' + basename(removed) + '，停止对应的后台工作。',
      );
    });
  }
  async act(a) {
    ensure(!this.closed && a && typeof a.action === 'string', '请求无效。');
    ensure(!this.maintenance, '正在处理本机备份，请稍候。');
    if (a.action === 'checkpoints') {
      if (a.op === 'list') return checkpoints(this, a);
      if (['reset', 'restore'].includes(a.op)) await this.browserDesk.clear();
      this.maintenance = checkpoints(this, a);
      try {
        return await this.maintenance;
      } finally {
        this.maintenance = null;
      }
    }
    if (a.action === 'frame')
      return this.previews.pull(a, () => {
        if (this.closed || this.db.pref('current') !== a.space) return;
        const active = this.control?.job.space === a.space ? this.control.snapshot() : undefined;
        return this.previews.current(a.space, active);
      });
    const db = this.db,
      space = db.thread(a.space || db.pref('current'));
    let value;
    switch (a.action) {
      case 'localWeb':
      case 'desk': {
        const current = () =>
          !this.closed && !this.maintenance && db.pref('current') === a.space && !this.control;
        ensure(current(), '当前页面正在操作或对话已切换。');
        try {
          if (a.action === 'localWeb') {
            const request = { windowId: a.windowId, mobile: toolChoice(db, space.id).mobile };
            return await this.browserDesk.openLocal(
              space.id,
              signal => this.device.browserContext.local(request, signal),
              current,
            );
          }
          return await this.browserDesk.control(a);
        } finally {
          this.signal();
        }
      }
      case 'tools':
        selectTools(db, space.id, a);
        break;
      case 'sessions':
        return desktopAction(this, space, a);
      case 'recoverTurn':
        return recoverTurn(this, space, a);
      case 'sentFile':
        return openAsset(db, space.id, a.id);
      case 'dropAsset':
        ensure(a.confirm === true && db.pref('current') === space.id, '请在当前对话确认移除附件。');
        dropAsset(db, space.id, a.id);
        break;
      case 'snapshot':
        return this.snapshot(a.space, a.count, false, a.cursor, a.fileCount, a.pastCount);
      case 'find': {
        const q = text(a.query, 120, '搜索词').toLowerCase();
        const found = db.all(
          'SELECT m.n,s.title,s.id,m.body FROM messages m JOIN spaces s ON s.id=m.space WHERE instr(lower(m.body),?)>0 ORDER BY m.n DESC LIMIT 50',
          q,
        );
        return [
          ...db.all('SELECT id,title FROM spaces WHERE instr(lower(title),?)>0 LIMIT 20', q),
          ...found.map(({ body, ...m }) => {
            const i = Math.max(0, body.toLowerCase().indexOf(q) - 10);
            return {
              ...m,
              preview: body.slice(i, i + 90),
            };
          }),
        ];
      }
      case 'seen':
        if (space.id !== db.pref('current') || !this.runtime.reading()) return false;
        if (!db.markRead(space.id, a.seen)) return false;
        this.signal();
        return true;
      case 'react':
        db.react(space.id, a.n, a.emoji);
        break;
      case 'detail':
        return this.detail(a.id);
      case 'reference': {
        if (!a.job && !a.message) {
          this.references.delete(space.id);
          break;
        }
        const ref = resolveReference(this, space, a);
        this.references.set(space.id, { ...ref, epoch: db.epoch(space.id) });
        db.pref('current', space.id);
        break;
      }
      case 'settings':
        this.settings(a.values);
        break;
      case 'modelPreset':
        await this.runtime.setPreset(a.id);
        this.luna.model = db.settings().assistantModel;
        this.luna.effort = db.settings().assistantEffort;
        break;
      case 'usage':
        return db.all('SELECT * FROM model_usage WHERE day>=? ORDER BY day DESC,role,model', db.day(-29));
      case 'collectNotes':
        ensure(a.confirm === true && Number.isInteger(a.windowId), '请在本机确认整理范围。');
        return upkeep(this, { manual: true, space: space.id });
      case 'cancelNotes':
        this.upkeep?.abort();
        return;
      case 'recaps':
        return db
          .all(
            'SELECT r.id,r.ts,r.sources,w.name FROM recaps r LEFT JOIN worklines w ON w.id=r.line WHERE r.space=? ORDER BY r.id DESC LIMIT 100',
            space.id,
          )
          .map(r => ({ ...r, sources: JSON.parse(r.sources) }));
      case 'permission':
        await this.runtime.setMode(a.mode);
        break;
      case 'home':
        db.pref('current', await this.runtime.home());
        break;
      case 'pairing':
        db.tx(() => pairing(this, space.id, a));
        break;
      case 'create':
        value = db.space(a.title);
        db.pref('current', value);
        break;
      case 'switch':
        db.thread(a.id);
        db.pref('current', a.id);
        break;
      case 'rename':
        db.run('UPDATE spaces SET title=? WHERE id=?', text(a.title, 60, '对话名称'), space.id);
        break;
      case 'reset':
        await this.browserDesk.close(space.id);
        db.tx(() => {
          db.boundary(space.id);
          db.pref('pin:' + space.id, '');
          resetTools(db, space.id);
          db.say(space.id, 'system', '新一段对话已开始。已保存的记忆仍可使用。');
        });
        this.references.delete(space.id);
        break;
      case 'lines':
        return (await catalog(db, space.id).list()).map(r => ({
          ...r,
          projects: r.projects.map(path => basename(path)),
        }));
      case 'lineDetail': {
        const line = await catalog(db, space.id).get(a.id);
        return {
          name: line.space.name,
          context: line.context.summary,
          versions: db.all(
            'SELECT rev,ts,length(context) AS size FROM brief_history WHERE line=? ORDER BY rev DESC',
            a.id,
          ),
          sessions: line.sessions,
          progress: progress(db, space.id, a.id),
          files: db
            .all(
              "SELECT f.* FROM files f JOIN jobs j ON f.job=j.id WHERE j.space=? AND json_extract(j.payload,'$.line')=? ORDER BY f.ts DESC",
              space.id,
              a.id,
            )
            .map(viewFile),
        };
      }
      case 'briefVersion': {
        const old = db.get(
          'SELECT h.context FROM brief_history h JOIN worklines w ON h.line=w.id WHERE w.space=? AND h.line=? AND h.rev=?',
          space.id,
          a.id,
          a.version,
        );
        ensure(old, '没有找到这个版本。');
        return old.context;
      }
      case 'projectRules':
        return projectRules(db, space.id, a.index, a.projectRevision);
      case 'moveDelivery':
      case 'restoreBrief':
      case 'saveLine':
      case 'archiveLine':
      case 'pin':
        value = await editLine(db, space.id, a);
        if (a.action === 'saveLine' && a.id) {
          db.tx(() => {
            for (const current of db.jobs(
              "space=? AND json_extract(payload,'$.line')=? AND state IN ('blocked','queued','waiting','running','checking','scheduled','paused')",
              space.id,
              a.id,
            )) {
              if (!connected(db, current.space, current.payload.root, a.id))
                this.stop(current, '已从事项中移走该项目，停止后续工作。');
            }
          });
        }
        break;
      case 'commands':
      case 'skills': {
        const active = listLines(db, space.id).find(x => x.id === db.pref('pin:' + space.id));
        const roots = projects(db, space.id).filter(
          (_, i) => !active?.projects.length || active.projects.includes(i + 1),
        );
        if (a.action === 'commands') return this.device.skills(a.windowId, { roots, commands: true });
        return listSkills(this.device, a.windowId, roots);
      }
      case 'catalog': {
        const attached = projects(db, space.id);
        const items = await this.device.catalog(a.windowId);
        return items
          .filter(p => !attached.includes(p.root))
          .map(({ id, name, path, remote, online, projectId }) => ({
            id,
            name,
            path,
            remote,
            online,
            projectId,
          }));
      }
      case 'linkProject':
      case 'connect': {
        let root;
        if (a.action === 'linkProject') {
          const items = await this.device.catalog(a.windowId);
          const project = items.find(p => p.id === a.id && p.online);
          ensure(project, '项目已变化，请重新选择。');
          root = project.root;
          if (project.remote) {
            ensure(remoteProject(root), '远程项目无效。');
            this.setProject(db.thread(space.id), root, 1, true);
            break;
          }
        } else root = await this.device.pickFolder(a.startAt);
        if (!root) return;
        const real = await projectFolder(root, db.dir);
        this.setProject(db.thread(space.id), real, 1, a.action === 'linkProject' || a.additional === true);
        break;
      }
      case 'disconnect':
        if (a.projectRevision !== undefined)
          ensure(a.projectRevision === projectRevision(db, space.id), '关联项目已变化，请重新选择。');
        this.setProject(space, null, a.index);
        break;
      case 'attach':
        return this.device.attach(space.id);
      case 'memorize':
        db.memorize(a.personal ? '' : space.id, a.fact);
        break;
      case 'editMemory':
        db.updateMemory(a.id, text(a.fact, 280, '记忆'));
        break;
      case 'forget':
        db.updateMemory(a.id);
        break;
      case 'control': {
        const handle = this.control;
        ensure(
          handle &&
            handle.token === a.token &&
            handle.job.space === space.id &&
            handle.job.id === a.id &&
            a.space === space.id &&
            !handle.closed,
          '本次电脑操作已经结束或已切换。',
        );
        const job = db.job(a.id);
        ensure(
          job.state === 'running' && job.payload.approved === true && job.kind === 'computer',
          '操作已失效。',
        );
        if (a.operation === 'stop') this.stop(job);
        else {
          ensure(
            !['replace', 'allow'].includes(a.operation) || a.confirm === true,
            '请先确认新的操作要求或目标窗口。',
          );
          if (a.operation === 'browse') {
            ensure(db.pref('current') === space.id, '请在当前对话接管网页。');
            value = await handle.control('browse', a.revision, { op: a.op, value: a.value });
          } else await handle.control(a.operation, a.revision, a.goal);
        }
        break;
      }
      case 'send':
        this.upkeep?.abort();
        value = submit(this, space, a);
        break;
      case 'handoff': {
        const job = db.job(a.id);
        ensure(
          canHandoff(job) && job.space === space.id && sameHandoff(job, a.rev, a.scope),
          '任务已变化，请重新核对。',
        );
        const reply = text(a.answer || '', 1600, '补充要求', !job.payload.question);
        const ready = await settleHandoff(this, job, reply);
        value = repeatAssignment(this, ready, reply, { fresh: !job.payload.question || a.fresh === true }).id;
        break;
      }
      case 'stopReply': {
        const job = db.job(a.id);
        ensure(
          job.rev === a.rev &&
            job.kind === 'turn' &&
            job.space === space.id &&
            space.id === db.pref('current') &&
            ['queued', 'routing'].includes(job.state),
          '这条回复已结束或切换。',
        );
        this.stop(job);
        break;
      }
      case 'stop':
      case 'continue':
      case 'approve':
      case 'snooze':
      case 'pause':
      case 'recheck':
      case 'retry':
      case 'dismiss': {
        const job = db.job(a.id);
        ensure(job.rev === a.rev, '这一项已有变化，请刷新后再操作。');
        if (job.kind === 'session') {
          if (a.action === 'approve') confirmSession(this, job, a);
          else if (a.action === 'retry') await reconnect(this, job);
          else if (a.action === 'stop' && ['waiting', 'scheduled'].includes(job.state)) this.stop(job);
          else if (a.action === 'dismiss' && ['interrupted', 'attention'].includes(job.state))
            db.change(job, 'archived', '已查看。');
          else throw new InputError('请从原生任务详情发起新的操作。');
          break;
        }
        if (a.action === 'recheck') {
          ensure(
            a.confirm === true &&
              view(job).canRecheck &&
              connected(db, job.space, job.payload.root, job.payload.line),
            '当前无法单独复核，请重新打开工作详情。',
          );
          db.change(job, 'queued', '将重新核对原有文件，不会再次执行任务。', {
            ...job.payload,
            approved: true,
            reviewOnly: true,
          });
        } else if (job.kind === 'assignment' && a.action === 'pause') {
          pauseWork(this, job);
        } else if (job.kind === 'assignment' && (a.action === 'continue' || a.action === 'retry')) {
          ensure(
            a.action === 'continue'
              ? job.state === 'paused'
              : ['interrupted', 'failed', 'stopped', 'attention'].includes(job.state),
            '该工作当前不能继续。',
          );
          value = repeatAssignment(this, job).id;
        } else if (a.action === 'dismiss') {
          ensure(['attention', 'interrupted'].includes(job.state), '此项已处理。');
          db.change(job, 'archived', '已查看并归档，保留交付和原始记录。');
        } else if (a.action === 'stop') this.stop(job);
        else if (a.action === 'retry') {
          ensure(
            (['failed', 'interrupted', 'stopped'].includes(job.state) ||
              (job.state === 'attention' && ['computer', 'browse', 'compose'].includes(job.kind))) &&
              job.kind !== 'legacy',
            '这项工作无法重试。',
          );
          if (job.kind === 'computer' && operationStatus(job.payload)) {
            value = db.tx(() => {
              const again = offerOperation(this, job);
              setLine(
                db,
                again,
                db.say(job.space, 'assistant', again.note, again.id, {
                  reference: { job: job.id, title: job.title },
                  noMemory: true,
                }),
              );
              return again.id;
            });
          } else if (job.kind === 'turn') {
            const m = db.get('SELECT body FROM messages WHERE n=?', job.payload.n);
            ensure(m && !job.payload.attachment, '请重新添加附件后发送。');
            value = submit(
              this,
              db.thread(job.space),
              { goal: m.body, reference: job.payload.reference, windowId: a.windowId },
              job.payload.provider,
            );
          } else {
            const payload = { ...job.payload };
            ensure(connected(db, job.space, payload.root, payload.line), '项目已变更，请重新描述任务。');
            delete payload.results;
            delete payload.review;
            const confirm =
              payload.needsApproval ||
              payload.approved ||
              this.runtime.asks() ||
              ['manage', 'forget', 'browse', 'schedule', 'search', 'link', 'digest'].includes(job.kind) ||
              (job.kind === 'watch' && payload.explain);
            delete payload.approved;
            if (confirm) payload.needsApproval = true;
            delete payload.obstacle;
            const state = blockedState(payload);
            const note =
              state === 'blocked'
                ? '正在等前序工作'
                : confirm
                  ? payload.approval || '请重新确认本次操作。'
                  : '已安排重试。';
            value = db.tx(() => {
              const again = db.create(job.space, job.kind, job.title, state, payload, note);
              setLine(
                db,
                again,
                db.say(job.space, 'assistant', note, again.id, {
                  private: job.kind === 'forget',
                  reference: { job: job.id, title: job.title },
                }),
              );
              redirect(db, job, again);
              return again.id;
            });
          }
        } else if (a.action === 'approve') {
          ensure(job.state === 'waiting', '这一步已处理。');
          ensure(connected(db, job.space, job.payload.root, job.payload.line), '项目已变更。');
          if (['reminder', 'schedule', 'routine'].includes(job.kind))
            ensure(job.payload.at > this.now(), '预定时间已过，请重新指定。');
          if (['manage', 'forget'].includes(job.kind)) {
            await confirmChange(this, job);
            break;
          }
          db.change(job, 'queued', '已经确认，准备执行', { ...job.payload, approved: true });
        } else if (a.action === 'snooze') {
          ensure(job.kind === 'reminder' && ['done', 'scheduled'].includes(job.state), '提醒已变化。');
          const later = db.create(
            job.space,
            'reminder',
            job.title,
            'scheduled',
            { repeat: 'once', at: this.now() + 900000 },
            '15 分钟后提醒',
          );
          db.say(job.space, 'assistant', '15 分钟后再提醒你。', later.id);
          if (job.state === 'scheduled' && job.payload.repeat === 'once') this.stop(job);
        } else {
          ensure(scheduled(job), '当前不能暂停或继续该项。');
          db.change(
            job,
            a.action === 'pause' ? 'paused' : 'scheduled',
            a.action === 'pause' ? '已暂停' : '继续跟进',
          );
        }
        break;
      }
      case 'link': {
        const m = db.get('SELECT extra FROM messages WHERE n=? AND space=?', a.n, space.id);
        const item = m && JSON.parse(m.extra).links?.[a.index];
        ensure(item?.url, '来源链接已失效。');
        await this.device.openWeb(address(item.url));
        return;
      }
      default: {
        ensure(fileAction.has(a.action), '未知操作。');
        const f = db.get('SELECT * FROM files WHERE id=?', a.id);
        ensure(f, '没有找到这个文件。');
        if (a.action === 'preview') return { ...viewFile(f), ...(await previewFile(f)) };
        if (a.action === 'apply') {
          ensure(a.confirm === true && !this.applying, '请先确认本次写回。');
          this.applying = true;
          try {
            const root = JSON.parse(f.meta).project;
            ensure(connected(db, f.space, root), '项目已断开，请先重新关联。');
            const meta = await applyFile(db.dir, f, root);
            db.tx(() => {
              db.run('UPDATE files SET meta=? WHERE id=?', JSON.stringify(meta), f.id);
              db.say(
                f.space,
                'assistant',
                '已写回并核对 ' + meta.relative + '。' + (meta.backup ? '原版已单独备份。' : ''),
              );
            });
          } finally {
            this.applying = false;
          }
        } else {
          const content = await verifiedFile(f);
          if (a.action === 'export') return this.device.exportFile(f, content);
          if (a.action === 'reveal') return this.device.reveal(f.path);
          return this.device.openFile(f.path);
        }
      }
    }
    this.signal();
    this.kick();
    return value;
  }
  stop(job, reason = '已停止。已交付的文件会保留。') {
    if (job.kind === 'session') {
      ensure(job.state === 'scheduled' || job.state === 'waiting', '请先等待 ZCode 的接收回执。');
      endBrowser(this, job);
      if (job.state === 'scheduled' && job.payload.command)
        job = { ...job, payload: { ...job.payload, detached: true } };
      reason =
        job.state === 'scheduled' ? '已结束这条跟进，原生任务未停止。' : '已取消，没有向 ZCode 发送指令。';
    }
    ensure(
      ['blocked', 'queued', 'waiting', 'running', 'routing', 'checking', 'scheduled', 'paused'].includes(
        job.state,
      ),
      '当前任务已经结束。',
    );
    if (job.kind === 'computer' && this.control?.job.id === job.id) {
      const { count, executing } = this.control.snapshot() || {};
      reason =
        '已停止，不会自动继续。已核实 ' +
        (count || 0) +
        ' 步。' +
        (executing ? '最后发出的操作可能已经生效，请核对窗口。' : '');
    }
    this.db.finish(job, 'stopped', reason);
    this.uploads.delete(job.id);
    this.inflight.get(job.id)?.abort();
  }
  launch(job) {
    const controller = new AbortController();
    this.inflight.set(job.id, controller);
    controller.job = job;
    const run = job.kind === 'turn' ? route : execute;
    const start = () => run(this, job, controller.signal);
    controller.settled = (this.luna.forJob ? this.luna.forJob(start) : start())
      .catch(e => {
        if (this.closed || controller.signal.aborted) return;
        const j = this.db.job(job.id);
        if (!active.has(j.state)) return;
        const count = j.kind === 'assignment' && j.payload.checkpoint?.files?.length;
        const msg = safeError(e) + (count ? ' 已保留 ' + count + ' 份草稿，确认后可继续。' : '');
        this.db.finish(j, 'failed', msg);
        this.alert(j);
      })
      .finally(() => {
        this.uploads.delete(job.id);
        this.inflight.delete(job.id);
        this.signal();
        this.kick();
      });
    this.run(controller.settled);
  }
  async tick() {
    if (this.closed || this.maintenance) return;
    if (this.ticking) {
      this.again = true;
      return;
    }
    this.ticking = true;
    try {
      const db = this.db,
        s = db.settings();
      wakeReady(this);
      pollSessions(this);
      if (!this.inflight.size && s.memory) db.tidyMemory?.();
      const ready = db.jobs("state='queued'");
      const running = [...this.inflight.values()].map(c => c.job).filter(Boolean);
      const accepted = await admit(ready, running, s.pause, s.parallel);
      if (this.closed) return;
      for (const j of accepted) {
        const front = j.kind === 'turn';
        if (db.job(j.id).rev !== j.rev || (!front && db.settings().pause)) continue;
        // An empty journal distinguishes a new task with no dispatched
        // actions from an interrupted pre-journal version.
        const payload =
          j.kind === 'computer' && !j.payload.operation
            ? { ...j.payload, operation: { receipts: [] } }
            : j.payload;
        const job = db.change(
          j,
          front ? 'routing' : 'running',
          front ? '正在理解你的消息' : '已经开始处理',
          payload,
        );
        this.launch(job);
      }
      if (accepted.length) this.signal();
      if (s.daily && !ready.length) upkeep(this);
      if (!s.pause && s.proactive && this.now() >= this.nextWatch) {
        this.nextWatch = this.now() + 2000;
        // Keep the scan in pending for shutdown, but release the admission
        // lock in finally before waiting for file or remote I/O.
        return follow(this);
      }
    } finally {
      this.ticking = false;
      if (this.again) {
        this.again = false;
        this.kick();
      }
    }
  }
}
