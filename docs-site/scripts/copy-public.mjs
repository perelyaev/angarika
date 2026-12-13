import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Копирует `public/` в `dist/public` после сборки страниц и до tsc.
 * `dist` не чистится целиком: tsc кладёт туда же server.js.
 */
const root = dirname(dirname(fileURLToPath(import.meta.url)));
const source = join(root, 'public');
const target = join(root, 'dist', 'public');

if (!existsSync(source)) {
  throw new Error(`docs-site: нет каталога public: ${source}`);
}

rmSync(target, { recursive: true, force: true });
mkdirSync(target, { recursive: true });
cpSync(source, target, { recursive: true });

console.log(`docs-site: public → ${target}`);
