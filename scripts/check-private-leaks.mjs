#!/usr/bin/env node
/**
 * Публичные документы не содержат деталей приватных модулей.
 *
 * release.md требует: «без путей, имён функций, номеров миграций, схем и
 * маршрутов приватных модулей». Баннер «исторический» этого не отменяет,
 * поэтому правило проверяется гейтом, а не доверием к ревью.
 *
 * Проверяются README, CHANGELOG, ROADMAP, llms.txt, docs/**\/*.md и
 * README публичных пакетов. Приватные имена пакетов допустимы там, где это
 * публичный факт (миграция на 2.0, deprecate-чек-лист) — запрещены именно
 * детали реализации: пути, функции, номера миграций, состояния.
 */

import { readdirSync, readFileSync, statSync } from 'node:fs';
import { basename, dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');

const DENY = [
  { label: 'путь приватного модуля', pattern: /packages\/backend\/(billing|payments)/iu },
  { label: 'функция createBilling', pattern: /\bcreateBilling\b/u },
  { label: 'функция pollOutbox', pattern: /\bpollOutbox\b/u },
  { label: 'функция getPayment', pattern: /\bgetPayment\b/u },
  { label: 'состояние payments_unavailable', pattern: /\bpayments_unavailable\b/u },
  { label: 'провайдер YooKassa/ЮKassa', pattern: /YooKassa|ЮKassa/u },
  {
    label: 'номер приватной миграции',
    pattern: /\b(?:migration|migrations)\s+0*3\b|\b003_billing\b/iu,
  },
  { label: 'схема inbox/outbox', pattern: /\binbox\/outbox\b/u },
];

/** Файлы-исключения: публичный факт о приватном контуре без деталей. */
const ALLOWED = new Set(['docs/migration-2.0.md']);
// Генерируемые bundle'ы для внешнего ревью: они содержат исходники гейтов,
// включая сами private-паттерны, поэтому не являются публичной документацией.
const GENERATED = new Set(['full-source.md', 'backend-source.md']);

const ROOT_FILES = ['README.md', 'README.ru.md', 'CHANGELOG.md', 'ROADMAP.md', 'llms.txt'];

function walk(directory) {
  const entries = readdirSync(directory, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    if (entry.name === 'node_modules' || entry.name === 'dist') continue;
    const path = join(directory, entry.name);
    if (entry.isDirectory()) files.push(...walk(path));
    else if (entry.isFile() && entry.name.endsWith('.md')) files.push(path);
  }
  return files;
}

const targets = [
  ...ROOT_FILES.map((file) => join(ROOT, file)),
  ...walk(join(ROOT, 'docs')),
  ...walk(join(ROOT, 'packages')),
].filter((path) => {
  if (GENERATED.has(basename(path))) return false;
  if (relative(ROOT, path).replaceAll('\\', '/').startsWith('docs/full-source-parts/'))
    return false;
  try {
    return statSync(path).isFile();
  } catch {
    return false;
  }
});

const findings = [];
for (const path of targets) {
  const relativePath = relative(ROOT, path).replaceAll('\\', '/');
  if (ALLOWED.has(relativePath)) continue;

  const lines = readFileSync(path, 'utf8').split('\n');
  lines.forEach((line, index) => {
    for (const { label, pattern } of DENY) {
      if (pattern.test(line)) {
        findings.push(`${relativePath}:${String(index + 1)} — ${label}: ${line.trim()}`);
      }
    }
  });
}

if (findings.length > 0) {
  console.error(
    `private leaks: найдено ${String(findings.length)} совпадений в публичных документах:`,
  );
  for (const finding of findings) console.error(`  ${finding}`);
  process.exit(1);
}

console.log(`private leaks: ${String(targets.length)} файлов — OK`);
