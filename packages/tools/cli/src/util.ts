import { isAbsolute, relative, sep } from 'node:path';

/** Плоский JSON-объект: безопасное сужение `unknown` без any. */
export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Проверка AbortSignal через функцию: TS иначе сужает `signal.aborted`
 * после первого `if`, и повторная проверка после await выглядит мёртвой.
 */
export function isAborted(signal: AbortSignal): boolean {
  return signal.aborted;
}

/**
 * Путь для вывода: относительный к cwd, если файл внутри него, иначе
 * абсолютный. Слэши всегда прямые — одинаковый вывод на Windows и POSIX.
 */
export function displayPath(path: string, cwd: string): string {
  const relativePath = relative(cwd, path);
  const inside = relativePath !== '' && !relativePath.startsWith('..') && !isAbsolute(relativePath);
  const target = inside ? relativePath : path;
  return target.split(sep).join('/');
}
