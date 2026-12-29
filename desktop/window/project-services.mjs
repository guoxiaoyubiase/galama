// The adapter runs in ZCode's Window Host. A guest can select an item
// from the current catalogue. It cannot pass a filesystem path to IFileService.
import { posix, win32 } from 'node:path';
import { ensure } from '../shared/spec.mjs';
import { digest, sensitive } from '../shared/content.mjs';
import { eligible, types } from '../shared/scope.mjs';

const changed = '项目已变化或已断开，请在 ZCode 中重新连接后再选取。';
const label = s =>
  String(s || '')
    .replace(/[\u0000-\u001f\u202a-\u202e\u2066-\u2069]/gu, '')
    .trim()
    .slice(0, 96);
const filesystem = path => (path.startsWith('/') ? posix : win32);
function validRoot(path) {
  if (typeof path !== 'string' || !path || /^[\\/]{2}|[\u0000-\u001f]/.test(path)) return false;
  const fs = filesystem(path);
  return fs.isAbsolute(path) && fs.normalize(path) === path && fs.parse(path).root !== path;
}
function entries(project, remote, online) {
  if (project.deleted || !project.id || (remote && !project.hostId)) return [];
  return project.roots
    .filter(({ rootPath }) => validRoot(rootPath))
    .map(({ rootPath, isPrimary }) => {
      const leaf = label(filesystem(rootPath).basename(rootPath));
      const name = label(project.name) || leaf;
      const id = digest(JSON.stringify([project.hostId, project.id, rootPath, remote]));
      const root = remote ? 'zcode-remote://' + id + '/' + leaf.replace(/[\\/:]/g, '_') : rootPath;
      return {
        id,
        root,
        path: rootPath,
        projectId: project.id,
        hostId: project.hostId,
        name,
        remote,
        online: online && (!isPrimary || !['missing', 'unavailable'].includes(project.primaryRootStatus)),
      };
    });
}
export function projectServices({ projects, directory, files }) {
  async function catalog() {
    const local = await projects.readProjects();
    const remote = await directory.readDirectory().catch(() => ({ hosts: [], entries: [] }));
    const active = new Set(remote.hosts.filter(h => h.connectionStatus === 'online').map(h => h.id));
    const list = local.flatMap(p => entries(p, false, true));
    for (const p of remote.entries) {
      if (p.projectId) list.push(...entries({ ...p, id: p.projectId }, true, active.has(p.hostId)));
    }
    return list;
  }
  async function resolve(root) {
    const entry = (await catalog()).find(p => p.remote && p.online && p.root === root);
    ensure(entry, changed);
    const { hostId, projectId } = entry;
    const file = files(hostId);
    ensure(file, changed);
    const current = (await projects.readProjects({ hostId })).find(p => p.id === projectId);
    ensure(
      current && entries({ ...current, hostId }, true, true).some(p => p.root === root && p.online),
      changed,
    );
    return { entry, file };
  }
  return {
    async catalog() {
      return (await catalog()).map(({ id, name, path, root, online, remote }) => ({
        id,
        name,
        path,
        root,
        online,
        remote,
      }));
    },
    async snapshot({ root, only }, signal) {
      const { entry, file } = await resolve(root);
      const fs = filesystem(entry.path);
      const result = [];
      let skipped = 0,
        visited = 0,
        total = 0;
      if (only !== undefined) ensure(eligible(only) && types.test(only), '只能跟进项目内的普通文本文件。');
      function live() {
        signal?.throwIfAborted();
        ensure(files(entry.hostId) === file, changed);
      }
      async function real(path) {
        live();
        return (await file.resolvePath({ path })) === path;
      }
      async function read(path, key) {
        if (!(await real(path))) {
          skipped++;
          return;
        }
        const chunk = await file.readTextFile({ path, offset: 0, length: 262144 });
        live();
        if (
          chunk.path !== path ||
          chunk.truncated ||
          chunk.isBinary ||
          chunk.offset !== 0 ||
          chunk.bytesRead !== chunk.totalBytes ||
          chunk.totalBytes > 262144 ||
          Buffer.byteLength(chunk.content) !== chunk.totalBytes ||
          chunk.content.includes('\uFFFD') ||
          chunk.content.includes('\0') ||
          sensitive(chunk.content)
        ) {
          ensure(!only, '文件过大或不适合跟进，已停止读取。');
          skipped++;
          return;
        }
        total += chunk.totalBytes;
        ensure(
          result.length < 600 && total <= 8 * 1024 * 1024,
          '远程项目超过 600 份文本或 8 MiB，请关联子项目。',
        );
        result.push([key, chunk.content]);
      }
      async function walk(path, prefix, depth) {
        if (depth > 16) {
          skipped++;
          return;
        }
        ensure(await real(path), '请在 ZCode 中关联真实项目目录，不支持链接。');
        const entries = await file.readdir({ path, includeHidden: false });
        live();
        for (const e of entries) {
          ensure(++visited <= 8000, '远程项目过大，请关联子项目。');
          const key = prefix + e.name;
          if (only && key !== only && !only.startsWith(key + '/')) continue;
          if (!e.name || /[\\/]/.test(e.name) || e.isSymbolicLink !== false || !eligible(key)) {
            ensure(!only, '目标文件可能是链接，已停止读取。');
            skipped++;
            continue;
          }
          const child = fs.join(path, e.name);
          ensure(e.path === child && fs.dirname(child) === path, changed);
          if (e.type === 'directory') await walk(child, key + '/', depth + 1);
          else if (e.type === 'file' && types.test(key)) await read(child, key);
          else skipped++;
        }
      }
      await walk(entry.path, '', 0);
      live();
      ensure((await resolve(root)).file === file, changed);
      return { files: result, skipped };
    },
  };
}
