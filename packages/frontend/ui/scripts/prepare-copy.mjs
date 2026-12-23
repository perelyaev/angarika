#!/usr/bin/env node
/**
 * Готовит `copy/` — файлы, которые `angarika add ui` копирует в проект.
 *
 * Единственный источник — `src/`. Скрипт снимает `.js` из относительных
 * импортов (в проекте резолвинг бандлерный) и добавляет `import './ui.css'`
 * в компоненты: в пакете CSS подключается отдельно, в скопированном коде —
 * вместе с компонентом. Это позволяет держать один набор вместо двух.
 */

import { cpSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const packageDir = join(dirname(fileURLToPath(import.meta.url)), '..');
const sourceDir = join(packageDir, 'src');
const targetDir = join(packageDir, 'copy');

rmSync(targetDir, { recursive: true, force: true });
mkdirSync(targetDir, { recursive: true });

for (const name of readdirSync(sourceDir)) {
  if (!name.endsWith('.ts') && !name.endsWith('.tsx')) continue;
  if (name === 'cli.ts' || name.includes('.test.') || name.includes('.fixture.')) continue;

  let text = readFileSync(join(sourceDir, name), 'utf8');
  text = text.replaceAll(/from '(\.\/[^']+)\.js'/gu, "from '$1'");

  if (name.endsWith('.tsx')) {
    text = text.replace(/(import \{ cn \} from '\.\/cn';\n)/u, "$1import './ui.css';\n");
  }

  writeFileSync(join(targetDir, name), text);
}

cpSync(join(packageDir, 'ui.css'), join(targetDir, 'ui.css'));
cpSync(join(packageDir, 'copy-readme.md'), join(targetDir, 'README.md'));

console.log(`ui copy: ${String(readdirSync(targetDir).length)} файлов`);
