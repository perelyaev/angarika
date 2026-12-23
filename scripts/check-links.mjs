#!/usr/bin/env node
/**
 * Проверка ссылок в markdown и числа пакетов в README.
 *
 * Ловит ровно тот класс дрейфа, который иначе находит читатель: битые
 * относительные ссылки (включая регистр на Linux) и устаревшее «N пакетов»
 * в README при фактическом другом N.
 */

import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const problems = [];

const gitFiles = (args) =>
  execFileSync('git', args, { cwd: ROOT, encoding: 'utf8' })
    .split(/\r?\n/u)
    .filter((file) => file.length > 0);

// Untracked-но-не-игнорируемые файлы тоже проверяем: новый документ до
// коммита не должен проходить с битыми ссылками.
const files = [
  ...new Set([
    ...gitFiles(['ls-files', '--', '*.md']),
    ...gitFiles(['ls-files', '--others', '--exclude-standard', '--', '*.md']),
  ]),
];

for (const file of files) {
  const path = join(ROOT, file);
  if (!existsSync(path)) continue;

  const text = readFileSync(path, 'utf8');
  const base = dirname(path);

  for (const match of text.matchAll(/\]\(([^)\n]+)\)/gu)) {
    let target = match[1]?.trim() ?? '';

    // <path with spaces> и необязательный title после пробела.
    if (target.startsWith('<')) {
      const end = target.indexOf('>');
      if (end !== -1) target = target.slice(1, end);
    } else {
      target = target.split(/\s+/u)[0] ?? '';
    }

    if (target === '') continue;
    if (/^(?:https?:|mailto:|tel:|data:|#)/iu.test(target)) continue;
    if (target.startsWith('/')) continue;

    let decoded = target;
    try {
      decoded = decodeURIComponent(target);
    } catch {
      // Некорректный percent-encoding — оставляем как есть.
    }

    const clean = decoded.split('#')[0] ?? '';
    if (clean === '') continue;

    const resolved = resolve(base, clean);
    const inside = relative(ROOT, resolved);

    if (inside.startsWith('..')) {
      problems.push(`${file}: ссылка выходит за репозиторий: ${target}`);
      continue;
    }

    if (!existsSync(resolved)) {
      problems.push(`${file}: битая ссылка: ${target}`);
    } else if (statSync(resolved).isDirectory()) {
      problems.push(`${file}: ссылка ведёт на каталог, а не файл: ${target}`);
    }
  }
}

function packageCount() {
  let count = 0;

  for (const base of ['packages/backend', 'packages/frontend', 'packages/tools']) {
    const directory = join(ROOT, base);
    if (!existsSync(directory)) continue;

    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const manifestPath = join(directory, entry.name, 'package.json');
      if (!existsSync(manifestPath)) continue;
      const manifest = JSON.parse(readFileSync(manifestPath, 'utf8'));
      if (manifest.private !== true) count += 1;
    }
  }

  return count;
}

const actual = packageCount();

for (const readme of ['README.md', 'README.ru.md']) {
  const text = readFileSync(join(ROOT, readme), 'utf8');
  const match = /\*\*(\d+)\*\*\s+(?:packages|пакетов)/u.exec(text);

  if (match === null) {
    problems.push(`${readme}: не найдено утверждение «N пакетов/packages»`);
  } else if (Number(match[1]) !== actual) {
    problems.push(`${readme}: указано ${match[1]} пакетов, фактически ${String(actual)}`);
  }
}

if (problems.length > 0) {
  console.error(`links: найдено проблем — ${String(problems.length)}`);
  for (const problem of problems) console.error(`- ${problem}`);
  process.exitCode = 1;
} else {
  console.log(`links: OK — ${String(files.length)} markdown-файлов, пакетов ${String(actual)}`);
}
