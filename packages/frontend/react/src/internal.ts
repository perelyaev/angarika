/** AbortError из fetch/DOMException — отмена, а не ошибка запроса. */
export function isAbortError(error: unknown): boolean {
  return (
    (error instanceof DOMException && error.name === 'AbortError') ||
    (error instanceof Error && error.name === 'AbortError')
  );
}

/**
 * Стабильный пустой список deps: если подставлять литерал `[]` каждый рендер,
 * эффект запроса перезапускался бы бесконечно.
 */
export const EMPTY_DEPS: readonly unknown[] = [];
