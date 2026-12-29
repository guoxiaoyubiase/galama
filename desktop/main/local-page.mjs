// Render an explicitly selected HTML document. Keep its path and source in
// the main process. The host sees the basename and manual quotations only.
import { lstat, open, realpath } from 'node:fs/promises';
import { basename, isAbsolute, relative } from 'node:path';
import { attachmentName } from '../shared/attachments.mjs';
import { ensure, InputError } from '../shared/spec.mjs';
import { openOffline } from './web-page.mjs';

const maxHtml = 1024 * 1024;
export async function readHtml(path) {
  ensure(
    typeof path === 'string' && isAbsolute(path) && !/^(?:\\\\|\/\/)/.test(path) && /\.html?$/i.test(path),
    '请选择本机 HTML 或 HTM 文件。',
  );
  const name = attachmentName(basename(path));
  const message = '请选择不超过 1 MiB 的普通 UTF-8 网页文件。';
  try {
    const info = await lstat(path);
    ensure(
      info.isFile() &&
        info.size > 0 &&
        info.size <= maxHtml &&
        !info.isSymbolicLink() &&
        relative(path, await realpath(path)) === '',
      message,
    );
    const handle = await open(path, 'r');
    try {
      const stat = await handle.stat();
      ensure(
        stat.isFile() && stat.ino === info.ino && stat.dev === info.dev && stat.size === info.size,
        message,
      );
      const bytes = Buffer.alloc(stat.size + 1);
      const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0);
      ensure(bytesRead === stat.size, message);
      const html = new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, bytesRead));
      ensure(html.trim() && !html.includes('\0'), message);
      return { name, html };
    } finally {
      await handle.close();
    }
  } catch {
    throw new InputError(message);
  }
}

export async function localPage(context, request, signal) {
  const path = await context.chooseHtml(request.windowId);
  if (!path) return;
  signal.throwIfAborted();
  const { name, html } = await readHtml(path);
  const host = await openOffline(context, html, request.mobile === true, signal);
  try {
    await host.navigate(host.url);
    host.expose();
    return {
      get mobile() {
        return host.mobile;
      },
      frame: host.frame,
      // Never supply a file URL, page body, DOM, form values or tool choices.
      observe: () => ({ title: name }),
      browse: (op, value) => host.browse(host.url, op, value),
      dispose: host.dispose,
    };
  } catch (error) {
    await host.dispose();
    throw error;
  }
}
