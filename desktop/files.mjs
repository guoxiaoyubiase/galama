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
import { ensure, relativeFile } from './lib/spec.js';
import { digest, sensitive } from './store.mjs';

const skip =
  /^(node_modules|venv|dist|cache|build|vendor|out|bin|obj|target|__pycache__|coverage|logs|AppData|Windows|Program Files.*|ProgramData|System Volume Information|\$Recycle.Bin)$/i;
const types =
  /\.(?:txt|md|rst|csv|tsv|log|json|jsonc|xml|toml|yaml|yml|py|c|cc|cpp|h|hpp|java|kt|go|rs|rb|php|cs|vue|ts|tsx|mjs|cjs|jsx?|html|css|scss|less|sql|ps1|sh|bat|cmd|zig|svelte|swift|r|tex)$/i;
const privateName =
  /^(\.|~|AGENTS\.md$|CLAUDE\.md$|GEMINI\.md$|(?:credentials?|private|apikeys?|secrets?|tokens?|passwords?|auth|cookies?|config\.local|provider_config|sessions?)(\.|$)|.*(?:\.min\.js|\.min\.css|\.map)$)/i;
const maxFile = 1024 * 1024;
export const canDisplay = file => types.test(file) || /\.(?:xlsx|docx)$/i.test(file);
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
export async function selectedText(path) {
  const id = relativeFile(basename(path));
  ensure(types.test(id) && !privateName.test(id), '请选取普通文本或代码文件。');
  const content = asText(await bytesAt(path, await lstat(path), 96 * 1024));
  ensure(content.length <= 42000 && !sensitive(content), '文件可能含凭证或超过 42,000 字，未发送。');
  return { name: id, content };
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
      if (entry.isSymbolicLink() || privateName.test(entry.name) || skip.test(entry.name) || key.length > 154) {
        skipped++;
        continue;
      }
      try {
        relativeFile(key);
      } catch {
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
  if (meta.project && meta.base) {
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
    meta.project && meta.project === expectedRoot && meta.changed && !meta.applied,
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
export async function watchStamp(root, name, since, explain = false, build = true) {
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
  if (build && since && result.signature !== since.signature) {
    ensure(/\.(log|txt|out|md)$/i.test(name), '构建日志需要是普通文本。');
    const cursor = since.identity === result.identity && since.size < stat.size ? since.size : 0;
    const start = Math.max(cursor, stat.size - 32768);
    const handle = await open(file, 'r');
    try {
      const ref = await handle.stat();
      ensure(ref.ino === stat.ino && ref.nlink === 1, '日志已被更换。');
      const data = Buffer.alloc(stat.size - start);
      const { bytesRead } = await handle.read(data, 0, data.length, start);
      const lines = data.subarray(0, bytesRead).toString('utf8').split(/\r?\n/);
      const fail =
        /\b(build failed|compilation failed|fatal error|build failure|error [A-Z]+\d+|exit code [1-9]\d*|npm err!)\b|构建失败|编译失败/i;
      const pass =
        /\b(build (succeeded|successful|success|completed successfully)|compiled successfully|exit code 0)\b|构建成功|编译成功/i;
      const match = lines.filter(s => fail.test(s) || pass.test(s)).at(-1);
      if (match) {
        result.build = fail.test(match) ? 'failure' : 'success';
        result.evidence = sensitive(match) ? '日志中包含敏感内容，已省略。' : match.slice(0, 220);
      }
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
