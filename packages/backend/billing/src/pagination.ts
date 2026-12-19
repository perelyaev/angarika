import { BillingError } from './billing.js';
import type { BillingPage } from './billing.js';

const CURSOR_PREFIX = 'billing:';

/** Курсор — id последней строки страницы, закодированный как непрозрачная строка. */
export function encodeCursor(id: number): string {
  return Buffer.from(`${CURSOR_PREFIX}${String(id)}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): number {
  const invalid = (): BillingError =>
    new BillingError('invalid', 'billing.cursor: недопустимый курсор');

  if (cursor === '') throw invalid();
  let decoded: string;
  try {
    decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  } catch {
    throw invalid();
  }
  if (!decoded.startsWith(CURSOR_PREFIX)) throw invalid();
  const id = Number(decoded.slice(CURSOR_PREFIX.length));
  if (!Number.isSafeInteger(id) || id < 0) throw invalid();
  return id;
}

/**
 * Собирает страницу из `limit + 1` строк: лишняя строка — признак следующей
 * страницы, поэтому `nextCursor` не врёт на границе.
 */
export function pageOf<T extends { readonly id: number }>(
  rows: readonly T[],
  limit: number,
): BillingPage<T> {
  if (rows.length <= limit) return { items: rows };
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return last === undefined ? { items } : { items, nextCursor: encodeCursor(last.id) };
}
