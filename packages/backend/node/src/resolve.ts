import { join, normalize, sep } from 'node:path';

/** Результат чистого резолва: весь traversal-риск проверяется без I/O. */
export type ResolveResult = { status: 200; path: string } | { status: 400 | 404; path: null };

/**
 * Чистый резолв пути под корнем: декодирование, нормализация и граница.
 *
 * Симлинки здесь не проверяются (это realpath в I/O-слое) — их закрывают
 * фиксированные тесты. Фаззер гоняет тысячи путей без файловой системы.
 */
export function resolvePath(root: string, urlPath: string): ResolveResult {
  const decoded = decodePath(urlPath);
  if (decoded === null) return { status: 404, path: null };

  const candidate = normalize(join(root, decoded));

  // Инвариант: результат — корень или строго внутри него.
  if (candidate !== root && !candidate.startsWith(root + sep)) {
    return { status: 404, path: null };
  }

  return { status: 200, path: candidate };
}

function decodePath(value: string): string | null {
  let decoded: string;

  try {
    decoded = decodeURIComponent(value);
  } catch {
    return null;
  }

  // Null-байт — не имя файла, а попытка обрезать путь в нативном коде.
  if (decoded.includes('\0')) return null;

  return decoded;
}
