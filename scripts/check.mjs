import './core.mjs';
// Check the packaged import graph, not just the working directory.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { poses } from '../desktop/shared/labels.mjs';
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const manifest = JSON.parse(read('package.json'));
assert.equal(manifest.name, 'galama');
const skydive = 'desktop/vendor/miniskydive/';
const upstream = JSON.parse(read(skydive + 'sources.json'));
for (const path of ['runtime.py', 'runtime.js', 'LICENSE']) {
  assert.equal(
    createHash('sha256')
      .update(read(skydive + path))
      .digest('hex'),
    upstream.files[path],
    'MiniSkydive source changed. Regenerate with scripts/skydive.py --write.',
  );
}
for (const part of ['LICENSE', 'croner.js']) {
  const dist = part === 'LICENSE' ? '' : 'dist/';
  assert.equal(read('desktop/vendor/croner/' + part), read('node_modules/croner/' + dist + part));
}
for (const name of ['done-checks', 'review-tier', 'memory-ledger', 'recall-core']) {
  const file = 'desktop/vendor/minimax/' + name;
  const generated =
    '// Generated from MiniMax Code ' +
    name +
    '.ts (MIT). See LICENSE and NOTICE here.\n' +
    stripTypeScriptTypes(read(file + '.ts')).replace(/[ \t]+$/gm, '');
  assert.equal(read(file + '.js'), generated);
}
const inspect = (entry, platform) =>
  build({
    entryPoints: [entry],
    bundle: true,
    format: 'esm',
    write: false,
    platform,
    metafile: true,
    external: platform === 'node' ? ['electron'] : [],
  });
const windowHost = await inspect('desktop/window/index.mjs', 'node');
assert.doesNotMatch(
  Buffer.from(windowHost.outputFiles[0].contents).toString(),
  /node:sqlite|node:child_process|node:fs|from ["']electron["']/,
);
const main = await inspect('desktop/main/index.mjs', 'node');
const diagnostic = await inspect('desktop/main/diagnostics.mjs', 'node');
const host = await inspect('desktop/host/index.mjs', 'node');
assert.doesNotMatch(Buffer.from(host.outputFiles[0].contents).toString(), /from ["']electron["']/);
const pdf = await inspect('desktop/host/galama-pdf.mjs', 'node');
for (const path of Object.keys(pdf.metafile.inputs))
  assert.ok(path === 'desktop/host/galama-pdf.mjs' || path.startsWith('node_modules/unpdf/dist/'), path);
const browser = await inspect('desktop/ui/app.js', 'browser');
// Prove the process boundaries on the source graph before tree shaking.
for (const [layer, result, allowed] of [
  ['main', main, ['main', 'shared']],
  ['diagnostic', diagnostic, ['main', 'shared']],
  ['host', host, ['host', 'shared', 'vendor']],
  ['window', windowHost, ['window', 'shared']],
  ['ui', browser, ['ui']],
]) {
  for (const path of Object.keys(result.metafile.inputs)) {
    if (layer === 'ui' && ['desktop/shared/labels.mjs', 'desktop/shared/pet-steps.mjs'].includes(path))
      continue;
    assert.ok(
      allowed.some(dir => path.startsWith('desktop/' + dir + '/')),
      layer + ' may not load ' + path,
    );
  }
}
const sources = readdirSync('desktop', { recursive: true }).map(f => 'desktop/' + f.replaceAll('\\', '/'));
const scripts = sources.filter(s => /\.(mjs|js|cjs)$/.test(s));
const preload = 'desktop/preload/index.cjs',
  petPreload = 'desktop/preload/pet.cjs';
const review = 'desktop/renderer/review.js';
assert.deepEqual(
  [
    ...new Set(
      [main, diagnostic, host, windowHost, browser]
        .flatMap(result => Object.keys(result.metafile.inputs))
        .concat(preload, petPreload, review, 'desktop/host/galama-pdf.mjs'),
    ),
  ].sort(),
  scripts.sort(),
);
for (const script of [preload, petPreload, review])
  execFileSync(process.execPath, ['--check', script], { windowsHide: true });
const assets = Object.keys(poses)
  .filter(k => k !== 'auto')
  .map(k => 'desktop/art/' + k + '.png');
assert.deepEqual(assets.sort(), sources.filter(s => s.endsWith('.png')).sort());
const python = [
  'import sys,json',
  "sys.path.insert(0,'scripts')",
  'import desktop,bridge',
  'files=desktop.desktop_files()',
  "art={k.rsplit('/',1)[-1]:v for k,v in files.items() if k.endswith('.png')}",
  "page=bridge.inlay(art['sidebar.png'])",
  "assert b'{{sidebar}}' not in page and bridge.b64(art['sidebar.png']).encode() in page",
  'sizes={k:[int.from_bytes(v[16:20]),int.from_bytes(v[20:24]),v[25],len(v)] for k,v in art.items()}',
  "print(json.dumps([desktop.VERSION,sorted(k for k in files if not k.endswith('.json')),len(page),sizes]))",
].join('\n');
const [version, bundled, length, sizes] = JSON.parse(
  execFileSync('python', ['-c', python], { encoding: 'utf8', windowsHide: true }),
);
assert.equal(version, manifest.version);
for (const name of [
  'out/main/galama.mjs',
  'out/main/galama-check.mjs',
  'out/host/galama.mjs',
  'out/host/galama-window.mjs',
  'out/host/galama-pdf.mjs',
])
  assert.ok(bundled.includes(name));
assert.deepEqual(
  bundled.filter(f => f.endsWith('.png')),
  [...assets, 'desktop/art/sidebar.png'].map(x => x.replace('desktop/', 'out/renderer/galama/')).sort(),
);
for (const [name, [width, height, color, bytes]] of Object.entries(sizes)) {
  const sidebar = name === 'sidebar.png';
  const original = readFileSync('desktop/art/' + (sidebar ? 'glm.png' : name));
  assert.equal(height, sidebar ? 44 : 372);
  assert.equal(width, Math.round((original.readUInt32BE(16) * height) / original.readUInt32BE(20)));
  assert.equal(color, 6, 'Preserve RGBA transparency');
  assert.ok(bytes <= (sidebar ? 8 : 384) * 1024, 'Unexpected portrait size ' + name);
}
assert.ok(bundled.every(x => x.endsWith('.png') || x.endsWith('.mjs') || x === 'out/preload/galama-pet.cjs'));
assert.ok(length < 208 * 1024, 'Keep full portraits and third-party runtimes out of the UI bundle');
const html = read('desktop/ui/index.html');
const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(m => m[1]);
assert.equal(ids.length, new Set(ids).size);
const app = scripts
  .filter(s => !s.includes('vendor/'))
  .map(read)
  .join('\n');
assert.doesNotMatch(
  app,
  /new BrowserWindow\b|navigator\.mediaDevices|new AudioContext|speechSynthesis|webContents\.executeJavaScriptInIsolatedWorld/,
);
assert.match(read(preload), /allow-scripts/);
assert.ok(bundled.includes('out/preload/galama-pet.cjs'));
assert.doesNotMatch(read('desktop/preload/pet.cjs'), /exposeInMainWorld|galama:action|galama:files/);
assert.match(read('desktop/native/Control.cs'), /initial && grant\[i\]=="DESKTOP" && window\.Display==null/);
assert.doesNotMatch(
  read('desktop/native/Screen.cs'),
  /SendInput|mouse_event|keybd_event|SetCursorPos|File\.|WebClient|AttachThreadInput/,
);
assert.doesNotMatch(read('desktop/native/Control.cs'), /CopyFromScreen|GetDesktopWindow|GetWindowDC|BitBlt/);
assert.doesNotMatch(app, /\b(?:desktopCapturer|MediaRecorder|getDisplayMedia)\b/);
assert.doesNotMatch(read(preload), /allow-same-origin|allow-popups/);
assert.doesNotMatch(read('desktop/ui/index.html'), /\son[a-z]+=\s*"/);
console.log(
  'Verified Galama',
  version,
  ',',
  scripts.length,
  'runtime sources,',
  assets.length,
  'portraits,',
  length,
  'bytes of UI',
);
