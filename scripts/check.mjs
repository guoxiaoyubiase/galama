// Check the packaged import graph, not just the working directory.
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { execFileSync } from 'node:child_process';
import { build } from 'esbuild';
import { poses } from '../desktop/shared.mjs';
const read = path => readFileSync(path, 'utf8').replaceAll('\r\n', '\n');
const manifest = JSON.parse(read('package.json'));
assert.equal(manifest.name, 'galama');
for (const name of ['done-checks', 'review-tier']) {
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
const main = await inspect('desktop/main.mjs', 'node');
const browser = await inspect('desktop/ui/app.js', 'browser');
const sources = readdirSync('desktop', { recursive: true }).map(f => 'desktop/' + f.replaceAll('\\', '/'));
const scripts = sources.filter(s => /\.(mjs|js|cjs)$/.test(s));
const preload = 'desktop/zcode-preload.cjs';
assert.deepEqual(
  [...new Set([...Object.keys(main.metafile.inputs), ...Object.keys(browser.metafile.inputs), preload])].sort(),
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
assert.deepEqual(bundled, [...Object.keys(main.metafile.inputs), ...assets].sort());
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
