import { progress } from './state.mjs';
// The main conversation is a privacy boundary. A workline groups tasks *within*
// that conversation. Project paths only enter through the desktop picker.
import { randomUUID } from 'node:crypto';
import { basename } from 'node:path';
import {
  BunnyWorklineService,
  renderScheduleSpaceLabel,
  spaceContextExcerpt,
  SPACE_CONTEXT_SUMMARY_LIMIT,
  validateSpaceContextSummary,
} from '../vendor/minimax/bunny-core.js';
import { ensure, text } from '../shared/spec.mjs';
import { digest, sensitive } from '../shared/content.mjs';
import { remoteProject } from '../shared/scope.mjs';
import { asText, bytesAt, target } from './files.mjs';

export function projects(db, space) {
  const primary = db.thread(space).root;
  return primary ? [primary, ...(db.pref('additional:' + space) || [])] : [];
}
export const projectRevision = (db, space) => digest(JSON.stringify(projects(db, space)));
export async function projectRules(db, space, index, revision) {
  const root = projects(db, space)[index - 1];
  ensure(
    Number.isSafeInteger(index) && root && !remoteProject(root) && revision === projectRevision(db, space),
    '请重新选择本机项目。',
  );
  const location = await target(root, 'AGENTS.md', { missing: true });
  ensure(location.stat, '此项目根目录没有 AGENTS.md。');
  const rules = asText(await bytesAt(location.file, location.stat, 65536)).trim();
  ensure(rules && !sensitive(rules), '项目约定为空或包含敏感内容，未导入。');
  ensure(revision === projectRevision(db, space), '关联项目已变化，请重新打开。');
  return rules;
}
export function connected(db, space, root, line) {
  if (!root) return true;
  if (!projects(db, space).includes(root)) return false;
  if (!line) return true;
  const row = db.get('SELECT projects FROM worklines WHERE space=? AND id=? AND archived=0', space, line);
  if (!row) return false;
  const paths = JSON.parse(row.projects);
  return !paths.length || paths.includes(root);
}
export function currentBrief(db, space, id) {
  if (!id) return '';
  const line = rowOf(db, space, id);
  ensure(!line.archived, '事项已归档，请先恢复。');
  return [line.name, line.objective, line.context].filter(Boolean).join('\n');
}
export function setAdditional(db, space, roots) {
  ensure(roots.length <= 11, '每段对话最多关联 12 个项目。');
  db.pref('additional:' + space, roots);
}
function plain(s, n, field, optional = false) {
  const v = text(s, n, field, optional);
  ensure(!sensitive(v), '事项中请勿填写账号凭证。');
  return v;
}
function rowOf(db, space, id) {
  const r = db.get('SELECT * FROM worklines WHERE space=? AND id=?', space, id);
  ensure(r, '找不到这项工作主题。');
  return { ...r, projects: JSON.parse(r.projects) };
}
export function listLines(db, space) {
  const roots = projects(db, space);
  return db
    .all('SELECT * FROM worklines WHERE space=? ORDER BY archived,updatedAtMs DESC,rowid DESC', space)
    .map(r => {
      const paths = JSON.parse(r.projects),
        ids = paths.map(path => roots.indexOf(path) + 1).filter(Boolean);
      return { ...r, projects: ids, missing: paths.length - ids.length };
    });
}
function saveSpace(db, space, values) {
  const current = values.id ? rowOf(db, space, values.id) : null;
  const id = current?.id || randomUUID(),
    now = db.now();
  const name = plain(values.name, 60, '事项名称').replace(/\s+/g, ' ');
  const goal = plain(values.objective ?? current?.objective ?? '', 500, '事项目标', true);
  const brief = validateSpaceContextSummary(
    plain(values.context ?? current?.context ?? '', SPACE_CONTEXT_SUMMARY_LIMIT, '事项简报', true),
  );
  const roots = values.projects ?? current?.projects ?? [];
  ensure(Array.isArray(roots) && roots.every(r => r && connected(db, space, r)), '请先关联项目。');
  ensure(
    !db.get('SELECT 1 FROM worklines WHERE space=? AND name=? AND id<>?', space, name, id),
    '已有同名事项。',
  );
  db.run(
    `INSERT INTO worklines(id,space,name,objective,context,projects,createdAtMs,updatedAtMs)
 VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,objective=excluded.objective,
 context=excluded.context,projects=excluded.projects,updatedAtMs=excluded.updatedAtMs,rev=rev+1`,
    id,
    space,
    name,
    goal,
    brief,
    JSON.stringify([...new Set(roots)]),
    current?.createdAtMs ?? now,
    now,
  );
  return { space: rowOf(db, space, id) };
}

// Adapter to the upstream workline service. Job links are the actual foreign
// keys in the durable job payload, so there is no second session store.
export function canFileDelivery(job) {
  return (
    job.state === 'done' &&
    (['assignment', 'document', 'research', 'compose', 'browse', 'computer'].includes(job.kind) ||
      (job.kind === 'session' && !!job.payload.link && ['send', 'create', 'watch'].includes(job.payload.op)))
  );
}
export function catalog(db, space) {
  const getSpace = id => ({
    space: rowOf(db, space, id),
    sessions: db.all(
      "SELECT id,title,state FROM jobs WHERE space=? AND json_extract(payload,'$.line')=? ORDER BY ts DESC",
      space,
      id,
    ),
  });
  const readContext = id => {
    const row = rowOf(db, space, id);
    return {
      summary: row.context,
      revision: String(row.rev),
      source: 'local',
      directory: row.projects[0] || '',
    };
  };
  const library = {
    getSpace,
    readContext,
    summary: () => ({
      spaces: db
        .all('SELECT id FROM worklines WHERE space=? AND archived=0', space)
        .map(r => rowOf(db, space, r.id)),
    }),
    directory: id => readContext(id).directory,
    sessionSpace: id => db.job(id).payload.line,
    spaceLinks: () =>
      new Map(
        db
          .all(
            "SELECT id,json_extract(payload,'$.line') AS line FROM jobs WHERE space=? AND line IS NOT NULL",
            space,
          )
          .map(r => [r.id, r.line]),
      ),
    saveSpace: values => saveSpace(db, space, values),
    writeContext: ({ id, summary, revision }) => {
      const row = rowOf(db, space, id);
      ensure(revision === String(row.rev), '事项已更新，请重新打开。');
      if (summary === row.context) return { ...readContext(id), changed: false };
      saveSpace(db, space, { ...row, context: summary });
      return { ...readContext(id), changed: true };
    },
    linkSession: ({ id, sessionId }) => {
      const job = db.job(sessionId),
        line = rowOf(db, space, id);
      ensure(
        job.space === space && !line.archived && canFileDelivery(job),
        '只可调整同一对话中已完成的工作。',
      );
      ensure(
        !job.payload.root || !line.projects.length || line.projects.includes(job.payload.root),
        '这项工作关联的项目不同。',
      );
      if (job.payload.line === id) return;
      // A delivery and its file links move together. Original prompts, sibling
      // tasks, personal memory and the executable scope stay where they were.
      db.tx(() => {
        db.change(job, job.state, job.note, { ...job.payload, line: id });
        db.run('DELETE FROM line_messages WHERE n IN (SELECT n FROM messages WHERE job=?)', job.id);
        db.run('INSERT INTO line_messages SELECT n,? FROM messages WHERE job=?', id, job.id);
        db.run('UPDATE worklines SET updatedAtMs=? WHERE id=?', db.now(), id);
      });
    },
  };
  return new BunnyWorklineService(library, () => {});
}
function pin(db, space, id) {
  if (id) ensure(!rowOf(db, space, id).archived, '请先恢复这项工作。');
  db.pref('pin:' + space, id || '');
}
export async function editLine(db, space, a) {
  if (a.action === 'pin') return pin(db, space, a.id);
  if (a.projectRevision !== undefined)
    ensure(a.projectRevision === projectRevision(db, space), '项目已变化，请重新打开事项。');
  if (a.action === 'moveDelivery') {
    const target = rowOf(db, space, a.id);
    ensure(target.rev === a.rev && db.job(a.job).rev === a.jobRev, '事项或任务已更新，请重新打开。');
    return catalog(db, space).linkSession(target.id, a.job);
  }
  const current = a.id ? rowOf(db, space, a.id) : null;
  if (current) ensure(current.rev === a.rev, '事项已有变化，请重新打开。');
  if (a.action === 'restoreBrief') {
    ensure(current && a.confirm === true && Number.isSafeInteger(a.version), '请先核对历史版本。');
    const saved = db.get('SELECT context FROM brief_history WHERE line=? AND rev=?', a.id, a.version);
    ensure(saved && saved.context !== current.context, '没有找到不同的简报版本。');
    db.run(
      'UPDATE worklines SET context=?,rev=rev+1,updatedAtMs=? WHERE id=? AND rev=?',
      saved.context,
      db.now(),
      current.id,
      current.rev,
    );
    return current.id;
  }
  if (a.action === 'archiveLine') {
    ensure(current && typeof a.archived === 'boolean', '请选择事项。');
    ensure(
      !a.archived ||
        !db.get(
          "SELECT 1 FROM jobs WHERE space=? AND json_extract(payload,'$.line')=? AND state IN ('waiting','queued','running','checking','scheduled','paused','blocked')",
          space,
          a.id,
        ),
      '请先处理还在进行的工作。',
    );
    db.run('UPDATE worklines SET archived=?,rev=rev+1 WHERE id=?', Number(a.archived), a.id);
    if (a.archived && db.pref('pin:' + space) === a.id) pin(db, space, '');
    return;
  }
  const roots = projects(db, space);
  ensure(
    Array.isArray(a.projects) && a.projects.every(i => Number.isSafeInteger(i) && roots[i - 1]),
    '项目列表已变化。',
  );
  const values = {
    name: a.name,
    goal: a.goal,
    context: a.context,
    projects: a.projects.map(i => roots[i - 1]),
  };
  const service = catalog(db, space);
  const line = current ? await service.update(a.id, values) : await service.create(values);
  if (!current) pin(db, space, line.id);
  return line.id;
}
export function lineInput(db, space, pinned) {
  const roots = projects(db, space);
  const lines = listLines(db, space).filter(r => !r.archived);
  if (pinned)
    ensure(
      lines.some(row => row.id === pinned),
      '所选事项已归档。',
    );
  const memory = db.settings().memory;
  const selected = lines.filter(r => !pinned || r.id === pinned).slice(0, 48);
  return {
    projects: roots.map((root, i) => ({ index: i + 1, name: basename(root) })),
    worklines: selected.map(({ id, name, objective, context, projects, missing }, i) => ({
      index: i + 1,
      name,
      goal: objective,
      brief: spaceContextExcerpt(context, pinned ? 2400 : 380),
      projects,
      missing,
      recent:
        memory && (pinned || i < 6)
          ? progress(db, space, id, pinned ? 4 : 1).map(({ title, state, note }) => ({ title, state, note }))
          : undefined,
    })),
    pinned: !!pinned,
    roots,
    selected,
  };
}
export function bindLine(db, space, p, step, scope, cited) {
  const { selected, roots } = scope;
  const wanted = step.lineIndex || 0;
  ensure(!wanted || selected[wanted - 1], '事项已变化，请重新说明。');
  const id = cited?.payload.line || p.pin || selected[wanted - 1]?.id;
  let line = id ? rowOf(db, space, id) : null;
  if (!line && step.lineName) {
    const name = plain(step.lineName, 60, '事项名称').replace(/\s+/g, ' ');
    const existing = db.get('SELECT id FROM worklines WHERE space=? AND name=?', space, name);
    if (existing) line = rowOf(db, space, existing.id);
    else line = saveSpace(db, space, { name, objective: step.lineGoal || step.title }).space;
  }
  if (line) {
    ensure(!line.archived, '事项已归档，请先恢复。');
    const prev = selected.find(r => r.id === line.id);
    if (prev) ensure(line.rev === prev.rev, '事项目标已变化，请重新发送。');
    db.run('INSERT OR IGNORE INTO line_messages VALUES(?,?)', p.n, line.id);
    db.run('UPDATE worklines SET updatedAtMs=? WHERE id=?', db.now(), line.id);
  }
  let root = null;
  if (['assignment', 'watch', 'routine'].includes(step.kind)) {
    if (line?.projects.length)
      ensure(
        line.projects.some(path => roots.includes(path)),
        '事项中的项目已断开。请重新关联或编辑事项。',
      );
    const implicit = line?.projects.length === 1 ? line.projects[0] : roots.length === 1 ? roots[0] : null;
    root = step.project ? roots[step.project - 1] : cited?.payload.root || implicit;
    ensure(!step.project || root, '项目选择无效。');
    ensure(root || !roots.length, '有多个关联项目，请指明项目名称。');
    ensure(!line?.projects.length || line.projects.includes(root), '请先在事项设置中关联这个项目。');
    ensure(!cited?.payload.root || cited.payload.root === root, '引用的工作属于另一个项目。');
    ensure(connected(db, space, root), '项目已断开。');
  }
  return { line: line?.id, root };
}
export function labelSchedule(db, job) {
  const { line, prompt } = job.payload;
  return line
    ? renderScheduleSpaceLabel('<!-- bunny-space:' + line + ' -->\n' + prompt, () => listLines(db, job.space))
    : prompt;
}
