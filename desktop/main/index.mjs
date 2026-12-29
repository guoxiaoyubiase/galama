import { createPet } from './pet.mjs';
import { nativeBrowser } from './native-browser.mjs';
import {
  app,
  BaseWindow,
  screen,
  globalShortcut,
  Menu,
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
import { attachmentCache } from './attachments.mjs';
import {
  imageLimit,
  photoName,
  textFile,
  fileLimit,
  attachmentName,
  documentName,
  documentLimit,
} from '../shared/attachments.mjs';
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
const surfaces = webSurfaces({
  BaseWindow,
  WebContentsView,
  session,
  async chooseHtml(id) {
    const win = all().find(item => item.id === id);
    const active = () => live(win) && visible.has(id) && win.isVisible() && !win.isMinimized();
    ensure(active() && win.isFocused(), '请在当前小狐娘窗口选择本机网页。');
    const result = await dialog.showOpenDialog(win, {
      title: '仅在本机预览 HTML',
      filters: [{ name: 'HTML 网页', extensions: ['html', 'htm'] }],
      properties: ['openFile', 'dontAddToRecent'],
    });
    if (!result.canceled && result.filePaths.length === 1 && active()) return result.filePaths[0];
  },
});
// Runs inside ZCode Desktop's main process. ZCode owns the app lifecycle,
// data profile, menu, shell windows and tray.
const hostEntry = pathToFileURL(join(base, '../renderer/index.html')).href;
let client,
  lastHost,
  requester,
  quitting = false;
let autoOpen = process.argv.includes('--galama');
const themes = new WeakMap();
const hosts = new Set(),
  visible = new Set(),
  drafts = new Map(),
  attachments = attachmentCache();
const sentFiles = attachments.sent;
const windowHosts = new Map();
const browser = nativeBrowser((id, show) => client?.call('browserVisibility', { id, show }).catch(() => {}));
export function newBrowserTab(owner, tab, viewport, prepare) {
  // A preview failure cannot disrupt the native guest.
  try {
    browser.opened(owner, tab, viewport, prepare);
  } catch {}
}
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
const pet = createPet({
  BaseWindow,
  WebContentsView,
  screen,
  ipcMain,
  globalShortcut,
  Menu,
  base,
  open: openMain,
  stop: token => client.call('stopControl', token),
  save: point => client.call('petPosition', point),
  call: async input => {
    if (input.action === 'portrait') return portrait(input.key);
    const win = host();
    ensure(win && client && !quitting, '当前桌面已关闭。');
    return command(input, win, true);
  },
});
function all() {
  return [...hosts].filter(live);
}
function deliver(name, value) {
  if (name === 'update') {
    pet.set(value);
    const { busy, unread, mini } = value;
    value = { busy, unread, mini };
  } else if (name === 'draft') pet.send(name, value);
  for (const win of all()) win.webContents.send('galama:' + name, value);
}
function authorized(event) {
  if (!event.senderFrame || event.senderFrame !== event.sender.mainFrame) return;
  const win = BrowserWindow.fromWebContents(event.sender);
  if (!live(win)) return;
  const url = event.senderFrame.url.split(/[?#]/)[0];
  if (url === hostEntry) return win;
}
function stage(space, entries) {
  const info = attachments.add(space, entries);
  refresh();
  return info;
}
const documentFile = (file, source) => ({
  file,
  meta: { chars: file.content.length, extracted: source && documentName.test(source) ? source : undefined },
});
function retainedEntry(stored) {
  const file = { name: stored.title };
  if (!stored.image) return documentFile({ ...file, content: stored.content });
  file.image = stored.image;
  const img = nativeImage.createFromDataURL(stored.image);
  ensure(!img.isEmpty(), '这张图片已不可用。');
  return {
    file,
    meta: {
      ...img.getSize(),
      thumbnail: img.resize({ width: Math.min(384, img.getSize().width) }).toDataURL(),
    },
  };
}
function photo(bytes, name) {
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
  return {
    file: { name, image: 'data:image/png;base64,' + clean.toString('base64') },
    meta: { thumbnail, width, height },
  };
}
const iconPath = join(resources, 'galama.ico');
function show(win) {
  if (!live(win)) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function openMain(detail) {
  const main = host();
  if (!main) return;
  show(main);
  main.webContents.send('galama:open', detail);
}
function refresh() {
  if (!client || quitting) return;
  const reading = all().some(win => win.isFocused() && visible.has(win.id));
  client.call('visibility', reading).catch(() => {});
}
function inform({ space, detail, type }) {
  if (quitting) return;
  const main = host();
  // Keep lock-screen notifications generic. The actual title, answer
  // and any pending decision stay in the correct conversation.
  const title = '小狐娘';
  const body =
    {
      decision: '有任务需要你确认，点击查看。',
      result: '有新的任务进展，点击查看。',
      reminder: '有一项提醒到期了，点击查看。',
      reply: '有一条新回复，点击查看。',
    }[type] || '有新的结果或提醒，点击查看。';
  const open = async () => {
    if (quitting || !client) return;
    try {
      if (space) await client.call('act', { action: 'switch', id: space });
      openMain(detail);
    } catch {
      openMain();
    }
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
      title: startAt?.mode === 'register' ? '选择要添加到 ZCode 左侧的文件夹' : '选择要交给小狐娘处理的项目',
      properties: ['openDirectory'],
      defaultPath: typeof startAt === 'string' && /^[a-z]:[\\/]/i.test(startAt) ? startAt : undefined,
    });
    return selected.canceled ? null : selected.filePaths[0];
  },
  async attach(space) {
    const selected = await dialog.showOpenDialog(owner(), {
      title: '添加图片、PDF、Office 文档、文本或代码',
      properties: ['openFile', 'multiSelections'],
    });
    if (selected.canceled) return;
    ensure(selected.filePaths.length <= fileLimit, '一条消息最多添加 6 份附件。');
    const entries = [];
    for (const path of selected.filePaths) {
      const name = attachmentName(basename(path));
      if (photoName.test(name)) {
        ensure(!/^[\\/]{2}/.test(path), '请选择本地图片。');
        const info = await lstat(path);
        ensure(
          info.isFile() && info.nlink === 1 && info.size <= imageLimit,
          '请添加不超过 5 MiB 的本地图片。',
        );
        entries.push(photo(await readFile(path), name));
      } else entries.push(documentFile(await client.call('selected', path), name));
    }
    return stage(space, entries);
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
async function portrait(key) {
  ensure(typeof key === 'string' && Object.hasOwn(poses, key) && key !== 'auto', '未知的形象。');
  const path = join(base, '../renderer/galama/art', key + '.png');
  return 'data:image/png;base64,' + (await readFile(path, 'base64'));
}
async function command(input, win, fromPet = false) {
  requester = win;
  input.windowId = win.id;
  const a = input.action;
  if (a === 'frame') {
    const active = () => live(win) && visible.has(win.id) && win.isVisible() && !win.isMinimized();
    if (!active()) return { hidden: true };
    const frame = await client.call('act', input);
    return active() ? frame : { hidden: true };
  }
  if (a === 'seen' && (!win.isFocused() || !visible.has(win.id))) return false;
  if (a === 'sessions' && (input.op === 'answer' || input.op === 'nativeReview'))
    ensure(
      live(win) && visible.has(win.id) && win.isVisible() && !win.isMinimized() && win.isFocused(),
      '请在当前小狐娘窗口核对请求。',
    );
  if (a === 'checkpoints' && ['reset', 'restore'].includes(input.op)) {
    const result = await client.call('act', input);
    browser.clear();
    attachments.clear();
    drafts.clear();
    refresh();
    return result;
  }
  if (a === 'dropAsset') {
    const result = await client.call('act', input);
    sentFiles.delete(input.id);
    refresh();
    return result;
  }
  if (a === 'attach') return device.attach(input.space);
  if (a === 'draft') {
    ensure(typeof input.text === 'string' && input.text.length <= 7000, '草稿过长。');
    ensure(typeof input.space === 'string' && input.space.length === 36, '对话无效。');
    if (input.text) drafts.set(input.space, input.text);
    else drafts.delete(input.space);
    const change = { space: input.space, text: input.text };
    if (!fromPet) pet.send('draft', change);
    for (const other of all()) if (other !== win || fromPet) other.webContents.send('galama:draft', change);
    return;
  }
  if (a === 'snapshot') {
    const result = await client.call('act', input);
    const uploads = input.mini
      ? []
      : [...sentFiles.values()].filter(i => i.space === result.space.id).map(i => i.meta);
    const unique = new Map(uploads.map(u => [u.id, u]));
    if (!input.mini)
      for (const file of result.uploads || []) unique.set(file.id, { ...unique.get(file.id), ...file });
    return {
      ...result,
      ...(fromPet ? { hostTheme: themes.get(win) } : {}),
      draft: drafts.get(result.space.id) || '',
      attachment: attachments.get(result.space.id),
      uploads: [...unique.values()],
    };
  }
  if (a === 'recoverTurn') {
    const { space } = input;
    const { n, goal, reference, files } = await client.call('act', input);
    ensure(!drafts.has(space) && !attachments.get(space), '输入框已有草稿，请先处理。');
    const entries = files.map(f => {
      if (f.saved) return retainedEntry(f);
      const item = f.id
        ? sentFiles.get(f.id)
        : [...sentFiles.values()].find(x => x.meta.n === n && x.space === space);
      ensure(
        item && !item.meta.saved && item.space === space && item.meta.n === n && item.info.name === f.title,
        '这组附件已经释放或移除，请重新添加。',
      );
      return { file: item.file, meta: item.info };
    });
    stage(space, entries);
    drafts.set(space, goal);
    deliver('draft', { space, text: goal });
    return { reference, goal };
  }
  if (a === 'sentFile' || a === 'reuseFile') {
    const item = sentFiles.get(input.id);
    if (!item || item.meta.saved) {
      const stored = await client.call('act', { ...input, action: 'sentFile' });
      if (a === 'sentFile') return stored;
      return stage(input.space, [retainedEntry(stored)]);
    }
    ensure(item.space === input.space, '附件不在当前对话。');
    if (a === 'reuseFile') return stage(item.space, [{ file: item.file, meta: item.info }]);
    return { ...item.meta, image: item.file.image, content: item.file.content };
  }
  if (a === 'send') {
    const { id: result } = await attachments
      .send(input, file => client.call('send', { input, file }))
      .finally(() => {
        if (input.attachment) refresh();
      });
    if (!drafts.get(input.space) || drafts.get(input.space).trim() === input.goal.trim()) {
      drafts.delete(input.space);
      const change = { space: input.space, text: '' };
      if (!fromPet) pet.send('draft', change);
      for (const other of all()) if (other !== win || fromPet) other.webContents.send('galama:draft', change);
    }
    return result;
  }
  if (a === 'extractedText') return attachments.extracted(input.space, input.id);
  if (a === 'dropAttachment') {
    if (attachments.remove(input.space, input.id)) refresh();
    return;
  }
  if (a === 'feedbackPage') {
    await shell.openExternal('https://github.com/guoxiaoyubiase/galama/issues/new?template=bug-report.yml');
    return;
  }
  if (a === 'diagnostics') {
    const version = await readFile(join(resources, '..', 'Galama-build.json'), 'utf8')
      .then(s => JSON.parse(s).version)
      .catch(() => undefined);
    const summary = await client.call('act', { action: 'diagnostics', space: input.space, version });
    if (input.preview === undefined) return summary;
    ensure(input.preview === summary, '任务状态已变化，重新打开反馈页即可预览最新摘要。');
    clipboard.writeText(summary);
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
      nativeBrowser: browser.request,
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
      browser.clear();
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
ipcMain.on('galama:visible', (event, value, theme) => {
  const win = authorized(event);
  if (!win || !hosts.has(win) || quitting) return;
  if (value) {
    visible.add(win.id);
    lastHost = win;
  } else visible.delete(win.id);
  if (theme === 'dark' || theme === 'light') {
    themes.set(win, theme);
    if (win === host()) pet.send('theme', theme);
  }
  refresh();
});
for (const name of ['action', 'files']) {
  ipcMain.handle('galama:' + name, async (event, input) => {
    try {
      const win = authorized(event);
      ensure(!quitting && win && hosts.has(win), '请在 ZCode 中打开小狐娘。');
      if (name === 'action') {
        ensure(input && JSON.stringify(input).length < 32000, '请求过长。');
        if (input.action === 'portrait') return { ok: true, value: await portrait(input.key) };
      }
      await start();
      if (name === 'files') {
        ensure(Array.isArray(input.files) && input.files.length <= fileLimit, '一条消息最多添加 6 份附件。');
        const entries = [];
        for (const { name, bytes } of input.files) {
          attachmentName(name);
          if (photoName.test(name)) entries.push(photo(bytes, name));
          else if (documentName.test(name)) {
            ensure(
              bytes instanceof Uint8Array && bytes.byteLength <= documentLimit,
              '每份 PDF 或 Office 文档最多 5 MiB。',
            );
            entries.push(documentFile(await client.call('extract', { name, bytes }), name));
          } else entries.push(documentFile(textFile(name, bytes)));
        }
        return { ok: true, value: stage(input.space, entries) };
      }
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
app.on('before-quit', () => pet.close());
app.once('will-quit', event => {
  quitting = true;
  pet.close();
  clearTimeout(recover);
  lastNotification?.close();
  surfaces.clear();
  if (!client) return;
  // Keep the utility process alive long enough to stop its worker, verify
  // changes in the disposable copy and commit a draft. close() is bounded.
  event.preventDefault();
  client
    .close()
    .catch(() => {})
    .finally(() => app.quit());
});
