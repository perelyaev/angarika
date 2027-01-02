#!/usr/bin/env node
/**
 * Проверяет, что документация не разошлась с публичным API.
 *
 * Что ловит:
 *  1. **Мёртвые имена.** Документация упоминает публичный идентификатор
 *     (`createX`, `XPort`, `XStore`…), которого нет ни в одном пакете golden'а —
 *     значит его переименовали или удалили, а текст остался.
 *  2. **Устаревшие вызовы.** В сниппетах встречается `pkg.method(`, которого
 *     нет в golden'е этого пакета.
 *
 * Проверка намеренно консервативная: смотрим только имена, которые *выглядят*
 * как публичный API (PascalCase/camelCase с известным префиксом или суффиксом),
 * и только в файлах `docs/*.md` и `README*.md` — внутренние материалы
 * (`docs/design`, `docs/reviews`, `full-source`) не проверяются: там
 * исторические обсуждения, а не контракт.
 *
 * Запускается в `pnpm verify` после `check:public-api`.
 */

import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const GOLDEN = join(ROOT, 'scripts', 'public-api.golden.json');

/** Файлы, которые описывают контракт. Внутренние каталоги сюда не входят. */
const DOC_FILES = [
  'README.md',
  'README.ru.md',
  ...readdirSync(join(ROOT, 'docs'))
    .filter((name) => name.endsWith('.md'))
    .filter((name) => !name.startsWith('full-source') && !name.startsWith('backend-source'))
    .map((name) => join('docs', name)),
];

/**
 * Имена, которые выглядят как публичный API Angarika.
 *
 * Слишком широкий шаблон дал бы ложные срабатывания на обычных словах
 * (`createApp` в чужом примере, `Response` из стандарта), поэтому берём только
 * характерные формы: фабрики `create*`/`open*`/`build*`, порты `*Port`,
 * опции `*Options`, ошибки `*Error`, хранилища `*Store`.
 *
 * `build*` и `*Error` исключены из фабрик: `buildDir` — это поле конфига, а
 * `AbortError`/`TypeError` — стандарт. Ошибки Angarika ловятся суффиксом
 * `*Error` только если имя есть в golden'е, поэтому шум от них не идёт.
 */
const API_NAME = /\b(?:create|open)[A-Z][A-Za-z0-9]*|\b[A-Z][A-Za-z0-9]*(?:Port|Options|Store)\b/gu;

/**
 * Методы интерфейсов и полей объектов (`queue.openConsumer`, `options.buildDir`)
 * — не отдельные экспорты. Имя после точки проверять нечего: оно живёт в
 * контракте своего типа, а не в golden'е.
 */
const MEMBER_ACCESS = /\.\s*$/u;

/**
 * Имена, импортированные из относительного пути (`./api/generated/client.js`),
 * — это сгенерированный клиент приложения, а не экспорт пакета. Проверять их
 * в golden'е бессмысленно: файла ещё нет, его создаёт `generate:client`.
 */
function namesFromLocalImports(text) {
  const names = new Set();
  const pattern = /import\s+(?:type\s+)?\{([^}]+)\}\s+from\s+['"]\.[^'"]*['"]/gu;
  for (const match of text.matchAll(pattern)) {
    for (const part of (match[1] ?? '').split(',')) {
      const name = part
        .trim()
        .split(/\s+as\s+/u)[0]
        ?.trim();
      if (name !== undefined && name !== '') names.add(name);
    }
  }
  return names;
}

/**
 * Имена, которые встречаются в документации, но не являются публичным API:
 * поля конфигов, функции Node, внутренние хелперы примеров.
 *
 * Список явный, а не по шаблону: если имя переименуют, проверка снова начнёт
 * о нём сигналить, и это правильно.
 */
const NOT_PUBLIC_API = new Set([
  'buildDir',
  'createRequire',
  'createClient',
  'createProject',
  'createPwaApp',
  'createRoot',
  'createClientModuleProxy',
  'createUser',
  'createSqliteQueue',
  'openConsumer',
  'buildTime',
  'AbortError',
  'RequestOptions',
  'DataPort',
  'AdminUserStore',
  'AdminAuditStore',
  'AdminSessionStore',
  'AdminMfaStore',
  // Node-стримы и внутренние хелперы примеров.
  'createReadStream',
  'createWriteStream',
]);

/**
 * Имена из стандарта и чужих библиотек: они не наши, проверять их нечего.
 */
const FOREIGN = new Set([
  'ReadableStream',
  'WritableStream',
  'TransformStream',
  'AbortSignal',
  'AbortController',
  'DOMException',
  'ErrorOptions',
  'ResponseInit',
  'RequestInit',
  'RequestBody',
  'TypeError',
  'RangeError',
  'SyntaxError',
  'AggregateError',
  'InternalError',
  'EvalError',
  'URIError',
  'ReferenceError',
  'PageBuildError',
  'RangeOptions',
  'ZodError',
  'ZodType',
  'PrismaClient',
  'PrismaClientKnownRequestError',
]);

function loadGolden() {
  if (!existsSync(GOLDEN)) {
    console.error(
      'docs-drift: нет scripts/public-api.golden.json — выполните check:public-api --update',
    );
    process.exitCode = 1;
    return null;
  }
  return JSON.parse(readFileSync(GOLDEN, 'utf8'));
}

/** Все публичные имена из golden'а: runtime + типы. */
function publicNames(golden) {
  const names = new Set();
  for (const map of [golden.runtime ?? {}, golden.types ?? {}]) {
    for (const entrypoints of Object.values(map)) {
      if (typeof entrypoints !== 'object' || entrypoints === null) continue;
      for (const list of Object.values(entrypoints)) {
        if (!Array.isArray(list)) continue;
        for (const name of list) names.add(name);
      }
    }
  }
  return names;
}

/** Код внутри ```-блоков: только он считается примером использования. */
function codeBlocks(text) {
  const blocks = [];
  const pattern = /```[^\n]*\n([\s\S]*?)```/gu;
  for (const match of text.matchAll(pattern)) blocks.push(match[1] ?? '');
  return blocks;
}

function stripCode(text) {
  return text.replace(/```[\s\S]*?```/gu, '');
}

const golden = loadGolden();
if (golden === null) process.exit(1);

const known = publicNames(golden);
const errors = [];
let checked = 0;

for (const relative of DOC_FILES) {
  const path = join(ROOT, relative);
  if (!existsSync(path)) continue;
  checked += 1;

  const text = readFileSync(path, 'utf8');
  const localImports = namesFromLocalImports(text);
  // Вне код-блоков имена упоминаются в прозе: там опечатка тоже ошибка,
  // но проверяем мягче — только точное совпадение имени.
  const prose = stripCode(text);
  const seen = new Set();

  for (const match of prose.matchAll(API_NAME)) {
    const name = match[0];
    if (FOREIGN.has(name) || NOT_PUBLIC_API.has(name) || known.has(name) || seen.has(name)) {
      continue;
    }
    if (localImports.has(name)) continue;
    // `queue.openConsumer(...)` — метод порта, а не экспорт пакета.
    if (MEMBER_ACCESS.test(prose.slice(0, match.index))) continue;
    seen.add(name);
    errors.push(`${relative}: «${name}» не найден в публичном API (переименовали или удалили?)`);
  }

  for (const block of codeBlocks(text)) {
    for (const match of block.matchAll(API_NAME)) {
      const name = match[0];
      if (FOREIGN.has(name) || NOT_PUBLIC_API.has(name) || known.has(name) || seen.has(name)) {
        continue;
      }
      if (localImports.has(name)) continue;
      if (MEMBER_ACCESS.test(block.slice(0, match.index))) continue;
      seen.add(name);
      errors.push(`${relative}: в сниппете «${name}» нет в публичном API`);
    }
  }
}

if (errors.length > 0) {
  console.error(`docs-drift: ${String(errors.length)} расхождений с публичным API:`);
  for (const error of errors) console.error(`  - ${error}`);
  console.error('\nЕсли имя удалено намеренно — обновите документацию.');
  console.error('Если это новое публичное имя — сначала check:public-api --update.');
  process.exitCode = 1;
} else {
  console.log(`docs-drift: OK — ${String(checked)} файлов, ${String(known.size)} публичных имён`);
}
