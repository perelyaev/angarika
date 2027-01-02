#!/usr/bin/env node
/**
 * Собирает полный исходный текст фреймворка для внешнего ревью.
 *
 *   node scripts/full-source.mjs [out]
 *
 * В bundle попадают только tracked-файлы кода/конфигов: исключены docs,
 * node_modules, dist, lockfile, review-артефакты и сгенерированные копии.
 * Формат — как у прежнего docs/backend-source.md: оглавление + fences.
 */

import { execFileSync } from 'node:child_process';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = process.argv[2] ?? join(ROOT, 'docs', 'full-source.md');
const VERSION = JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;
const HEAD = execFileSync('git', ['rev-parse', '--short', 'HEAD'], {
  cwd: ROOT,
  encoding: 'utf8',
}).trim();
let TAG_COMMIT = HEAD;
try {
  TAG_COMMIT = execFileSync('git', ['rev-list', '-n', '1', `v${VERSION}`], {
    cwd: ROOT,
    encoding: 'utf8',
  }).trim();
} catch {
  // Bundle можно собрать и до тега: тогда релизный коммит совпадает с HEAD.
}

const INCLUDED_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.mjs',
  '.js',
  '.json',
  '.yml',
  '.yaml',
  '.css',
  '.html',
  '.md',
  '.pem',
  '.txt',
  '.svg',
]);
const EXCLUDED_PREFIXES = [
  'docs/',
  'review-',
  'sbom/',
  'coverage/',
  'node_modules/',
  'dist/',
  'packages/frontend/ui/copy/',
  'demo/.data/',
  '.angarika/',
];
const EXCLUDED_FILES = new Set([
  'pnpm-lock.yaml',
  'package-lock.json',
  'npm-shrinkwrap.json',
  '.env',
  '.env.local',
]);

const tracked = execFileSync('git', ['ls-files', '-z'], { cwd: ROOT, encoding: 'utf8' })
  .split('\0')
  .filter(Boolean)
  .map((file) => file.split(sep).join('/'))
  .filter((file) => !EXCLUDED_FILES.has(file))
  .filter((file) => !EXCLUDED_PREFIXES.some((prefix) => file.startsWith(prefix)))
  .filter((file) => INCLUDED_EXTENSIONS.has(extensionOf(file)))
  .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));

// Dossier — единственные docs-файлы в bundle: без них ссылка в шапке ведёт
// в пустоту для внешнего ревьюера.
const dossierFiles = execFileSync('git', ['ls-files', 'internal-docs/reviews'], {
  cwd: ROOT,
  encoding: 'utf8',
})
  .split('\n')
  .filter((file) => file.endsWith('.md'))
  .sort((left, right) => (left < right ? -1 : left > right ? 1 : 0));
const files = [...tracked, ...dossierFiles].map((file) => {
  const content = readFileSync(join(ROOT, file), 'utf8').replace(/\r\n/gu, '\n');
  return { file, content };
});

const totalLines = files.reduce((sum, entry) => sum + entry.content.split('\n').length, 0);
const header = `# Angarika ${VERSION} — полный исходный текст

Собрано из репозитория Angarika. Релиз \`v${VERSION}\` — коммит \`${TAG_COMMIT.slice(0, 7)}\`;
рабочее дерево на момент сборки — \`${HEAD}\`.
Включены tracked-файлы кода и конфигов плюс \`internal-docs/reviews/external-review-3.19.md\`;
исключены остальные \`docs/\`, \`node_modules\`, \`dist\`, lockfile и сгенерированные копии.

Файлов: ${String(files.length)}. Строк: ${String(totalLines)}.

Этот файл — материал для внешнего ревью, не документация. Обзор, риски и
вопросы ревьюеру: \`internal-docs/reviews/external-review-3.19.md\`.

## Как читать

- каждый раздел — ровно один файл, путь указан до fence;
- ревьюируйте код, тесты и манифесты вместе: публичный API, границы слоёв,
  обработка ошибок и негативные сценарии;
- формат находок: \`[P0/P1/P2] <файл>:<строка> — проблема; как исправить\`.

## Содержание

${files.map((entry) => `- \`${entry.file}\``).join('\n')}
`;

const sections = files.map(({ file, content }) => {
  const longest = Math.max(0, ...(content.match(/`+/gu) ?? []).map((run) => run.length));
  const fence = '`'.repeat(Math.max(3, longest + 1));
  const language = languageOf(file);
  return `\n## \`${file}\`\n\n${fence}${language}\n${content.trimEnd()}\n${fence}\n`;
});
const body = sections.join('');

for (const entry of files) {
  if (!body.includes(`## \`${entry.file}\``)) {
    throw new Error(`full-source: секция ${entry.file} потерялась при сборке`);
  }
}

writeFileSync(OUT, `${header}${body}`, 'utf8');

// Крупные каналы передачи обрезают один файл; части режутся по границам
// файлов, чтобы каждая оставалась самостоятельным markdown.
const partsDir = join(dirname(OUT), 'full-source-parts');
rmSync(partsDir, { recursive: true, force: true });
mkdirSync(partsDir, { recursive: true });
const chunks = [];
let chunk = [];
let chunkSize = 0;
for (const section of sections) {
  if (chunkSize > 0 && chunkSize + section.length > 700_000) {
    chunks.push(chunk);
    chunk = [];
    chunkSize = 0;
  }
  chunk.push(section);
  chunkSize += section.length;
}
if (chunk.length > 0) chunks.push(chunk);
chunks.forEach((part, index) => {
  const partHeader = `# Angarika ${VERSION} — полный исходный текст, часть ${String(index + 1)}/${String(chunks.length)}\n\nРелиз \`v${VERSION}\`, коммит \`${TAG_COMMIT.slice(0, 7)}\`. Содержание — в \`full-source.md\`.\n`;
  writeFileSync(
    join(partsDir, `part-${String(index + 1).padStart(2, '0')}.md`),
    partHeader + part.join(''),
    'utf8',
  );
});
console.log(`full-source → ${relative(ROOT, OUT)}`);
console.log(
  `файлов ${String(files.length)}, строк ${String(totalLines)}, частей ${String(chunks.length)}, коммит ${HEAD}`,
);

function extensionOf(file) {
  const index = file.lastIndexOf('.');
  return index === -1 ? '' : file.slice(index);
}

function languageOf(file) {
  const extension = extensionOf(file);
  if (extension === '.ts' || extension === '.tsx') return 'ts';
  if (extension === '.mjs' || extension === '.js') return 'js';
  if (extension === '.json') return 'json';
  if (extension === '.yml' || extension === '.yaml') return 'yaml';
  if (extension === '.css') return 'css';
  if (extension === '.html') return 'html';
  if (extension === '.md') return 'markdown';
  if (extension === '.pem' || extension === '.txt') return 'text';
  if (extension === '.svg') return 'xml';
  return '';
}
