import { showArt } from './art.js';
import { ongoing, needed, scheduled } from '../shared/labels.mjs';
import { bridge } from './bridge.js';
import { $, svg, span } from './dom.js';
export function updateProfile(state, theme, activePose, poseUntil, myTurns) {
  if (!state) return;
  const s = state.settings;
  document.documentElement.dataset.theme =
    s.theme === 'system' ? bridge.theme || state.hostTheme || (theme.matches ? 'dark' : 'light') : s.theme;
  const all = state.jobs.filter(j => j.kind !== 'turn');
  const work = all.filter(ongoing),
    need = all.filter(needed),
    next = all.filter(scheduled).filter(j => j.state === 'scheduled');
  const typing = !!myTurns().length;
  const paused = work.filter(j => j.livePaused || j.state === 'paused').length;
  const active = work.length - paused;
  const status = $('status');
  const text = need.length
    ? need.length + ' 项待查看'
    : typing
      ? '正在回复'
      : s.pause
        ? '后台暂停'
        : paused
          ? (active ? active + ' 项进行中 · ' : '') + paused + ' 项已暂停'
          : active
            ? active + ' 项进行中'
            : next.length && s.proactive
              ? '跟进 ' + next.length + ' 项'
              : '';
  status.className = need.length ? 'needs' : typing || work.length ? 'working' : '';
  status.replaceChildren(...(text ? [span('', 'dot'), span(text)] : []), svg('down'));
  const pose =
    s.pose !== 'auto'
      ? s.pose
      : typing
        ? 'study'
        : work.length
          ? 'focus'
          : Date.now() < poseUntil
            ? 'success'
            : ['pet', 'pet', 'wave', 'pet', 'glm'][activePose % 5];
  if (!document.documentElement.classList.contains('mini')) {
    showArt($('avatar'), pose);
    showArt($('portrait'), pose);
  }
  $('identity').title = text ? '小狐娘 · ' + text : '自定义小狐娘';
  $('railButton')?.classList.toggle('attention', !!need.length);
}
