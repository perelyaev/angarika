/**
 * Значение или Promise. Порты Admin допускают и синхронные, и асинхронные
 * реализации: текущие SQLite-хранилища синхронны, будущие адаптеры (PostgreSQL)
 * возвращают Promise, а сервисы и фасад всегда `await`-ят результат.
 */
export type MaybePromise<T> = T | Promise<T>;

/** Отличает Promise от синхронного значения в местах, где нельзя `await`. */
export function isPromiseLike<T>(value: T | Promise<T>): value is Promise<T> {
  return (
    (typeof value === 'object' || typeof value === 'function') &&
    value !== null &&
    typeof (value as { readonly then?: unknown }).then === 'function'
  );
}
