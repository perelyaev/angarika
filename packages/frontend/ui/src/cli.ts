import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/** Каталог UI-кита внутри web-пакета проекта. */
export const UI_DIR = 'web/src/components/ui';

/**
 * Файлы копируемого набора: путь в проекте → содержимое.
 *
 * Источник — `copy/`, сгенерированный из `src/` при сборке пакета. Так
 * `angarika add ui` и npm-пакет не расходятся: один набор, два способа
 * доставки (копирование и зависимость).
 */
export function uiFiles(): Record<string, string> {
  const copyDir = fileURLToPath(new URL('../copy/', import.meta.url));
  const files: Record<string, string> = {};

  for (const name of readdirSync(copyDir)) {
    files[`${UI_DIR}/${name}`] = readFileSync(join(copyDir, name), 'utf8');
  }

  return files;
}
