#!/usr/bin/env node
/**
 * llms.txt — краткая карта проекта для LLM-агентов.
 *
 * Детерминированный вывод: порядок файлов и пакетов фиксирован, дат нет.
 * Запускается в release-пайплайне до коммита версии.
 */

import { existsSync, readFileSync, readdirSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const REPO = 'https://github.com/perelyaev/angarika';
const BLOB = `${REPO}/blob/main`;
const SITE = 'https://angarika.ru';

const IGNORED_DOCS = new Set(['backend-source.md', 'full-source.md']);

function firstHeading(text) {
  const match = /^#\s+(.+)$/mu.exec(text);
  return match?.[1]?.trim() ?? null;
}

/**
 * Первый абзац целиком, одной строкой.
 *
 * Раньше бралась только первая строка, и `> An open-source TypeScript
 * framework for **contract-first APIs and full-stack web` обрывалось на
 * середине фразы: для LLM-агента это выглядело как битый текст.
 */
function firstParagraph(text) {
  const lines = text.split('\n');
  const collected = [];

  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index]?.trim() ?? '';

    if (line === '') {
      // Абзац закончился: дальше начинается следующий раздел.
      if (collected.length > 0) break;
      continue;
    }
    if (line.startsWith('#') || line.startsWith('>')) continue;
    if (line.startsWith('- ') || line.startsWith('```') || line.startsWith('|')) continue;
    if (line.startsWith('[![') || line.startsWith('![')) continue;
    // Языковой переключатель — не описание проекта.
    if (/^\*\*English\*\*\s*\||^\[English\]/u.test(line)) continue;

    collected.push(line);
  }

  if (collected.length === 0) return null;
  return collected.join(' ').replace(/\s+/gu, ' ');
}

function docEntries() {
  const directory = join(ROOT, 'docs');
  if (!existsSync(directory)) return [];

  return readdirSync(directory)
    .filter((name) => name.endsWith('.md') && !IGNORED_DOCS.has(name))
    .sort()
    .map((name) => {
      const text = readFileSync(join(directory, name), 'utf8');
      const title = firstHeading(text) ?? name;
      return { name, title, url: `${BLOB}/docs/${name}` };
    });
}

function packageEntries() {
  const entries = [];

  for (const base of ['packages/backend', 'packages/frontend', 'packages/tools']) {
    const directory = join(ROOT, base);
    if (!existsSync(directory)) continue;

    for (const name of readdirSync(directory)) {
      const manifestPath = join(directory, name, 'package.json');
      if (!existsSync(manifestPath) || !statSync(manifestPath).isFile()) continue;

      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (manifest.private === true) continue;

      entries.push({
        name: manifest.name,
        description: manifest.description ?? '',
        url: `https://www.npmjs.com/package/${manifest.name}`,
      });
    }
  }

  return entries.sort((left, right) =>
    left.name < right.name ? -1 : left.name > right.name ? 1 : 0,
  );
}

const readme = readFileSync(join(ROOT, 'README.md'), 'utf8');
const summary =
  firstParagraph(readme.replace(/^#\s+.+\n+/u, '')) ?? 'Открытый бэкенд-фреймворк на TypeScript.';

/**
 * Примеры — часть golden path: агент должен знать, что запускаемый код есть
 * в репозитории, а не только в документации.
 */
function exampleEntries() {
  const directory = join(ROOT, 'examples');
  if (!existsSync(directory)) return [];

  return readdirSync(directory)
    .filter((name) => statSync(join(directory, name)).isDirectory())
    .sort()
    .map((name) => {
      const readmePath = join(directory, name, 'README.md');
      const text = existsSync(readmePath) ? readFileSync(readmePath, 'utf8') : '';
      const title = firstHeading(text) ?? name;
      const description = firstParagraph(text.replace(/^#\s+.+\n+/u, '')) ?? '';
      return { name, title, description, url: `${BLOB}/examples/${name}/README.md` };
    });
}

const lines = [
  '# Angarika',
  '',
  `> ${summary}`,
  '',
  '## Documentation',
  '',
  ...docEntries().map((doc) => `- [${doc.title}](${doc.url}): ${doc.name.replace(/\.md$/u, '')}`),
  '',
  '## Packages',
  '',
  ...packageEntries().map((pkg) => `- [${pkg.name}](${pkg.url}): ${pkg.description}`),
  '',
  '## Examples',
  '',
  ...exampleEntries().map(
    (example) => `- [${example.title}](${example.url}): ${example.description}`,
  ),
  '',
  '## Links',
  '',
  `- [Сайт](${SITE})`,
  `- [Репозиторий](${REPO})`,
  `- [README](${BLOB}/README.md)`,
  '',
];

const text = lines.join('\n');
const target = join(ROOT, 'llms.txt');

if (process.argv.includes('--check')) {
  const current = existsSync(target) ? readFileSync(target, 'utf8') : '';

  if (current !== text) {
    console.error('llms.txt устарел: выполните `pnpm llms` и закоммитьте результат');
    process.exitCode = 1;
  } else {
    console.log('llms.txt: актуален');
  }
} else {
  writeFileSync(target, text);
  console.log(`llms.txt: ${String(lines.length)} строк`);
}
