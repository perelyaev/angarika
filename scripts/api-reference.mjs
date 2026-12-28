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
const OUTPUTS = {
  ru: join(ROOT, 'docs', 'api-reference.generated.md'),
  en: join(ROOT, 'docs', 'api-reference.generated.en.md'),
};
const update = process.argv.includes('--update');

const TEXT = {
  ru: {
    title: '# Публичные точки входа (сгенерировано)',
    intro: [
      'Файл собран из `scripts/public-api.golden.json`: runtime-экспорты сняты',
      'с собранных dist-входов, type-only имена — из `.d.ts`. Не редактируйте',
      'вручную; перегенерируйте `node scripts/api-reference.mjs --update`.',
    ],
    runtime: 'Runtime',
    types: 'Типы',
    subpath: 'Подпуть',
    binOnly: 'bin-only пакет: публичного библиотечного API нет.',
  },
  en: {
    title: '# Public API (generated)',
    intro: [
      'Generated from `scripts/public-api.golden.json`: runtime exports are read',
      'from built dist entries, type-only names from `.d.ts`. Do not edit by',
      'hand; regenerate with `node scripts/api-reference.mjs --update`.',
    ],
    runtime: 'Runtime',
    types: 'Types',
    subpath: 'Subpath',
    binOnly: 'bin-only package: no public library API.',
  },
};

function render(lang) {
  const text = TEXT[lang];
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  const runtime = golden.runtime ?? {};
  const types = golden.types ?? {};
  const names = [...new Set([...Object.keys(runtime), ...Object.keys(types)])].sort();
  const lines = [text.title, '', ...text.intro, ''];

  for (const name of names) {
    lines.push(`## ${name}`, '');
    const entry = runtime[name];
    if (entry?.binOnly === true) {
      lines.push(text.binOnly);
      lines.push('');
      continue;
    }
    lines.push(`| ${text.subpath} | ${text.runtime} | ${text.types} |`, '| --- | --- | --- |');
    const subpaths = [
      ...new Set([...Object.keys(entry ?? {}), ...Object.keys(types[name] ?? {})]),
    ].sort((left, right) =>
      left === '.' ? -1 : right === '.' ? 1 : left < right ? -1 : left > right ? 1 : 0,
    );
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

let stale = false;

for (const [lang, output] of Object.entries(OUTPUTS)) {
  const content = render(lang);

  if (update) {
    writeFileSync(output, content);
    console.log(`api-reference (${lang}): обновлён → ${relative(ROOT, output)}`);
  } else if (!existsSync(output)) {
    console.error(`api-reference (${lang}): нет ${relative(ROOT, output)}; выполните --update`);
    stale = true;
  } else if (readFileSync(output, 'utf8') !== content) {
    console.error(
      `api-reference (${lang}): ${relative(ROOT, output)} устарел; выполните node scripts/api-reference.mjs --update`,
    );
    stale = true;
  }
}

if (!update) {
  if (stale) process.exitCode = 1;
  else console.log('api-reference: актуален (ru, en)');
}
