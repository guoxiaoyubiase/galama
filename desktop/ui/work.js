import { previewTable } from './format.js';
import { element, svg, actions, btn, row, dateStamp, size } from './dom.js';
const jobIcon = {
  assignment: 'code',
  document: 'file',
  research: 'search',
  launch: 'computer',
  link: 'link',
  search: 'search',
  watch: 'activity',
  reminder: 'bell',
  schedule: 'time',
  turn: 'chat',
};
import { states, ongoing, scheduled } from '../shared.mjs';
const jobIconOf = j =>
  jobIcon[j.kind] || { browse: 'link', forget: 'memory', manage: 'time', digest: 'file' }[j.kind] || 'activity';

function createCards({ openPanel, jobAction }) {
  function fileCard(f) {
    const isSheet = f.format === 'sheet' || /\.xlsx$/i.test(f.title);
    const open = () => openPanel('preview', { id: f.id });
    const sub = [f.applied ? '已写回' : f.canApply ? '待写回' : f.imported ? '旧版文件' : '', size(f.size)]
      .filter(Boolean)
      .join(' · ');
    const r = row(isSheet ? 'sheet' : 'file', f.title, sub, open, isSheet ? 'sheet' : 'file', svg('right'));
    const n = element('div', 'card fileCard', r);
    n.dataset.file = f.id;
    if (f.snippet) {
      const snippet =
        f.format === 'sheet'
          ? previewTable(f.snippet, true)
          : element('div', 'snippet', f.snippet.slice(0, 230));
      snippet.onclick = () => {
        if (!getSelection()?.toString()) open();
      };
      n.append(snippet);
    }
    return n;
  }
  function controls(j, compact = false) {
    const opts = [];
    const button = (name, label, icon, cls = 'pill') => btn(label, icon, () => jobAction(j, name), cls);
    if (j.state === 'waiting') {
      opts.push(button('approve', j.kind === 'schedule' ? '按计划查询' : '确认执行', 'check', 'primary'));
      opts.push(button('stop', '取消'));
    } else if (ongoing(j)) opts.push(button('stop', '停止', 'stop'));
    else if (scheduled(j)) {
      opts.push(j.state === 'paused' ? button('continue', '继续', 'play') : button('pause', '暂停', 'pause'));
      if (!compact) opts.push(button('stop', '结束跟进', null, 'danger'));
    } else if (['failed', 'interrupted', 'stopped'].includes(j.state) && j.kind !== 'legacy') {
      opts.push(button('retry', '重试', 'rotate'));
    }
    if (j.kind === 'reminder' && ['scheduled', 'done'].includes(j.state))
      opts.push(button('snooze', '15 分钟后提醒', 'time'));
    if (opts.length) return actions(...opts);
  }
  function jobTitle(j) {
    const extra = scheduled(j) && j.at ? dateStamp(j.at) : ongoing(j) ? j.note : '';
    return [states[j.state], extra].filter(Boolean).join(' · ');
  }
  function jobCard(j) {
    const n = element(
      'div',
      'card workCard',
      row(jobIconOf(j), j.title, jobTitle(j), () => openPanel('detail', { id: j.id }), j.kind, svg('right')),
    );
    if (j.state === 'waiting') {
      const text = [j.target, j.at ? dateStamp(j.at) : '', j.note].filter(Boolean).join('\n');
      n.append(element('div', 'summary', text));
    }
    const c = controls(j, true);
    if (c) n.append(c);
    return n;
  }

  return { fileCard, jobCard, controls, jobTitle };
}

export { jobIconOf, createCards };
