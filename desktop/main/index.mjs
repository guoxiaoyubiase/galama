import {
  app,
  BaseWindow,
  BrowserWindow,
  nativeImage,
  ipcMain,
  shell,
  dialog,
  Notification,
  session,
  WebContentsView,
  clipboard,
} from 'electron';
import { existsSync } from 'node:fs';
import { lstat, writeFile, readFile } from 'node:fs/promises';
import { join, dirname, basename, extname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { randomUUID } from 'node:crypto';
import { poses } from '../shared/labels.mjs';
import { startHost } from './host-client.mjs';
import { webSurfaces } from './web-surfaces.mjs';
import { ensure, safeError } from '../shared/spec.mjs';

const user = process.env.LOCALAPPDATA || app.getPath('appData');
const root = join(user, 'Galama');
const dir = join(root, 'data'),
  base = dirname(fileURLToPath(import.meta.url));
const legacy = join(user, 'ZCode-Win7', '.zcode', 'cli', 'plugins', 'data', 'galama@galama-community');
const resources = process.resourcesPath;
const surfaces = webSurfaces({ BaseWindow, WebContentsView, session });
// Runs inside ZCode Desktop's main process. ZCode owns the app lifecycle,
// data profile, menu, shell windows and tray.
const hostEntry = pathToFileURL(join(base, '../renderer/index.html')).href;
let client,
  lastHost,
  requester,
  quitting = false;
let autoOpen = process.argv.includes('--galama');
const hosts = new Set(),
  visible = new Set(),
  drafts = new Map(),
  attachments = new Map();
// Unsent attachments and a bounded preview of recent sent ones stay in memory.
const sentFiles = new Map();
const windowHosts = new Map();
let recover,
  failures = [];
// Bootstrap a direct host-to-host port. Project contents never pass through
// the renderer or this main process.
export function windowReady(win, child) {
  if (quitting || win.isDestroyed()) return;
  const id = win.id;
  if (windowHosts.get(id) !== child) {
    windowHosts.set(id, child);
    child.once('exit', () => {
      if (windowHosts.get(id) === child) windowHosts.delete(id);
    });
  }
  client?.link(id, child);
}
let lastNotification;
const live = win => !!win && !win.isDestroyed() && !win.webContents.isDestroyed();
const host = () => (live(lastHost) ? lastHost : [...hosts].find(live));
const owner = () => (live(requester) ? requester : host());
function all() {
  return [...hosts].filter(live);
}
function deliver(name, value) {
  for (const win of all()) win.webContents.send('galama:' + name, value);
}
function authorized(event) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!live(win)) return;
  const url = event.senderFrame.url.split(/[?#]/)[0];
  if (url === hostEntry) return win;
}
const imageLimit = 5 * 1024 * 1024;
function stage(space, file, meta) {
  ensure(typeof space === 'string' && space.length === 36, '请重新打开对话。');
  ensure(attachments.has(space) || attachments.size < 4, '有四个对话保留着附件，请先发送或移除其中一个。');
  const info = { id: randomUUID(), name: file.name, ...meta };
  attachments.set(space, { info, file });
  refresh();
  return info;
}
function photo(space, bytes, name = '粘贴的图片.png') {
  ensure(
    bytes instanceof Uint8Array && bytes.byteLength > 8 && bytes.byteLength <= imageLimit,
    '请添加不超过 5 MiB 的 PNG 或 JPEG 图片。',
  );
  const data = Buffer.from(bytes);
  const png = data.readUInt32BE(0) === 0x89504e47;
  ensure(png || data.readUInt16BE(0) === 0xffd8, '只支持 PNG 和 JPEG 图片。');
  const image = nativeImage.createFromBuffer(data);
  const { width, height } = image.getSize();
  ensure(!image.isEmpty() && width * height <= 18000000, '图片无法读取或超过 1800 万像素。');
  const thumbnail = image.resize({ width: Math.min(384, width), quality: 'best' }).toDataURL();
  const clean = image.toPNG();
  ensure(clean.length <= 12 * 1024 * 1024, '图片解码后过大，请选择较小的图片。');
  return stage(
    space,
    { name, image: 'data:image/png;base64,' + clean.toString('base64') },
    { thumbnail, width, height },
  );
}
const iconPath = join(resources, 'galama.ico');
function show(win) {
  if (!live(win)) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function openMain() {
  const main = host();
  if (!main) return;
  show(main);
  main.webContents.send('galama:open');
}
function refresh() {
  if (!client || quitting) return;
  const reading = all().some(win => win.isFocused() && visible.has(win.id));
  client.call('visibility', reading).catch(() => {});
}
function inform(space) {
  if (quitting) return;
  const main = host();
  const title = '小狐娘',
    body = '有新的结果或提醒，点击查看。';
  const open = async () => {
    if (space) await client?.call('act', { action: 'switch', id: space }).catch(() => {});
    openMain();
    refresh();
  };
  try {
    if (!Notification.isSupported()) {
      main?.flashFrame(true);
      return;
    }
    lastNotification?.close();
    lastNotification = new Notification({ title, body, icon: iconPath, silent: true });
    lastNotification.on('click', open);
    lastNotification.on('failed', () => {
      if (live(main)) main.flashFrame(true);
    });
    lastNotification.show();
  } catch {
    if (live(main)) main.flashFrame(true);
  }
}
const device = {
  async pickFolder(startAt) {
    const selected = await dialog.showOpenDialog(owner(), {
      title: '选择要交给小狐娘处理的项目',
      properties: ['openDirectory'],
      defaultPath: typeof startAt === 'string' && /^[a-z]:[\\/]/i.test(startAt) ? startAt : undefined,
    });
    return selected.canceled ? null : selected.filePaths[0];
  },
  async attach(space) {
    const selected = await dialog.showOpenDialog(owner(), {
      title: '添加图片、文本、表格源数据或代码',
      properties: ['openFile'],
    });
    if (selected.canceled) return;
    const path = selected.filePaths[0];
    if (/\.(png|jpg|jpeg)$/i.test(path)) {
      const info = await lstat(path);
      ensure(info.isFile() && info.nlink === 1 && info.size <= imageLimit, '请添加不超过 5 MiB 的本地图片。');
      return photo(space, await readFile(path), basename(path));
    }
    const f = await client.call('selected', selected.filePaths[0]);
    return stage(space, f, { chars: f.content.length });
  },
  async openWeb(url) {
    await shell.openExternal(url);
  },
  async openFile(path) {
    const error = await shell.openPath(path);
    ensure(!error, '没有可用的关联程序，可选择预览或另存为。');
  },
  reveal(path) {
    shell.showItemInFolder(path);
  },
  async exportFile({ file, bytes }) {
    const suffix = extname(file.path);
    const name = basename(file.title).replace(/[<>:"/\\|?*\u0000-\u001f]/g, '-');
    const r = await dialog.showSaveDialog(owner(), {
      defaultPath: join(app.getPath('documents'), name),
      title: '另存一份新文件',
    });
    if (r.canceled) return;
    ensure(extname(r.filePath).toLowerCase() === suffix.toLowerCase(), '请保留原文件扩展名。');
    ensure(!existsSync(r.filePath), '已有同名文件，请换个文件名。');
    await writeFile(r.filePath, bytes, { flag: 'wx' });
    ensure((await readFile(r.filePath)).equals(bytes), '新文件未通过回读核对。');
    shell.showItemInFolder(r.filePath);
    return true;
  },
};
let thumbnails;
function portraits() {
  if (!thumbnails) {
    const images = {};
    for (const key of Object.keys(poses)) {
      if (key === 'auto') continue;
      const image = nativeImage.createFromPath(join(base, '../renderer/galama/art', key + '.png'));
      ensure(!image.isEmpty(), '形象文件读取失败，请核对安装包。');
      images[key] = image.resize({ height: 372, quality: 'best' }).toDataURL();
    }
    thumbnails = images;
  }
  return thumbnails;
}
async function command(input, win) {
  requester = win;
  input.windowId = win.id;
  const a = input.action;
  if (a === 'frame') {
    const active = () => live(win) && visible.has(win.id) && win.isVisible() && !win.isMinimized();
    if (!active()) return { hidden: true };
    const frame = await client.call('act', input);
    return active() ? frame : { hidden: true };
  }
  if (a === 'portraits') return portraits();
  if (a === 'seen' && (!win.isFocused() || !visible.has(win.id))) return false;
  if (a === 'attach') return device.attach(input.space);
  if (a === 'draft') {
    ensure(typeof input.text === 'string' && input.text.length <= 7000, '草稿过长。');
    ensure(typeof input.space === 'string' && input.space.length === 36, '对话无效。');
    if (input.text) drafts.set(input.space, input.text);
    else drafts.delete(input.space);
    for (const other of all())
      if (other !== win) other.webContents.send('galama:draft', { space: input.space, text: input.text });
    return;
  }
  if (a === 'snapshot') {
    const result = await client.call('act', input);
    const uploads = input.mini
      ? []
      : [...sentFiles.values()].filter(i => i.space === result.space.id).map(i => i.meta);
    return {
      ...result,
      draft: drafts.get(result.space.id) || '',
      attachment: attachments.get(result.space.id)?.info,
      uploads,
    };
  }
  if (a === 'sentFile' || a === 'reuseFile') {
    const item = sentFiles.get(input.id);
    ensure(item && item.space === input.space, '附件已从内存释放，请重新添加。');
    if (a === 'reuseFile') return stage(item.space, item.file, item.info);
    return { ...item.meta, image: item.file.image, content: item.file.content };
  }
  if (a === 'send') {
    const cached = input.attachment && attachments.get(input.space);
    if (input.attachment) ensure(cached?.info.id === input.attachment, '附件已过期，请重新添加。');
    const { id: result, n } = await client.call('send', { input, file: cached?.file });
    if (cached) attachments.delete(input.space);
    if (cached && cached.info.id === input.attachment) {
      const { id, ...info } = cached.info;
      const file = cached.file;
      const size = file.image ? Buffer.byteLength(file.image, 'ascii') : Buffer.byteLength(file.content);
      const meta = {
        id,
        ts: Date.now(),
        n,
        title: info.name,
        thumbnail: info.thumbnail,
      };
      sentFiles.set(id, { space: input.space, file, info, meta, size });
      while (
        sentFiles.size > 12 ||
        [...sentFiles.values()].reduce((sum, f) => sum + f.size, 0) > 36 * 1024 * 1024
      ) {
        sentFiles.delete(sentFiles.keys().next().value);
      }
      refresh();
    }
    if (!drafts.get(input.space) || drafts.get(input.space).trim() === input.goal.trim()) {
      drafts.delete(input.space);
      for (const other of all())
        if (other !== win) other.webContents.send('galama:draft', { space: input.space, text: '' });
    }
    return result;
  }
  if (a === 'dropAttachment') {
    if (input.id && input.id === attachments.get(input.space)?.info.id) {
      attachments.delete(input.space);
      refresh();
    }
    return;
  }
  if (a === 'copy') {
    clipboard.writeText(await client.call('act', input));
    return;
  }
  return client.call('act', input);
}
function start() {
  if (client) return client.ready;
  clearTimeout(recover);
  ensure(!quitting, 'ZCode 正在退出。');
  const instance = startHost({
    base: app.getAppPath(),
    init: { dir, legacy, resources, exe: process.execPath },
    methods: {
      web: surfaces.web,
      pickFolder: device.pickFolder,
      openFile: device.openFile,
      openWeb: device.openWeb,
      reveal: device.reveal,
      exportFile: device.exportFile,
    },
    onEvent(name, data) {
      if (quitting || client !== instance) return;
      if (name === 'notify') inform(data);
      if (name === 'update') deliver('update', data);
      if (name === 'pick' && live(requester)) requester.webContents.send('galama:pick', data);
    },
    onExit(planned) {
      if (client !== instance) return;
      client = null;
      surfaces.clear();
      if (!quitting && !planned) {
        // Restore proactive follow-up even if the user is on another page.
        // Running work is marked interrupted by Store, never replayed.
        failures = failures.filter(time => Date.now() - time < 60000);
        failures.push(Date.now());
        if (failures.length <= 3)
          recover = setTimeout(
            () => {
              if (!client && !quitting)
                start()
                  .then(refresh)
                  .catch(() => {});
            },
            500 * 2 ** (failures.length - 1),
          );
        deliver('update', { busy: false, unread: true, mini: false });
      }
    },
  });
  client = instance;
  for (const [id, child] of windowHosts) instance.link(id, child);
  return instance.ready;
}
ipcMain.on('galama:ready', async event => {
  const win = authorized(event);
  if (!win || quitting) return;
  if (!hosts.has(win)) {
    hosts.add(win);
    const id = win.id;
    win.once('closed', () => {
      hosts.delete(win);
      visible.delete(id);
      refresh();
    });
    win.on('focus', () => {
      lastHost = win;
      refresh();
    });
    win.on('blur', refresh);
  }
  lastHost = win;
  try {
    await start();
    refresh();
  } catch {
    dialog.showErrorBox('小狐娘', '本机数据初始化失败，请核对磁盘和版本。ZCode 其他功能仍可使用。');
  }
  if (autoOpen) {
    autoOpen = false;
    win.webContents.send('galama:open');
  }
});
ipcMain.on('galama:visible', (event, value) => {
  const win = authorized(event);
  if (!win || !hosts.has(win) || quitting) return;
  if (value) {
    visible.add(win.id);
    lastHost = win;
  } else visible.delete(win.id);
  refresh();
});
for (const name of ['action', 'image']) {
  ipcMain.handle('galama:' + name, async (event, input) => {
    try {
      const win = authorized(event);
      ensure(!quitting && win && hosts.has(win), '请在 ZCode 中打开小狐娘。');
      await start();
      if (name === 'image') {
        const label =
          typeof input.name === 'string' &&
          /^[^\\/:*?"<>|\x00-\x1f]{1,144}\.(png|jpeg|jpg)$/i.test(input.name)
            ? input.name
            : undefined;
        return { ok: true, value: photo(input.space, input.bytes, label) };
      }
      ensure(input && JSON.stringify(input).length < 32000, '请求过长。');
      return { ok: true, value: await command(input, win) };
    } catch (e) {
      return { ok: false, error: safeError(e) };
    }
  });
}
app.on('second-instance', (_e, argv) => {
  if (!argv.includes('--galama')) return;
  if (host()) openMain();
  else autoOpen = true;
});
app.once('will-quit', () => {
  quitting = true;
  clearTimeout(recover);
  lastNotification?.close();
  surfaces.clear();
  client?.close().catch(() => {});
});
