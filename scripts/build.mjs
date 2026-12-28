import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { resolve } from 'node:path';

const root = new URL('../', import.meta.url);
export async function buildView() {
  const source = path => readFile(new URL(path, root), 'utf8').then(s => s.replaceAll('\r\n', '\n'));
  const [page, css, shell, manifest, activity, computer] = await Promise.all([
    source('ui/template.html'), source('ui/view.css'), source('ui/view.js'), source('package.json'),
    source('ui/activity.js'), source('ui/computer.js'),
  ]);
  const js = shell.replace('/* PANEL_FEATURES */', () => activity + '\n' + computer);
  const { version } = JSON.parse(manifest);
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Error('Invalid version in package.json');
  if (/<\/script/i.test(js) || /<\/style/i.test(css)) throw new Error('Invalid inline tag');
  return page.replace('/* INLINE_CSS */', () => css)
    .replace('/* INLINE_JS */', () => js.replace('{{VERSION}}', version));
}
if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  await writeFile(new URL('plugins/galama/view.html', root), await buildView());
}
