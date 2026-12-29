import {
  mkdir,
  lstat,
  readFile,
  realpath,
  readdir,
  open,
  rename,
  unlink,
  writeFile,
  copyFile,
} from 'node:fs/promises';
import { dirname, join, relative, resolve, isAbsolute, parse, sep, extname, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { textFile, textLimit, documentName, documentLimit } from '../shared/attachments.mjs';
import { ensure, relativeFile } from '../shared/spec.mjs';
import { digest, sensitive } from '../shared/content.mjs';

import { remoteProject, privateName, types, eligible, maxFile, canDisplay } from '../shared/scope.mjs';
export const canOpen = file => /\.(?:txt|md|docx|xlsx)$/i.test(file);
export function inside(base, file) {
  const rel = relative(base, file);
  return !!rel && rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel);
}
export async function folder(path) {
  ensure(
    typeof path === 'string' &&
      isAbsolute(path) &&
      parse(path).root !== resolve(path) &&
      !/^[\\/]{2}/.test(path) &&
      (await lstat(path)).isDirectory(),
    '请选一个本地项目子目录。',
  );
  const real = await realpath(path);
  ensure(relative(real, path) === '' && !/^[\\/]{2}/.test(real), '请使用本地真实目录。');
  return real;
}
export async function projectFolder(path, data) {
  const real = await folder(path);
  ensure(!inside(real, data) && !inside(data, real) && relative(real, data) !== '', '请选取独立的项目目录。');
  return real;
}
export async function folderStamp(root) {
  const info = await lstat(root, { bigint: true });
  return digest([root, info.dev, info.ino, info.birthtimeNs].join('\n'));
}
export async function target(root, name, { create = false, missing = false } = {}) {
  const base = await folder(root);
  const parts = relativeFile(name).split('/');
  let file = base;
  for (let i = 0; i < parts.length; i++) {
    file = join(file, parts[i]);
    const last = i === parts.length - 1;
    if (!last && create)
      await mkdir(file).catch(e => {
        if (e.code !== 'EEXIST') throw e;
      });
    let stat;
    try {
      stat = await lstat(file);
    } catch (e) {
      if (e.code === 'ENOENT' && missing) return { file: join(base, ...parts) };
      throw e;
    }
    ensure(
      !stat.isSymbolicLink() && (last ? stat.isFile() && stat.nlink === 1 : stat.isDirectory()),
      '文件类型或链接不受支持。',
    );
    const real = await realpath(file);
    ensure(inside(base, real) && !relative(real, file), '文件位置已变化。');
    if (last) return { file, stat };
  }
}
export async function bytesAt(file, stat, limit = maxFile) {
  ensure(stat?.isFile() && stat.nlink === 1 && stat.size <= limit, '文件过大或路径已变化。');
  const fh = await open(file, 'r');
  try {
    const info = await fh.stat();
    ensure(
      info.dev === stat.dev && info.ino === stat.ino && info.size === stat.size && info.nlink === 1,
      '文件已改变。',
    );
    const bytes = Buffer.alloc(info.size + 1);
    const read = await fh.read(bytes, 0, bytes.length, 0);
    ensure(read.bytesRead === info.size, '读取时文件已改变。');
    return bytes.subarray(0, read.bytesRead);
  } finally {
    await fh.close();
  }
}
export function asText(bytes) {
  const content = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  ensure(!content.includes('\0'), '仅支持 UTF-8 文本。');
  return content;
}
export async function selectedText(path, native) {
  ensure(!/^[\\/]{2}/.test(path), '请选择本地文件。');
  const name = basename(path);
  const extract = documentName.test(name);
  const bytes = await bytesAt(path, await lstat(path), extract ? documentLimit : textLimit);
  return extract ? native.document(name, bytes) : textFile(name, bytes);
}
// Build an input snapshot. No dotfiles, symlinks, hard links, dependencies,
// executable project hooks or generated caches enter the detached CLI profile.
export async function scan(root, destination, signal) {
  const files = new Map();
  const base = await folder(root);
  let total = 0,
    visited = 0,
    skipped = 0;
  async function walk(dir, prefix, depth) {
    if (depth > 16) {
      skipped++;
      return;
    }
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      signal?.throwIfAborted();
      ensure(++visited <= 18000, '项目过大，请关联更小的子目录。');
      const key = prefix + entry.name;
      if (entry.isSymbolicLink() || !eligible(key)) {
        skipped++;
        continue;
      }
      const file = join(dir, entry.name);
      if (entry.isDirectory()) {
        if (!(await lstat(file)).isDirectory() || relative(await realpath(file), file) !== '') {
          skipped++;
          continue;
        }
        await walk(file, key + '/', depth + 1);
        continue;
      }
      if (!entry.isFile() || !types.test(key)) {
        skipped++;
        continue;
      }
      const info = await lstat(file);
      if (!info.isFile() || info.nlink !== 1 || info.size > maxFile) {
        skipped++;
        continue;
      }
      const bytes = await bytesAt(file, info);
      let content;
      try {
        content = asText(bytes);
      } catch {
        skipped++;
        continue;
      }
      if (sensitive(content)) {
        skipped++;
        continue;
      }
      total += bytes.length;
      ensure(
        total <= 24 * 1024 * 1024 && files.size < 2400,
        '项目超过 24 MiB 或 2400 个文本文件，请选取子目录。',
      );
      if (destination) {
        const to = join(destination, key);
        ensure(to.length < 248, '工作副本路径过长，请缩短项目内路径。');
        await mkdir(dirname(to), { recursive: true });
        await writeFile(to, bytes, { flag: 'wx' });
      }
      files.set(key, {
        digest: digest(bytes),
        size: bytes.length,
        ...(destination ? { source: content } : {}),
      });
    }
  }
  await walk(base, '', 0);
  return { files, skipped, total };
}
export async function verifiedFile(row) {
  ensure(row && isAbsolute(row.path) && canDisplay(row.path), '未找到可查看的文件。');
  const meta = typeof row.meta === 'string' ? JSON.parse(row.meta) : row.meta;
  if (meta?.root) {
    const current = await target(meta.root, meta.relative);
    ensure(!relative(current.file, row.path), '原交付位置已改变。');
  }
  const f = await bytesAt(row.path, await lstat(row.path), 6 * maxFile);
  ensure(digest(f) === row.digest, '文件已在其他程序中改变，请从文件夹核对。');
  return f;
}
export async function previewFile(row) {
  const bytes = await verifiedFile(row);
  const meta = JSON.parse(row.meta);
  const content = types.test(row.path) ? asText(bytes) : meta.preview;
  let previous;
  if (meta.project && !remoteProject(meta.project) && meta.base) {
    try {
      const current = await target(meta.project, meta.relative);
      const was = await bytesAt(current.file, current.stat);
      if (digest(was) === meta.base) previous = asText(was).slice(0, 55000);
    } catch {
      /* Conflicts are checked again at application time. */
    }
  }
  return {
    content: content?.slice(0, 55000),
    previous,
    clipped: content?.length > 55000,
    format: meta.format || extname(row.path).slice(1),
  };
}
export async function applyFile(dir, row, expectedRoot) {
  const meta = JSON.parse(row.meta);
  ensure(
    meta.project &&
      !remoteProject(meta.project) &&
      meta.project === expectedRoot &&
      meta.changed &&
      !meta.applied,
    '此文件不能写回当前项目。',
  );
  const data = await verifiedFile(row);
  const old = await target(meta.project, meta.relative, { missing: true, create: true });
  const checkOld = async () => {
    const current = await target(meta.project, meta.relative, { missing: true });
    ensure(
      (current.stat ? digest(await bytesAt(current.file, current.stat)) : null) === meta.base,
      '原文件在后台工作期间已变化。已保留两份内容，请手动合并。',
    );
  };
  await checkOld();
  if (!old.stat) await writeFile(old.file, data, { flag: 'wx' });
  else {
    const backup = join(dir, 'backups', row.id, meta.relative);
    await mkdir(dirname(backup), { recursive: true });
    await copyFile(old.file, backup, constants.COPYFILE_EXCL);
    ensure(digest(await readFile(backup)) === meta.base, '备份校验未通过，项目未修改。');
    const tmp = join(dirname(old.file), '.galama-' + randomUUID() + '.tmp');
    await writeFile(tmp, data, { flag: 'wx' });
    try {
      await checkOld();
      await rename(tmp, old.file);
    } catch (e) {
      await unlink(tmp).catch(() => {});
      throw e;
    }
    meta.backup = backup;
  }
  ensure(digest(await readFile(old.file)) === row.digest, '写入后核对失败，请检查文件。');
  return { ...meta, applied: true };
}
function buildStamp(result, since, data, start) {
  // Truncating and rewriting a file can keep its identity AND increase its
  // length. Only advance the cursor after matching the previous tail.
  const tail = end => digest(data.subarray(Math.max(0, end - 1024), end));
  result.tail = tail(data.length);
  const offset = (since?.size || 0) - start;
  const append =
    since?.identity === result.identity && offset > 0 && offset < data.length && since.tail === tail(offset);
  const incoming = data.subarray(append ? Math.max(0, offset - (since.partial || 0)) : 0);
  const lines = incoming.toString('utf8').split(/\r?\n/);
  const fail =
    /\b(build failed|compilation failed|fatal error|build failure|error [A-Z]+\d+|exit code [1-9]\d*|npm err!)\b|构建失败|编译失败/i;
  const pass =
    /\b(build (succeeded|successful|success|completed successfully)|compiled successfully|exit code 0)\b|构建成功|编译成功/i;
  const last = lines.at(-1);
  if (last && !fail.test(last) && !pass.test(last)) result.partial = Math.min(512, Buffer.byteLength(last));
  if (!since || (since.tail === result.tail && since.size === result.size)) return result;
  const match = lines.filter(s => fail.test(s) || pass.test(s)).at(-1);
  if (match) {
    result.build = fail.test(match) ? 'failure' : 'success';
    result.segment = digest(data);
    result.evidence = sensitive(match) ? '日志中包含敏感内容，已省略。' : match.slice(0, 220);
  }
  return result;
}

// Check the same bounded log region the watcher actually examined. A few
// trailing diagnostic lines are fine, a new outcome supersedes the trigger.
export function verifyBuildTrigger(trigger, bytes) {
  ensure(
    bytes &&
      bytes.length >= trigger.size &&
      trigger.size > 0 &&
      digest(bytes.subarray(Math.max(0, trigger.size - 32768), trigger.size)) === trigger.segment,
    '本次构建日志已更新或无法读取，未启动修订。请核对最新日志。',
  );
  if (bytes.length > trigger.size) {
    const newer = buildStamp({ size: bytes.length }, {}, bytes.subarray(trigger.size), trigger.size);
    ensure(!newer.build, '已出现更新的构建结果，未按旧日志修订。');
  }
}

// Use the same authority and exact relative filename for a review and
// every later step that consumes its evidence. Never return a fresher
// source under an old result's name.
export async function projectEvidence(root, file, hash, signal, remoteSnapshot, trigger) {
  const changed = '前序资料已改变，请重新读取并核对后再汇总。';
  signal?.throwIfAborted();
  ensure(eligible(file) && types.test(file), changed);
  let bytes;
  if (remoteProject(root)) {
    ensure(remoteSnapshot, changed);
    const source = await remoteSnapshot(root, signal, file);
    ensure(source.files.length === 1 && source.files[0][0] === file, changed);
    bytes = Buffer.from(source.files[0][1]);
  } else {
    const item = await target(root, file, { missing: true });
    ensure(item.stat, changed);
    bytes = await bytesAt(item.file, item.stat);
  }
  signal?.throwIfAborted();
  if (trigger?.file === file) verifyBuildTrigger(trigger, bytes);
  else ensure(digest(bytes) === hash, changed);
  return asText(bytes);
}
export async function readSnapshot(root, scratch, snapshot, signal) {
  ensure(typeof snapshot === 'function', '当前未连接 ZCode 项目服务。');
  const { files, skipped } = await snapshot(root, signal);
  ensure(Array.isArray(files) && files.length <= 600, '远程快照无效。');
  const result = new Map();
  let total = 0;
  for (const [key, content] of files) {
    signal?.throwIfAborted();
    ensure(
      typeof key === 'string' &&
        eligible(key) &&
        types.test(key) &&
        typeof content === 'string' &&
        !sensitive(content),
      '远程文件不符合筛选范围。',
    );
    const bytes = Buffer.from(content);
    total += bytes.length;
    ensure(total <= 8 * 1024 * 1024 && bytes.length <= 262144, '远程快照已超过限制。');
    const { file } = await target(scratch, key, { missing: true, create: true });
    ensure(file.length < 248, '工作副本路径过长。');
    await writeFile(file, bytes, { flag: 'wx' });
    result.set(key, { digest: digest(bytes), size: bytes.length, source: content });
  }
  return { files: result, total, skipped };
}
export async function watchStamp(root, name, since, explain = false, build = true, remoteSnapshot, signal) {
  if (remoteProject(root)) {
    const { files } = await remoteSnapshot(root, signal, name);
    if (!files.length) return { signature: '-', size: 0 };
    const [key, content] = files[0];
    ensure(key === name && eligible(name) && types.test(name) && !sensitive(content), '跟进文件已发生变化。');
    const bytes = Buffer.from(content),
      signature = digest(bytes);
    if (signature === since?.signature) return since;
    const result = { signature, size: bytes.length, identity: root + '/' + name };
    if (explain) {
      result.hash = signature;
      result.sample =
        content.length > 18000 ? content.slice(0, 9000) + '\n[…省略中段…]\n' + content.slice(-9000) : content;
    }
    const start = Math.max(0, bytes.length - 32768);
    return build ? buildStamp(result, since, bytes.subarray(start), start) : result;
  }
  const { file, stat } = await target(root, name, { missing: true });
  if (!stat) return { signature: '-', size: 0 };
  const result = {
    signature: [stat.dev, stat.ino, stat.mtimeMs, stat.size].join('.'),
    size: stat.size,
    identity: String(stat.ino),
  };
  if (explain && (!since || result.signature !== since.signature)) {
    ensure(types.test(name) && !privateName.test(basename(name)), '只支持跟进普通文本文件。');
    const bytes = await bytesAt(file, stat);
    const source = asText(bytes);
    ensure(!sensitive(source), '文件可能包含敏感信息，已暂停内容分析。');
    result.hash = digest(bytes);
    result.sample =
      source.length > 18000 ? source.slice(0, 9000) + '\n[…省略中段…]\n' + source.slice(-9000) : source;
  }
  if (build && result.signature !== since?.signature) {
    ensure(/\.(log|txt|out|md)$/i.test(name), '构建日志需要是普通文本。');
    const start = Math.max(0, stat.size - 32768);
    const handle = await open(file, 'r');
    try {
      const ref = await handle.stat();
      ensure(ref.ino === stat.ino && ref.nlink === 1, '日志已被更换。');
      const data = Buffer.alloc(stat.size - start);
      const { bytesRead } = await handle.read(data, 0, data.length, start);
      if (bytesRead !== data.length) return since || result;
      return buildStamp(result, since, data, start);
    } finally {
      await handle.close();
    }
  }
  return result;
}

// Trim long unchanged regions before asking the model to explain an update.
export function difference(before, after) {
  const prior = before?.sample || '',
    current = after?.sample || '';
  let start = 0,
    end = 0;
  while (start < prior.length && prior[start] === current[start]) start++;
  if (start === prior.length && start === current.length) return;
  while (end < Math.min(prior.length, current.length) - start && prior.at(-1 - end) === current.at(-1 - end))
    end++;
  const extract = s => s.slice(Math.max(0, start - 160), Math.min(start + 4800, s.length - end + 160));
  return {
    before: extract(prior),
    after: extract(current),
    partial: prior.includes('…省略中段…') || current.includes('…省略中段…'),
  };
}
