// MiniSkydive owns task replacement and the dispatch barrier. The Host owns
// the surface lease, approval, step budget, verified receipts and cancellation.
import { randomUUID } from 'node:crypto';
import { set_soft_pause, stop_current, submit_text } from '../vendor/miniskydive/runtime.js';
import { ensure, InputError } from '../shared/spec.mjs';

class Event {
  #pending;
  clear() {
    this.#pending ??= Promise.withResolvers();
  }
  set() {
    this.#pending?.resolve();
    this.#pending = undefined;
  }
  is_set() {
    return !this.#pending;
  }
  wait() {
    return this.#pending?.promise;
  }
}

// A provider that ignores abort may still deliver text. Detach its result
// immediately. A dispatched native action, in contrast, is always joined.
export function interruptible(promise, signal) {
  return new Promise((resolve, reject) => {
    const cancel = () => reject(signal.reason);
    if (signal.aborted) cancel();
    else signal.addEventListener('abort', cancel, { once: true });
    Promise.resolve(promise)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener('abort', cancel));
  });
}

export class Duplex {
  token = randomUUID();
  revision = 0;
  replacing = false;
  executing = false;
  closed = false;
  _cancel_event = new Event();
  _resume_event = new Event();
  _active_task = null;
  #result = Promise.withResolvers();
  #planning;
  #window;
  #browsing = false;
  #seen = [];

  constructor({ job, signal, plan, perform, progress, validate, revised, limit, prior = 0 }) {
    Object.assign(this, { job, signal, plan, perform, progress, validate, revised, limit, prior });
    this.selecting = job.payload.target === 'window';
    this._cancel_event.clear();
  }

  // Only an idle pause on the current browser surface may accept manual
  // inspection. A previous decision or native readback must settle first.
  #canBrowse() {
    return (
      this.browser && !this._resume_event.is_set() && !this.executing && !this.#planning && !this.replacing
    );
  }
  snapshot(compact = false) {
    if (this.closed || this.signal.aborted) return;
    const state = {
      id: this.job.id,
      space: this.job.space,
      token: this.token,
      revision: this.revision,
      selecting: this.selecting,
      target: this.job.payload.target,
      paused: !this._resume_event.is_set(),
      executing: this.executing,
      replacing: this.replacing,
      count: this.prior + this.#seen.length,
    };
    // The PET follows one global operator across conversations. It never
    // needs the goal, candidate title, proposed text or web controls.
    if (compact) return { ...state, review: !!this.#window?.candidate?.transfer };
    return {
      ...state,
      candidate: this.#window?.candidate,
      lastAction: this.lastAction,
      ...(this.job.payload.desktop ? { desktop: true, onWindow: this.onWindow } : {}),
      goal: this._current_goal,
      ...(this.#canBrowse() ? { manual: { mobile: this.browser.mobile() } } : {}),
      help: this.help,
      limit: this.limit,
    };
  }

  async run(goal) {
    this.signal.throwIfAborted();
    const abort = () => this.#result.reject(this.signal.reason);
    this.signal.addEventListener('abort', abort, { once: true });
    try {
      await submit_text(this, goal);
      return await this.#result.promise;
    } catch (error) {
      if (error?.message === 'repeating action')
        throw new InputError('检测到重复操作，已在下一次点击前停下。请核对实际窗口。');
      throw error;
    } finally {
      this.closed = true;
      this.signal.removeEventListener('abort', abort);
      if (this.signal.aborted && this._active_task && !this._active_task.done())
        await stop_current(this, 'user_stop');
    }
  }

  async confirmWindow(candidate) {
    this.signal.throwIfAborted();
    this.#window = { candidate, ...Promise.withResolvers() };
    this.progress(
      candidate.transfer ? '请在小狐娘会话中核对要填入的原文。' : '请在小狐娘中核对应用和窗口标题。',
    );
    try {
      await interruptible(this.#window.promise, this.signal);
    } finally {
      this.#window = undefined;
    }
  }

  // Called only from the planning side. Advancing the revision makes
  // MiniSkydive discard the current decision before it can be dispatched.
  askForHelp(reason) {
    this.signal.throwIfAborted();
    ensure(
      !this.executing && !this.closed && !this.replacing && this._resume_event.is_set(),
      '当前操作已变化。',
    );
    this.revision++;
    this.help = reason;
    set_soft_pause(this, true);
    this.progress(reason);
  }

  async control(action, revision, text) {
    ensure(
      !this.closed && !this.signal.aborted && !this.replacing && revision === this.revision,
      '操作状态已更新，请核对当前目标。',
    );
    ensure(!this.#browsing, '请等待当前网页完成刷新，或直接停止。');
    if (action === 'browse') {
      ensure(
        this.#canBrowse() && ['scroll', 'quote', 'find', 'mobile'].includes(text?.op),
        '请先暂停并等待当前网页完成操作。',
      );
      this.#browsing = true;
      try {
        const result = await this.browser.browse(text.op, text.value);
        this.signal.throwIfAborted();
        ensure(!this.closed, '这次操作已经结束。');
        if (text.op !== 'quote') this.revision++;
        return result;
      } finally {
        this.#browsing = false;
      }
    }
    if (action === 'allow') {
      ensure(this.selecting && this.#window && !this.#window.accepted, '窗口确认已失效。');
      this.#window.accepted = true;
      this.#window.resolve();
      return;
    }
    ensure(!this.selecting, '先核对目标窗口，或停止这次操作。');
    if (action === 'replace') {
      const goal = this.validate(text, this.prior + this.#seen.length + Number(this.executing));
      this.replacing = true;
      this.help = undefined;
      this.revision++;
      try {
        await submit_text(this, goal);
      } catch (error) {
        // Failure while persisting the new goal can leave neither task alive.
        if (!this._active_task) this.#result.reject(error);
        throw error;
      } finally {
        this.replacing = false;
      }
      return;
    }
    const paused = action === 'pause';
    ensure((paused || action === 'resume') && paused === this._resume_event.is_set(), '暂停状态已改变。');
    this.revision++;
    this.help = undefined;
    set_soft_pause(this, paused);
    if (paused) this.#planning?.abort();
    this.progress(
      paused
        ? this.executing
          ? '正在核对已发出的操作，下一步已暂停。'
          : '已暂停。可以改口、继续或停止。'
        : '已继续，正在重新读取当前界面。',
    );
  }

  _emit(event, value) {
    if (event === 'task.stopped') return;
    this.signal.throwIfAborted();
    ensure(!this.closed, '这次操作已经结束。');
    if (event === 'input.accepted' && this.replacing) this.revised(value);
    if (event === 'action.emit') {
      this.executing = true;
      this.lastAction = value.display;
    }
    if (event === 'action.result') {
      this.executing = false;
      this.#seen.push(value.signature);
      this.progress(
        value.receipt +
          (this.replacing ? ' 正在改用新目标。' : this._resume_event.is_set() ? '' : ' 已暂停。'),
        undefined,
        value.operation,
      );
    }
    if (event === 'task.completed') {
      this.closed = true;
      this.#result.resolve(value);
    }
  }

  create_task(run, goal) {
    let done = false;
    const settled = run(this, goal)
      .catch(error => {
        this.closed = true;
        this.#result.reject(error);
      })
      .finally(() => {
        done = true;
      });
    return { done: () => done, cancel: () => this.#planning?.abort(), settle: () => settled };
  }

  signatures(cmd) {
    return [...this.#seen.slice(-5), cmd.signature];
  }

  async next_action(goal) {
    const c = (this.#planning = new AbortController());
    try {
      return await this.plan(goal, AbortSignal.any([this.signal, c.signal]));
    } catch (error) {
      // Only a cancelled decision can be discarded. A lost readback must
      // terminate the entire session, including a pending change of goal.
      if (c.signal.aborted && error === c.signal.reason) return null;
      throw error;
    } finally {
      this.#planning = undefined;
      if (!this.closed && !this.signal.aborted && this.#canBrowse()) this.browser.update();
    }
  }

  async execute(cmd) {
    this.signal.throwIfAborted();
    ensure(
      !this.closed && this._resume_event.is_set() && !this._cancel_event.is_set(),
      '操作已被打断，未发出新指令。',
    );
    return this.perform(cmd);
  }
}
