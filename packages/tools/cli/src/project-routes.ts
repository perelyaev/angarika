/**
 * Поиск уже объявленных маршрутов по локальному графу `app.ts`.
 *
 * `add pwa` не должен молча ставить рецепт, если `/offline` или `/sw.js`
 * объявлены в подключённом модуле (`import './routes/pwa.js'`): приложение
 * упадёт при старте уже после «успешной» команды. Поэтому обходим локальные
 * (`./`, `../`) импорты и реэкспорты, а не только сам `app.ts`.
 *
 * Сканирование статическое: модуль не исполняется, динамические регистрации
 * (`routes.forEach(...)`, `registerRoutes(app)`) не видны. Нерезолвленные
 * локальные импорты возвращаются отдельно, чтобы CLI мог предупредить.
 */

import { dirname, join, resolve } from 'node:path';
import { fileExists, readTextFile } from './project.js';
import { collectRelativeImportSpecifiers, findRegisteredRoutes } from './app-patch.js';

export interface ProjectRouteScan {
  /** Найденные маршруты в порядке `routes`. */
  readonly found: readonly string[];
  /** Локальные импорты, которые не удалось разрешить в файл. */
  readonly unresolved: readonly string[];
}

const MAX_FILES = 200;

/** Расширения, в которые может разрешиться `./x.js` в TypeScript-проекте. */
const RESOLVE_EXTENSIONS = ['.ts', '.tsx', '.mts', '.js', '.mjs', '.jsx'];

/**
 * Рекурсивно ищет `routes` в `entry` и локальных модулях, которые он
 * импортирует. Обход ограничен `MAX_FILES`, повторные файлы пропускаются.
 */
export async function scanProjectRoutes(
  entry: string,
  routes: readonly string[],
  options?: { readonly ignore?: readonly string[] },
): Promise<ProjectRouteScan> {
  const found = new Set<string>();
  const unresolved = new Set<string>();
  const visited = new Set<string>();
  const ignored = new Set((options?.ignore ?? []).map((path) => resolve(path)));
  const queue = [entry];

  while (queue.length > 0 && visited.size < MAX_FILES) {
    const file = queue.shift();
    if (file === undefined) break;

    const absolute = resolve(file);
    if (visited.has(absolute)) continue;
    visited.add(absolute);
    if (ignored.has(absolute)) continue;

    let source: string;
    try {
      source = await readTextFile(absolute);
    } catch {
      continue;
    }

    for (const route of await findRegisteredRoutes(source, routes)) found.add(route);

    for (const specifier of await collectRelativeImportSpecifiers(source)) {
      const resolved = await resolveLocalModule(dirname(absolute), specifier);
      if (resolved === undefined) unresolved.add(specifier);
      else queue.push(resolved);
    }
  }

  return { found: routes.filter((route) => found.has(route)), unresolved: [...unresolved] };
}

/** Разрешает `./x.js` в реальный файл: `.js` → `.ts/.tsx`, `/index.ts` и т.п. */
async function resolveLocalModule(fromDir: string, specifier: string): Promise<string | undefined> {
  const base = resolve(fromDir, specifier);
  const candidates: string[] = [];

  for (const extension of RESOLVE_EXTENSIONS) {
    if (base.endsWith(extension)) {
      const stem = base.slice(0, -extension.length);
      for (const replacement of RESOLVE_EXTENSIONS) candidates.push(stem + replacement);
    }
  }
  candidates.push(base);
  for (const extension of RESOLVE_EXTENSIONS) candidates.push(base + extension);
  for (const extension of RESOLVE_EXTENSIONS) {
    candidates.push(join(base, 'index' + extension));
  }

  for (const candidate of candidates) {
    if (await fileExists(candidate)) return candidate;
  }
  return undefined;
}
