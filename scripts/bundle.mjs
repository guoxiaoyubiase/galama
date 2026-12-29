// The sandboxed view has no filesystem or network access at runtime.
import { build } from 'esbuild';
const built = await build({
  bundle: true,
  entryPoints: ['desktop/ui/app.js'],
  write: false,
  platform: 'browser',
  minifyWhitespace: true,
  minifyIdentifiers: true,
  format: 'iife',
  charset: 'utf8',
  target: 'chrome128',
  legalComments: 'inline',
});
process.stdout.write(built.outputFiles[0].contents);
