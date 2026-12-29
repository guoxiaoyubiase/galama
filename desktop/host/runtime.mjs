// One upstream BunnyService per Galama host. Its root and settings are
// projected from this installation's SQLite database, never a ZCode session.
import { BunnyService, isBunnyPermissionMode } from '../vendor/minimax/bunny-core.js';
import { profile, profileId } from './models.mjs';
import { ensure } from '../shared/spec.mjs';

export function runtime(db) {
  const service = new BunnyService({
    dataDir: db.dir,
    now: () => new Date(db.now()),
    preferences: { get: key => db.pref(key) ?? undefined, set: (key, value) => db.pref(key, value) },
    agents: {
      requireBuiltin(name) {
        ensure(name === 'galama', '未知的管家身份。');
      },
    },
    roots: {
      hasRoot: () => !!db.pref('bunny.root'),
      getRootSessionByAgent() {
        let id = db.pref('bunny.root');
        if (!id)
          db.tx(() => {
            id = db.pref('current');
            db.pref('bunny.root', id);
            db.pref('bunny.initializedAtMs', db.now());
          });
        return { sessionId: db.thread(id).id };
      },
    },
    modelPlans: {
      activeTask: () => {
        const s = db.settings();
        return {
          task: { providerId: 'openai', modelId: s.workerModel, thinking: { effort: s.workerEffort } },
        };
      },
      view: () => ({ modelPresetId: profileId(db.settings()), assistantModel: db.settings().assistantModel }),
      apply: (sessionId, id) => {
        ensure(sessionId === db.pref('bunny.root'), '主对话已更改，请重新设置。');
        db.pref('settings', { ...db.settings(), ...profile(id) });
      },
    },
  });
  const mode = () => {
    const stored = db.pref('bunny.permissionMode');
    return isBunnyPermissionMode(stored) ? stored : 'follow';
  };
  const asks = (permission, settings) =>
    permission === 'follow' ? settings.review : permission === 'default';
  return {
    open: () => service.ensure(),
    home: () => service.withMainSession(async id => id),
    mode,
    async setPreset(id) {
      const home = await service.withMainSession(async id => id);
      await service.setModelPreset(home, id);
    },
    asks: () => asks(mode(), db.settings()),
    async setMode(value) {
      ensure(isBunnyPermissionMode(value), '未知授权模式。');
      await service.setPermissionMode(value);
    },
    visibility(panelOpen, spaceId) {
      service.reportViewState({ panelOpen, spaceId });
    },
    reading() {
      return !!service.viewState()?.panelOpen;
    },
    async policy() {
      const settings = db.settings();
      const [permission, worker] = await Promise.all([service.permissionMode(), service.taskModel()]);
      return {
        ...settings,
        permission,
        workerModel: worker.modelId,
        workerEffort: worker.thinking.effort,
        review: asks(permission, settings),
      };
    },
  };
}
