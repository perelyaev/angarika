#!/usr/bin/env node
/**
 * Готовит пакет для независимого AI-ревью релиза: версия, диапазон коммитов,
 * diff stat, список файлов и требования к вердикту. Ревьюер (субагент/человек)
 * читает этот файл и сам репозиторий; CI без LLM-ключа это не запускает.
 *
 *   pnpm review:ai 3.5.0
 */

import { execFileSync } from 'node:child_process';
import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const version =
  process.argv[2] ?? JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')).version;

function git(...args) {
  return execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' }).trim();
}

// Исключаем сам целевой тег: повторный запуск после тега не должен давать
// пустой диапазон v3.5.0..HEAD.
let base;
try {
  base = git('describe', '--tags', '--abbrev=0', '--match', 'v*', '--exclude', `v${version}`);
} catch {
  base = git('rev-list', '--max-parents=0', 'HEAD');
}
const head = git('rev-parse', 'HEAD');
const range = `${base}..HEAD`;
const stat = git('diff', '--stat', range);
const files = git('diff', '--name-only', range).split('\n').filter(Boolean);
const commits = git('log', '--oneline', '--no-merges', range);

const body = `# AI release review: ${version}

Репозиторий: \`${ROOT}\`
База: \`${base}\`
HEAD: \`${head}\`
Диапазон: \`${range}\`

Проведи независимое ревью изменений релиза. Запрещено менять файлы.
Смотри diff целиком, а не только stat. Проверь:

- публичный API и semver: нет ли breaking-изменений в minor/patch;
- безопасность: Host/redirect/WS-origin/auth/секреты/приватные утечки;
- ошибки, гонки, утечки ресурсов, обработку ошибок и откаты;
- тесты: покрывают ли новое поведение и негативные сценарии;
- CHANGELOG, docs и generated-артефакты соответствуют коду;
- supply chain: новые зависимости, пины actions, publish/provenance.

Формат ответа:

\`\`\`
Вердикт: approve | changes requested
[P0/P1/P2] <файл>:<строка> — проблема; как исправить
\`\`\`

## Коммиты

\`\`\`
${commits}
\`\`\`

## Diff stat

\`\`\`
${stat}
\`\`\`

## Файлы

${files.map((file) => `- ${file}`).join('\n')}
`;

const path = join(ROOT, `review-${version}.md`);
writeFileSync(path, body, 'utf8');
console.log(`review:ai → ${path}`);
console.log(`диапазон ${range}, файлов ${files.length}`);
