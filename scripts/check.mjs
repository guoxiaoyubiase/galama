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
    if (layer === 'ui' && path === 'desktop/shared/labels.mjs') continue;
    assert.ok(
      allowed.some(dir => path.startsWith('desktop/' + dir + '/')),
      layer + ' may not load ' + path,
    );
  }
}
const sources = readdirSync('desktop', { recursive: true }).map(f => 'desktop/' + f.replaceAll('\\', '/'));
const scripts = sources.filter(s => /\.(mjs|js|cjs)$/.test(s));
const preload = 'desktop/preload/index.cjs';
assert.deepEqual(
  [
    ...new Set(
      [main, diagnostic, host, windowHost, browser]
        .flatMap(result => Object.keys(result.metafile.inputs))
        .concat(preload),
    ),
  ].sort(),
  scripts.sort(),
);
execFileSync(process.execPath, ['--check', preload], { windowsHide: true });
const assets = Object.keys(poses)
  .filter(k => k !== 'auto')
  .map(k => 'desktop/art/' + k + '.png');
assert.deepEqual(assets.sort(), sources.filter(s => s.endsWith('.png')).sort());
const python = [
  'import sys,json',
  "sys.path.insert(0,'scripts')",
  'import desktop,bridge',
  'files=desktop.desktop_files()',
  "print(json.dumps([desktop.VERSION,sorted(k for k in files if not k.endswith('.json')),len(bridge.inlay())]))",
].join('\n');
const [version, bundled, length] = JSON.parse(
  execFileSync('python', ['-c', python], { encoding: 'utf8', windowsHide: true }),
);
assert.equal(version, manifest.version);
for (const name of [
  'out/main/galama.mjs',
  'out/main/galama-check.mjs',
  'out/host/galama.mjs',
  'out/host/galama-window.mjs',
])
  assert.ok(bundled.includes(name));
assert.deepEqual(
  bundled.filter(f => f.endsWith('.png')),
  assets.map(x => x.replace('desktop/', 'out/renderer/galama/')),
);
assert.ok(bundled.every(x => x.endsWith('.png') || x.endsWith('.mjs')));
assert.ok(length < 160 * 1024, 'Do not embed artwork or third-party runtimes inside the UI');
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
