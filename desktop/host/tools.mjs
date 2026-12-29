// Preferences influence planning only. They never confer access to a site,
// a window, a previous session or the user's desktop.
import { ensure } from '../shared/spec.mjs';
import { skillName } from '../shared/skills.mjs';
const names = ['computer-use', 'browser-use'];
const key = id => 'interactive:' + id;
export function toolChoice(db, id) {
  const { mode = 'inherit', mobile = false, desktop = false } = db.pref(key(id)) || {};
  const byDefault = db.pref('defaultComputer') === true;
  const active = names.includes(mode) ? mode : mode === 'inherit' && byDefault ? names[0] : undefined;
  return { mode, mobile, desktop, byDefault, active };
}
export function selectTools(db, id, { mode, mobile, desktop = false, byDefault }) {
  ensure(db.pref('current') === id, '请在当前对话设置操作工具。');
  ensure(
    ['inherit', 'none', ...names].includes(mode) &&
      typeof mobile === 'boolean' &&
      typeof desktop === 'boolean' &&
      typeof byDefault === 'boolean',
    '请重新选择操作工具。',
  );
  db.tx(() => {
    db.pref(key(id), { mode, mobile, desktop });
    db.pref('defaultComputer', byDefault);
  });
}
export function resetTools(db, id) {
  db.pref(key(id), {});
}
export function turnTools(db, id, input) {
  const name = skillName(input);
  const choice = toolChoice(db, id);
  if (name && !names.includes(name)) return;
  if (name && choice.mode !== name)
    db.pref(key(id), { mode: name, mobile: choice.mobile, desktop: choice.desktop });
  const mode = name || choice.active;
  if (mode || choice.mobile || choice.desktop)
    return { mode, mobile: choice.mobile, desktop: choice.desktop };
}
