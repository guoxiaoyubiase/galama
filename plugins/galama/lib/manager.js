import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { Ledger, busy, counts, newTopic, reviewable, emptyBrain, emptyWriter } from './ledger.js';
import { activity, addReminder, advanceActivity, markActivity, preferences } from './activity.js';
import { Computer, writerPrompt, writerReply } from './computer.js';
import { answerFor, observe, resume, send, projectsFor, projectKey } from './sessions.js';
import { ensure, planPrompt, planReply, safeError, taskSpec, text, workerReply, workPrompt } from './spec.js';
import { verifyDelivery } from './review.js';
import { poses } from './portraits.js';

function visible(job) {
  const { id, title, topic, status, note, updated, created, round, version, projectTitle, files,
    autoRepair, repairUsed, results, checks } = job;
  return {
    id, title, topic, status, note, updated, created, round, version, projectTitle, files,
    autoRepair, repairUsed, total: checks?.length || 0, passed: results?.filter(r => r.passed).length || 0,
    canOpen: !!job.session, canStop: !!job.execution && ['running', 'attention'].includes(status),
    workspace: files?.length ? job.session?.workspacePath : undefined,
  };
}

export class Manager {
  constructor(ctx, { native, now = Date.now } = {}) {
    this.ctx = ctx;
    this.host = ctx.sessions;
    this.ledger = new Ledger(ctx.extension.dataPath);
    this.now = now;
    this.computer = new Computer(ctx.extension.dataPath, () => this.publish(), native, now);
    this.projects = [];
    this.models = [];
    this.access = 'checking';
    this.warning = '';
    this.lastBadge = null;
    this.pending = Promise.resolve();
    this.closed = false;
  }

  transition(job, status, note = '') {
    if (status !== job.status && !['brain', 'writer'].includes(job.id)) {
      const entry = { status, note, round: job.round, at: this.now() };
      job.history = [...(job.history || []), entry].slice(-48);
    }
    Object.assign(job, { status, note, updated: this.now(), version: randomUUID() });
  }

  append(topic, role, body, task) {
    topic.messages.push({ role, body, at: this.now(), task });
    topic.messages = topic.messages.slice(-32);
  }

  draft(topic, spec) {
    const job = { ...spec, id: randomUUID(), topic: topic.id, created: this.now(), round: 0 };
    this.transition(job, 'draft');
    return job;
  }

  get state() { return this.ledger.state; }

  serial(fn) {
    const next = this.pending.then(async () => {
      ensure(!this.closed, '插件正在关闭');
      if (this.ledger.failure) throw this.ledger.failure;
      return fn();
    });
    this.pending = next.catch(() => {});
    return next;
  }

  async init() {
    await this.ledger.load();
    this.cold = new Set([this.state.brain, this.state.writer, ...this.state.tasks]
      .filter(job => busy(job) && job.operation).map(job => job.requestId));
    this.publish();
    await this.syncMonitor();
  }

  publish() {
    if (this.closed) return;
    this.ledger.stamp = randomUUID();
    this.onUpdate?.();
    const badge = activity(this.state, this.access, this.now(), this.computer).active.length || null;
    if (badge !== this.lastBadge) {
      try { this.ctx.slots.update('home', { badge }); this.lastBadge = badge; }
      catch { /* The window is reconnecting. */ }
    }
  }

  async syncMonitor() {
    try {
      await this.ledger.publishMonitor(this.access, this.computer);
      if (this.monitorError) { this.monitorError = false; this.publish(); }
    } catch {
      this.monitorError = true;
      this.publish();
    }
  }

  async save() {
    await this.ledger.commit();
    this.publish();
    if (this.state.settings.monitor) await this.syncMonitor();
  }

  async openPanelRequest() {
    if (!this.state.settings.monitor || this.closed) return;
    try {
      const tab = await this.ledger.panelRequest();
      if (!tab) return;
      this.focus = { tab, token: randomUUID(), until: this.now() + 15000 };
      this.publish();
      await this.syncMonitor();
      await this.ctx.views.open('home');
    } catch {
      this.warning = '暂时无法从悬浮窗打开面板，请在 ZCode 里点击小狐娘。';
      this.publish();
    }
  }

  notify(body) {
    if (!this.state.settings.notify) return;
    // Do not put conversation text, task titles or project names on the lock screen.
    Promise.resolve().then(() => this.ctx.notifications.show({
      title: '小狐娘', body, target: { view: 'home' },
    })).catch(() => {});
  }

  topic(id) {
    const topic = this.state.topics.find(item => item.id === id);
    ensure(topic, '话题不存在，请刷新');
    return topic;
  }

  job(id, allowBrain = false) {
    if (allowBrain && id === 'brain') return this.state.brain;
    if (allowBrain && id === 'writer') return this.state.writer;
    const task = this.state.tasks.find(item => item.id === id);
    ensure(task, '任务不存在，请刷新');
    return task;
  }

  snapshot(input = {}) {
    const state = this.state;
    const topic = state.topics.find(t => t.id === input.topic) || state.topics[0];
    const portrait = this.ledger.portraits.current(state);
    const stamp = this.ledger.stamp + ':' + portrait + ':' + Math.floor(this.now() / 60000);
    if (!this.ledger.failure && input.stamp === stamp && input.topic === topic.id) {
      return { same: true };
    }
    return {
      stamp, portrait, access: this.access,
      warning: this.ledger.failure ? '数据保存失败，派发已停止。请检查磁盘后重启。' :
        this.monitorError ? '悬浮窗状态写入失败，请核对数据目录。' : this.warning,
      topics: state.topics.map(({ id, title }) => ({ id, title })),
      topic, tasks: state.tasks.map(visible), brain: visible(state.brain), counts: counts(state),
      writer: visible(state.writer), computer: this.computer.snapshot(state.documents),
      feed: activity(state, this.access, this.now(), this.computer), focus: this.focus,
      projects: this.projects.map(({ key, title, ref }) => ({ key, title, id: ref.projectId })),
      models: this.models, settings: state.settings,
      monitorPath: state.settings.monitor ? this.ledger.monitor : '',
      launcherPath: this.ctx.extension.path ? join(this.ctx.extension.path, 'galama-monitor.cmd') : '',
    };
  }

  detail(id) {
    const job = this.job(id);
    return { ...visible(job), prompt: job.prompt, checks: job.checks, feedback: job.feedback,
      projectKey: job.projectKey, results: job.results, summary: job.report?.summary,
      model: job.model, history: job.history, workspace: job.session?.workspacePath, previous: job.previous };
  }

  refreshModels() {
    // Jarvis host fixture: this call can wait for the window. Never block activation on it.
    Promise.resolve().then(() => this.ctx.models.list()).then(items => {
      if (this.closed || !Array.isArray(items)) return;
      this.models = items.map(({ id, label, providerName }) => ({ id, label: providerName + ' / ' + label }));
      this.publish();
    }).catch(() => {});
  }

  async refresh() {
    try {
      const reserved = [this.state.brain, this.state.writer].map(job => job.session?.project)
        .filter(Boolean).map(projectKey);
      reserved.push(this.state.plannerProject);
      this.projects = (await projectsFor(this.host)).filter(row => !reserved.includes(row.key));
      this.access = 'ready';
      this.warning = '';
    } catch (e) {
      this.projects = [];
      this.access = e.code === 'not-granted' ? 'denied' : 'offline';
      this.warning = safeError(e);
    }
    this.publish();
  }

  async requestAccess() {
    const result = await this.ctx.grants.request();
    if (!result.granted.includes('sessions.write') && !result.granted.includes('sessions.fullAccess')) {
      this.access = 'denied';
      this.projects = [];
      this.warning = '未获得会话读写权限，仍可编辑本地草稿。';
      this.publish();
    } else {
      await this.refresh();
    }
  }

  async change(input) {
    ensure(input && typeof input === 'object', '请求无效');
    const state = this.state;
    let result = {};
    switch (input.action) {
      case 'grant':
        await this.requestAccess();
        return {};
      case 'refresh':
        this.refreshModels();
        await this.refresh();
        return {};
      case 'nextPortrait': {
        result.portrait = this.ledger.portraits.next(state);
        if (state.settings.portrait !== 'auto') await this.save();
        else {
          this.publish();
          if (state.settings.monitor) await this.syncMonitor();
        }
        return result;
      }
      case 'settings': {
        const { parallel, paused, model, notify, monitor, portrait = state.settings.portrait } = input;
        ensure(portrait === 'auto' || poses.includes(portrait), '形象选项无效');
        ensure([1, 2, 3].includes(parallel) && [paused, notify, monitor].every(v => typeof v === 'boolean'),
          '设置值无效');
        ensure(model === '' || model === state.settings.model || this.models.some(m => m.id === model),
          '模型不可用，请刷新模型列表');
        if (state.settings.portrait !== portrait) this.ledger.portraits.preview = undefined;
        const follow = preferences(input, state.settings);
        state.settings = { parallel, paused, model, notify, monitor, portrait, ...follow };
        break;
      }
      case 'pause':
        ensure(typeof input.paused === 'boolean', '暂停状态无效');
        state.settings.paused = input.paused;
        break;
      case 'topic': {
        const title = text(input.title, 48, '话题名称');
        const memory = text(input.memory ?? '', 2400, '话题备忘', true);
        if (input.id) Object.assign(this.topic(input.id), { title, memory });
        else {
          ensure(state.topics.length < 32, '最多保留 32 个话题');
          const topic = { ...newTopic(title), memory };
          state.topics.push(topic);
          result.topic = topic.id;
        }
        break;
      }
      case 'deleteTopic':
        this.topic(input.id);
        ensure(state.topics.length > 1 && !state.tasks.some(t => t.topic === input.id) &&
          !state.follow.reminders.some(r => r.topic === input.id) && this.computer.topic !== input.id &&
          ![state.brain, state.writer].some(j => busy(j) && j.topic === input.id),
        '只能移除没有任务、提醒和未完成操作的话题，至少保留一个话题');
        state.topics = state.topics.filter(t => t.id !== input.id);
        break;
      case 'remind':
        this.topic(input.topic);
        result.id = addReminder(state, input, this.now());
        break;
      case 'finishReminder':
        ensure(state.follow.reminders.some(r => r.id === input.id), '提醒已失效');
        state.follow.reminders = state.follow.reminders.filter(r => r.id !== input.id);
        break;
      case 'mark':
        markActivity(state, this.access, input, this.now(), this.computer);
        break;
      case 'diagnose':
        ensure(!this.computer.pick, '请先结束控件选取');
        return { framework: await this.computer.native.diagnose() };
      case 'pick': case 'preview': case 'clearComputer': case 'approveComputer': case 'writeDocument': case 'nextStep': {
        const desk = this.computer;
        const topic = this.topic(input.topic);
        ensure(!busy(state.writer), '正在起草，请先等待模型回复或停止本轮');
        desk.match(input);
        if (input.action === 'pick') desk.select(input);
        else if (input.action === 'nextStep') desk.proceed(input);
        else if (input.action === 'preview') {
          const origin = input.edit ? desk.topic : topic.id;
          desk.preview(input);
          desk.topic = origin;
        } else if (input.action === 'clearComputer') desk.reset('本次操作已取消。');
        else if (input.action === 'writeDocument') {
          ensure(this.access === 'ready' && input.model === state.settings.model, '请检查会话授权和当前模型');
          const prompt = writerPrompt(input.kind, input.goal);
          await this.ledger.prepareWorkspace();
          desk.reset();
          // A new, plugin-owned session each time. Do not send task records,
          // existing text, selected controls or window titles to the model.
          state.writer = { ...emptyWriter(), topic: topic.id, kind: input.kind, model: state.settings.model };
          this.writerSource = input.kind === 'workflow' ? input.goal : undefined;
          await this.issue(state.writer, prompt);
          return {};
        } else {
          const previous = state.documents[0];
          const owner = this.topic(desk.topic);
          await desk.approve(input, state.documents);
          if (!desk.proposal) desk.topic = null;
          if (previous !== state.documents[0]) {
            const record = state.documents[0];
            this.append(owner, 'document', record.name);
            await this.save();
          }
          return {};
        }
        if (state.writer.status === 'idle' && state.writer.note) state.writer.note = '';
        this.publish();
        return {};
      }
      case 'openDocument':
        await this.computer.open(input.name, state.documents);
        return {};
      case 'clearWriter':
        ensure(!busy(state.writer) && state.writer.version === input.version, '模型会话尚未结束或已变化');
        state.writer = emptyWriter();
        this.writerSource = undefined;
        break;
      case 'plan': case 'digest':
        await this.plan(input);
        return {};
      case 'reset':
        ensure(!busy(state.brain), '当前管家会话尚未结束');
        if (state.brain.session?.project) state.plannerProject = projectKey(state.brain.session.project);
        state.brain = emptyBrain();
        break;
      case 'draft': {
        const spec = taskSpec(input);
        const topic = this.topic(input.topic);
        const job = input.id ? this.job(input.id) : this.draft(topic, spec);
        ensure(job.status === 'draft' && job.topic === topic.id && (!input.id || job.version === input.version),
          '此草稿已更新，请重新打开');
        const project = this.projects.find(row => row.key === input.projectKey);
        ensure(!input.projectKey || project, '项目已断开，请重新选择');
        Object.assign(job, spec, {
          projectKey: project?.key, projectTitle: project?.title,
          autoRepair: input.autoRepair === true && spec.checks.some(c => c.kind !== 'file_exists'),
        });
        this.transition(job, 'draft');
        if (!input.id) {
          ensure(state.tasks.length < 120, '记录已满，请先移除旧任务');
          state.tasks.push(job);
        }
        result.id = job.id;
        break;
      }
      case 'dispatch':
        ensure(input.model === undefined || input.model === state.settings.model, '模型已更改，请重新确认');
        await this.queue(input.items);
        break;
      case 'open': {
        const job = this.job(input.id, true);
        ensure(job.session, '尚未创建会话');
        const response = await this.host.openSession({ sessionId: job.session.sessionId });
        ensure(response.status === 'opened', '暂时无法打开，请在 ZCode 中查看会话');
        return {};
      }
      case 'stop': {
        const target = this.job(input.id, true);
        ensure(input.version === target.version, '执行状态已变化，请重新核对任务');
        await this.interrupt(target);
        break;
      }
      case 'release': {
        const job = this.job(input.id, true);
        ensure(input.confirm === true && job.status === 'unknown' && input.version === job.version,
          '请先在 ZCode 确认本轮已结束');
        if (job.id === 'brain') state.brain = emptyBrain();
        else if (job.id === 'writer') { state.writer = emptyWriter(); this.writerSource = undefined; }
        else {
          job.session = undefined;
          job.operation = undefined;
          this.transition(job, 'stopped', '已手动解除跟踪。此操作没有中断宿主会话。');
        }
        break;
      }
      case 'accept': case 'recheck': case 'revise': case 'remove': {
        const job = this.job(input.id);
        ensure(input.version === job.version, '任务已更新，请先刷新');
        if (input.action === 'remove') {
          ensure(!busy(job) && job.status !== 'queued', '请先停止任务');
          const topic = this.topic(job.topic);
          topic.messages = topic.messages.filter(entry => entry.task !== job.id);
          state.tasks = state.tasks.filter(t => t !== job);
        } else if (input.action === 'revise') {
          ensure((reviewable(job) || ['failed', 'stopped', 'accepted'].includes(job.status)) &&
            job.project && job.session && this.access === 'ready', '此任务不能直接返工，请核对原会话或新建草稿');
          const feedback = text(input.feedback, 1800, '返工要求');
          if (input.requireText !== undefined) {
            const file = input.requireText?.file;
            ensure(job.checks.some(c => c.file === file), '请从原任务的检查文件中选择');
            const extra = { kind: 'contains', file, all: input.requireText.all };
            const { checks } = taskSpec({ ...job, checks: [...job.checks, extra] });
            const added = checks.at(-1);
            const banned = job.checks.filter(c => c.file === file && c.kind === 'not_contains').flatMap(c => c.any);
            ensure(!added.all.some(term => banned.some(word => term.includes(word))), '新增文字与原任务的禁用词冲突');
            job.checks = checks;
          }
          job.feedback = feedback;
          job.repairUsed = true;
          this.enqueue(job);
        } else {
          ensure(reviewable(job), '当前任务无需验收');
          if (input.action === 'accept') this.transition(job, 'accepted', '用户已确认交付');
          else await this.check(job, false);
        }
        break;
      }
      default: ensure(false, '未知操作');
    }
    await this.save();
    if (input.action === 'settings' && !state.settings.monitor) await this.syncMonitor();
    return result;
  }

  async queue(items) {
    ensure(Array.isArray(items) && items.length && items.length <= 12, '每次可派发 1 至 12 个草稿');
    ensure(new Set(items.map(row => row.id)).size === items.length, '任务重复');
    await this.refresh();
    ensure(this.access === 'ready', '请先完成会话授权并刷新项目');
    // Validate the entire batch before mutating any job.
    const batch = items.map(item => {
      const job = this.job(item.id);
      ensure(job.version === item.version && job.status === 'draft', '草稿已更改，请重新确认');
      taskSpec(job); // Revalidate persisted drafts made by older releases.
      const row = this.projects.find(p => p.key === item.projectKey);
      ensure(row && item.projectTitle === row.title, '请选择有效的项目，项目更名后需要重新确认');
      return { job, row };
    });
    for (const { job, row } of batch) {
      Object.assign(job, { project: row.ref, projectKey: row.key, projectTitle: row.title,
        model: this.state.settings.model });
      this.enqueue(job);
    }
  }

  enqueue(job, note) {
    job.queued = this.now();
    job.operation = undefined;
    job.execution = undefined;
    this.transition(job, 'queued', note);
  }

  async plan(input) {
    const state = this.state;
    const topic = this.topic(input.topic);
    ensure(!busy(state.brain), '管家正在处理上一条消息');
    ensure(this.access === 'ready', '请先授权并连接到 ZCode');
    const digest = input.action === 'digest';
    const goal = digest ? '请汇总这个话题的进度' : text(input.goal, 4000, '目标');
    const records = digest ? state.tasks.filter(t => t.topic === topic.id)
      .sort((a, b) => b.updated - a.updated).slice(0, 24).map(t => ({
        title: t.title, status: t.status, project: t.projectTitle, summary: t.report?.summary.slice(0, 500),
      })) : undefined;
    if (digest) ensure(records.length, '此话题还没有可汇总的任务');
    if (!state.brain.session) await this.ledger.prepareWorkspace();
    state.brain = { ...emptyBrain(), session: state.brain.session, topic: topic.id,
      digest, model: state.settings.model };
    this.append(topic, 'user', goal);
    await this.issue(state.brain, planPrompt(topic, goal, records));
  }

  async issue(job, prompt) {
    // Durable intent precedes the only write call. Never replay on exception.
    const fresh = !job.session;
    if (job.report) {
      job.previous = { round: job.round, summary: job.report.summary.slice(0, 2000), results: job.results };
      delete job.report;
      delete job.results;
      delete job.files;
    }
    job.requestId = randomUUID();
    job.round = (job.round || 0) + 1;
    job.operation = undefined;
    job.execution = undefined;
    this.transition(job, 'sending');
    await this.save();
    if (this.closed) return;
    try {
      const receipt = await send(this.host, job, prompt);
      const { session, operation, accepted } = receipt;
      ensure(receipt.requestId === job.requestId &&
        (!operation || (operation.sessionId === session?.sessionId && operation.session.sessionId === session.sessionId)),
      '操作回执不匹配');
      if (session && job.project && session.project) {
        ensure(projectKey(session.project) === job.projectKey, '回执项目不匹配');
      }
      if (session) job.session = session;
      if (['brain', 'writer'].includes(job.id) && session?.project) {
        this.state.plannerProject = projectKey(session.project);
        this.projects = this.projects.filter(p => p.key !== this.state.plannerProject);
      }
      if (accepted === 'rejected') {
        const code = /^[a-zA-Z0-9._-]{1,90}$/.test(receipt.reason || '') ? '（' + receipt.reason + '）' : '';
        this.transition(job, 'failed', 'ZCode 拒绝了本次请求' + code + '，请核对项目、权限和模型。');
      } else {
        job.operation = operation;
        if (accepted === 'accepted' && operation) this.transition(job, 'running');
        else this.transition(job, 'unknown', 'ZCode 未确认接收。请核对会话，不会自动重发。');
      }
    } catch (e) {
      const blocked = ['not-granted', 'not-declared', 'invalid-input', 'forbidden', 'resume-failed'].includes(e.code);
      if (e.code === 'not-granted') this.access = 'denied';
      this.transition(job, blocked ? 'failed' : 'unknown', safeError(e) + (blocked ? '' : ' 不会自动重发。'));
    }
    if (job.id === 'writer' && !busy(job)) this.writerSource = undefined;
    await this.save();
    if (fresh && job.status === 'running' && this.host.renameSession) {
      // Name only the session we just created. Never overwrite later user edits.
      const title = job.id === 'brain' ? '小狐娘 · 管家' : job.id === 'writer' ?
        (job.kind === 'workflow' ? '小狐娘 · 操作规划' : '小狐娘 · 文档拟稿') : '小狐娘 · ' + job.title;
      this.host.renameSession({ sessionId: job.session.sessionId, requestId: randomUUID(), title })
        .catch(() => {});
    }
  }

  async interrupt(job) {
    if (job.status === 'queued') {
      this.transition(job, 'stopped', '已取消排队');
      return;
    }
    ensure(['running', 'attention'].includes(job.status) && job.operation && job.execution,
      '暂无可安全中断的执行编号，请进入原会话处理');
    const latest = await observe(this.host, job.operation);
    ensure(['running', 'needs_attention'].includes(latest?.status) && latest.executionId === job.execution,
      '本轮执行编号已变化，请刷新后确认');
    const result = await this.host.interruptSession({
      sessionId: job.session.sessionId, expectedExecutionId: latest.executionId, requestId: randomUUID(),
    });
    ensure(result.status === 'applied', '未确认中断，请到原会话核实');
    this.transition(job, 'stopping', '已请求停止，等待 ZCode 确认');
  }

  async check(job, automatic) {
    const review = await verifyDelivery(job.session, job.checks, job.report);
    job.results = review.results;
    job.files = review.files;
    const unresolved = review.results.some(r => r.unchecked);
    if (automatic && job.autoRepair && !job.repairUsed && !unresolved &&
        !job.report.incomplete && review.status === 'changes') {
      job.repairUsed = true;
      job.feedback = '仅修复以下已确认的规则，完成后重新列出全部交付文件。\n' +
        review.results.flatMap((r, i) => r.passed ? [] : ['规则 ' + (i + 1) + ' ' + r.detail]).join('\n');
      this.enqueue(job, '检查未通过，已按授权排队返工一次');
      return;
    }
    this.transition(job, review.status, job.report.incomplete ?
      '会话未明确报告完整交付，请在原会话核对。' : unresolved ?
      '有规则无法自动检查，请手工核实。' : job.checks.length ? '' : '未设置规则，需人工验收。');
  }

  async complete(job) {
    const raw = await answerFor(this.host, job.operation);
    if (job.id === 'writer') {
      try {
        ensure(raw, '未能取得本轮完整文稿，请核对原会话。');
        const data = writerReply(raw, job.kind, this.writerSource);
        if (data.body || data.steps) {
          this.computer.plan(data.steps || [{ kind: job.kind, body: data.body }], data.steps ? '模型规划' : '模型拟稿');
          this.computer.topic = job.topic;
        }
        this.transition(job, 'idle', data.question || '');
      } catch (e) { this.transition(job, 'failed', safeError(e)); }
      finally { this.writerSource = undefined; }
    } else if (job.id === 'brain') {
      const topic = this.topic(job.topic);
      if (!raw) {
        this.transition(job, 'failed', '未取得本轮完整回复，请打开管家会话核对。');
        return;
      }
      const plan = planReply(raw);
      const capacity = this.state.tasks.length + plan.tasks.length <= 120;
      if (!job.digest && capacity) {
        for (const spec of plan.tasks) this.state.tasks.push(this.draft(topic, spec));
      }
      this.append(topic, 'assistant', plan.reply);
      this.transition(job, 'idle', !capacity ? '任务记录已满，未导入草稿。' :
        plan.malformed ? '本次只显示文字，未自动生成草稿。' : '');
    } else {
      job.report = workerReply(raw || '未取得可对应到本轮的回复，请打开原会话。');
      await this.check(job, true);
      if (reviewable(job)) {
        const lines = [job.title + ' · 第 ' + job.round + ' 轮', job.report.summary.slice(0, 420)];
        this.append(this.topic(job.topic), 'report', lines.join('\n'), job.id);
      }
    }
  }

  async poll(job) {
    if (!busy(job) || !job.operation) return;
    const old = [job.status, job.note, job.execution];
    const { updated, version } = job;
    let observed;
    let lease;
    try {
      if (this.cold.has(job.requestId)) {
        lease = await resume(this.host, job.operation.sessionId);
        this.cold.delete(job.requestId);
      }
      observed = await observe(this.host, job.operation);
      job.execution = observed?.executionId;
      switch (observed?.status) {
        case 'needs_attention':
          this.transition(job, 'attention', observed.attention?.kind === 'question' ? '请在 ZCode 回答提问' : '请在 ZCode 处理审批');
          break;
        case 'accepted': case 'running': case 'queued':
          if (job.status !== 'stopping') this.transition(job, 'running', observed.status === 'queued' ? 'ZCode 内排队中' : '');
          break;
        case 'failed': this.transition(job, 'failed', 'ZCode 报告本轮失败，请查看原会话。'); break;
        case 'interrupted': this.transition(job, 'stopped', 'ZCode 已确认中断'); break;
        case 'completed': await this.complete(job); break;
        default: this.transition(job, 'unknown', '暂时无法确认本轮状态，将继续核对。');
      }
    } catch (err) {
      if (err.code === 'not-granted') this.access = 'denied';
      this.transition(job, 'unknown', safeError(err));
    } finally {
      lease?.dispose();
      if (job.id === 'writer' && !busy(job)) this.writerSource = undefined;
    }
    if (job.status === old[0] && job.note === old[1] && job.execution === old[2]) {
      Object.assign(job, { updated, version });
      return;
    }
    await this.save();
  }

  async tick() {
    if (this.closed) return;
    try { await this.work(); }
    finally {
      if (!this.closed && !this.ledger.failure) {
        const expired = this.computer.expire();
        const follow = advanceActivity(this.state, this.access, this.now(), this.computer);
        if (follow.changed) await this.save();
        else if (expired || this.feedKey !== follow.viewKey) this.publish();
        this.feedKey = follow.viewKey;
        if (follow.message) this.notify(follow.message);
      }
    }
  }

  async work() {
    if (this.access !== 'ready' || this.closed) return;
    for (const job of [this.state.brain, this.state.writer, ...this.state.tasks]) {
      if (this.closed || this.access !== 'ready') return;
      await this.poll(job);
    }
    if (this.state.settings.paused || !this.state.tasks.some(t => t.status === 'queued')) return;
    const running = this.state.tasks.filter(busy);
    if (running.length >= this.state.settings.parallel) return;
    // Re-resolve project identity before handing work to ZCode, including on restart.
    await this.refresh();
    const queue = this.state.tasks.filter(t => t.status === 'queued').sort((a, b) => a.queued - b.queued);
    for (const job of queue) {
      if (this.closed || this.access !== 'ready' || running.length >= this.state.settings.parallel) break;
      if (running.some(other => other.projectKey === job.projectKey)) continue;
      const match = this.projects.find(p => p.key === job.projectKey && p.title === job.projectTitle);
      if (!match) {
        this.transition(job, 'failed', '项目已关闭或更名，未派发。请重新选择项目。');
        await this.save();
        continue;
      }
      await this.issue(job, workPrompt(job));
      if (busy(job)) running.push(job);
    }
  }
}
