import { readFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { strict as assert } from 'node:assert';
import { stripTypeScriptTypes } from 'node:module';
import { Script } from 'node:vm';
import { buildView } from './build.mjs';
import { poses } from '../plugins/galama/lib/portraits.js';

const root = new URL('../', import.meta.url);
const source = path => readFile(new URL(path, root), 'utf8').then(s => s.replaceAll('\r\n', '\n'));
const json = path => source(path).then(JSON.parse);
const market = await json('.claude-plugin/marketplace.json');
const plugin = await json('plugins/galama/.zcode-plugin/plugin.json');
const entry = market.plugins[0];
assert.equal(market.name, 'galama-community');
assert.equal(entry.name, 'galama');
assert.equal(entry.displayName, 'galama');
assert.deepEqual(entry.displayName_i18n, { 'zh-CN': 'galama', 'en-US': 'galama' });
assert.equal(entry.icon, 'https://raw.githubusercontent.com/guoxiaoyubiase/galama/v' + entry.version + '/plugins/galama/art/glm.png');
assert.equal(entry.name, plugin.name);
assert.equal(entry.version, plugin.version);
assert.equal(entry.version, (await json('package.json')).version);
assert.equal(entry.version, (await json('plugins/galama/package.json')).version);
assert.equal(entry.source, './plugins/galama');
assert.deepEqual(entry.extensionSummary, { engines: plugin.extension.engines, grants: plugin.extension.grants });
assert.deepEqual(plugin.extension.grants, ['sessions.write', 'notifications']);
assert.deepEqual(plugin.extension.protocols, { sessions: 1, rows: 4 });
const view = plugin.extension.contributes.views[0];
assert.equal(view.scope, 'app');
assert.equal(view.title['zh-CN'], '小狐娘');
assert.equal(view.title['en-US'], '小狐娘');
assert.equal(plugin.slots['nav.primary'][0].target.view, view.id);

const html = await source('plugins/galama/view.html');
assert.ok(html === await buildView(), 'Rebuild the embedded view with node scripts/build.mjs');
assert.match(html, /class="brand">小狐娘<\/strong>/);
assert.ok(!html.includes('Galama'));
assert.match(html, /<title>小狐娘<\/title>/);
assert.match(html, /小狐娘 0\.1\.0 · 社区插件/);
assert.match(html, /'byline', div\('portrait'\), el\('strong', '', '小狐娘'\)/);
const monitor = await source('plugins/galama/monitor/Monitor.cs');
const launcher = await source('plugins/galama/galama-monitor.cmd');
assert.match(monitor, /Label\(g, "小狐娘", Ink/);
assert.ok(monitor.includes(poses.map(s => '"' + s + '.png"').join(', ')));
for (const pose of poses) {
  assert.ok(launcher.includes('art\\' + pose + '.png",' + pose + '.png'));
  assert.ok(html.includes(pose + ': '));
}
assert.ok(Buffer.byteLength(html) < 16 * 1024 * 1024);
assert.ok(!/<script[^>]+src=|<iframe|https?:\/\/(?!www\.w3\.org)/i.test(html), 'No external assets');
new Script(await source('ui/view.js'));
const vendor = 'plugins/galama/vendor/minimax/done-checks.';
const ts = await source(vendor + 'ts');
assert.equal(createHash('sha256').update(ts).digest('hex'),
  '335422327106e58a308ac34a5466a06a73ffe843fa283583d37133ca1510f812');
const js = await source(vendor + 'js');
assert.equal(js.slice(js.indexOf('\n') + 1), stripTypeScriptTypes(ts).replace(/ +$/gm, ''));
assert.equal(await source('LICENSE'), await source('plugins/galama/LICENSE'));
console.log('galama ' + entry.version + ' manifests, UI, vendored checks and license OK');
