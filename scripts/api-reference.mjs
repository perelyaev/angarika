#!/usr/bin/env node
/**
 * Генерирует справочник публичных точек входа из golden-снапшота API.
 *
 * Источник — `scripts/public-api.golden.json`, который снимается с реальных
 * dist-входов и .d.ts. Ручная таблица в `docs/api-reference.md` дополняет его
 * назначением пакетов, но имена и подпути здесь не поддерживаются вручную.
 *
 *   node scripts/api-reference.mjs           # проверить актуальность
 *   node scripts/api-reference.mjs --update  # перезаписать
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN = join(ROOT, 'scripts', 'public-api.golden.json');
const OUTPUT = join(ROOT, 'docs', 'api-reference.generated.md');
const update = process.argv.includes('--update');

function render() {
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  const runtime = golden.runtime ?? {};
  const types = golden.types ?? {};
  const names = [...new Set([...Object.keys(runtime), ...Object.keys(types)])].sort();
  const lines = [
    '# Публичные точки входа (сгенерировано)',
    '',
    'Файл собран из `scripts/public-api.golden.json`: runtime-экспорты сняты',
    'с собранных dist-входов, type-only имена — из `.d.ts`. Не редактируйте',
    'вручную; перегенерируйте `node scripts/api-reference.mjs --update`.',
    '',
  ];

  for (const name of names) {
    lines.push(`## ${name}`, '');
    const entry = runtime[name];
    if (entry?.binOnly === true) {
      lines.push('bin-only пакет: публичного библиотечного API нет.');
      lines.push('');
      continue;
    }
    lines.push('| Подпуть | Runtime | Типы |', '| --- | --- | --- |');
    const subpaths = [
      ...new Set([...Object.keys(entry ?? {}), ...Object.keys(types[name] ?? {})]),
    ].sort((left, right) => (left === '.' ? -1 : right === '.' ? 1 : left.localeCompare(right)));
    for (const subpath of subpaths) {
      const values = entry?.[subpath] ?? [];
      const declared = types[name]?.[subpath] ?? [];
      lines.push(
        `| \`${subpath}\` | ${values.map((value) => `\`${value}\``).join(', ') || '—'} | ${
          declared.map((value) => `\`${value}\``).join(', ') || '—'
        } |`,
      );
    }
    lines.push('');
  }

  return `${lines.join('\n').trimEnd()}\n`;
}

const content = render();

if (update) {
  writeFileSync(OUTPUT, content);
  console.log(`api-reference: обновлён → ${relative(ROOT, OUTPUT)}`);
} else if (!existsSync(OUTPUT)) {
  console.error(`api-reference: нет ${relative(ROOT, OUTPUT)}; выполните --update`);
  process.exitCode = 1;
} else if (readFileSync(OUTPUT, 'utf8') !== content) {
  console.error(
    `api-reference: ${relative(ROOT, OUTPUT)} устарел; выполните node scripts/api-reference.mjs --update`,
  );
  process.exitCode = 1;
} else {
  console.log('api-reference: актуален');
}
