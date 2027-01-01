import { buildPages } from '../dist/build-pages.js';
import { build } from 'esbuild';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('.', import.meta.url));
const app = join(root, 'app');
const buildDir = join(root, 'pages');
const publicDir = join(root, 'public');
const pages = [
  { route: '/', file: 'app/page.tsx' },
  { route: '/other', file: 'app/other/page.tsx' },
];

await buildPages({ root: app, buildDir, clientDir: join(publicDir, 'client'), pages });
console.log('pages built');
await build({
  entryPoints: { entry: join(root, 'entry.ts'), 'client/counter': join(app, 'counter.tsx') },
  outdir: publicDir,
  bundle: true,
  splitting: true,
  format: 'esm',
  platform: 'browser',
  target: 'es2022',
  jsx: 'automatic',
  absWorkingDir: root,
  logLevel: 'info',
});
console.log('browser built');


