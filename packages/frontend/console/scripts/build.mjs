#!/usr/bin/env node
import { existsSync, statSync } from 'node:fs';
import { mkdir, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const distDir = join(packageDir, 'dist');
const assetsDir = join(distDir, 'assets');

await rm(distDir, { recursive: true, force: true });
await mkdir(assetsDir, { recursive: true });

await build({
  entryPoints: [join(packageDir, 'src', 'client', 'main.tsx')],
  outdir: assetsDir,
  entryNames: 'app',
  assetNames: '[name]',
  bundle: true,
  splitting: false,
  format: 'esm',
  platform: 'browser',
  target: ['es2022'],
  jsx: 'automatic',
  minify: true,
  sourcemap: false,
  legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  logLevel: 'warning',
});

const indexHtml = `<!doctype html>
<html lang="ru">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex,nofollow" />
    <meta name="color-scheme" content="light dark" />
    <title>Angarika Admin</title>
    <link rel="stylesheet" href="./app.css" />
  </head>
  <body>
    <div id="root"><div class="console-boot">Загрузка консоли…</div></div>
    <noscript>Для работы локальной консоли нужен JavaScript.</noscript>
    <script type="module" src="./app.js"></script>
  </body>
</html>
`;

await writeFile(join(assetsDir, 'index.html'), indexHtml, 'utf8');

const expected = ['index.html', 'app.js', 'app.css'];
for (const file of expected) {
  const path = join(assetsDir, file);
  if (!existsSync(path) || statSync(path).size === 0) {
    throw new Error(`console: сборка не создала ${file}`);
  }
}

console.log(`console: dist/assets (${expected.join(', ')}) — OK`);
