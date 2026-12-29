// Match ZCode's layer boundaries. The entry points use ESM, sharing only
// pure code. Nothing from Electron or SQLite is bundled in the UI inlay.
import { build } from 'esbuild';
import { relative } from 'node:path';
import { readFileSync } from 'node:fs';
const hash = process.argv[2],
  cli = process.argv[3];
if (hash && !/^[0-9a-f]{64}$/.test(cli)) throw Error('Invalid CLI hash');
if (hash && !/^[0-9a-f]{64}$/.test(hash)) throw Error('Invalid launcher hash');
const result = await build({
  entryPoints: {
    'main/galama': 'desktop/main/index.mjs',
    'main/galama-check': 'desktop/main/diagnostics.mjs',
    'host/galama': 'desktop/host/index.mjs',
    'host/galama-pdf': 'desktop/host/galama-pdf.mjs',
    'host/galama-window': 'desktop/window/index.mjs',
  },
  define: {
    'import.meta.galamaControl': JSON.stringify(
      ['Control.cs', 'Office.cs', 'Screen.cs']
        .map(file => readFileSync('desktop/native/' + file, 'utf8').replaceAll('\r\n', '\n'))
        .join('\n'),
    ),
    'import.meta.galamaLauncher': JSON.stringify(hash || 'unbuilt'),
    'import.meta.galamaCli': JSON.stringify(cli || 'unbuilt'),
  },
  bundle: true,
  write: false,
  outdir: 'out',
  outExtension: { '.js': '.mjs' },
  chunkNames: 'galama/shared-[hash]',
  splitting: true,
  format: 'esm',
  platform: 'node',
  target: 'node24',
  external: ['electron'],
  charset: 'utf8',
  legalComments: 'inline',
});
for (const f of result.outputFiles) {
  const name = relative(process.cwd(), f.path).replaceAll('\\', '/');
  if (
    !/^out\/(main\/galama(?:-check)?|host\/galama(?:-window|-pdf)?|galama\/shared-[A-Z0-9]+)\.mjs$/.test(name)
  )
    throw Error('Unexpected module name');
  process.stdout.write(name + ' ' + Buffer.from(f.contents).toString('base64') + '\n');
}
