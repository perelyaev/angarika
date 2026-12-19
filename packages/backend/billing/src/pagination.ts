import { BillingError } from './billing.js';
import type { BillingPage } from './billing.js';

const CURSOR_PREFIX = 'billing:';
const DEAD_CURSOR_PREFIX = 'billing-dead:';

/** Курсор — id последней строки страницы, закодированный как непрозрачная строка. */
export function encodeCursor(id: number): string {
  return Buffer.from(`${CURSOR_PREFIX}${String(id)}`, 'utf8').toString('base64url');
}

export function decodeCursor(cursor: string): number {
  const id = parseCursor(cursor, CURSOR_PREFIX, /^[0-9]+$/u);
  if (encodeCursor(id) !== cursor) throw invalidCursor();
  return id;
}

export interface DeadCursor {
  readonly deadSeq: number;
  readonly id: number;
}

/** Курсор dead-очереди: монотонный номер смерти, затем id как tie-breaker. */
export function encodeDeadCursor(cursor: DeadCursor): string {
  return Buffer.from(
    `${DEAD_CURSOR_PREFIX}${String(cursor.deadSeq)}:${String(cursor.id)}`,
    'utf8',
  ).toString('base64url');
}

export function decodeDeadCursor(cursor: string): DeadCursor {
  const decoded = decodeValue(cursor, DEAD_CURSOR_PREFIX);
  const match = /^([0-9]+):([0-9]+)$/u.exec(decoded);
  if (match === null) throw invalidCursor();
  const deadSeq = Number(match[1]);
  const id = Number(match[2]);
  if (!Number.isSafeInteger(deadSeq) || !Number.isSafeInteger(id)) throw invalidCursor();
  const parsed = { deadSeq, id };
  if (encodeDeadCursor(parsed) !== cursor) throw invalidCursor();
  return parsed;
}

function invalidCursor(): BillingError {
  return new BillingError('invalid', 'billing.cursor: недопустимый курсор');
}

function decodeValue(cursor: string, prefix: string): string {
  if (cursor === '') throw invalidCursor();
  const decoded = Buffer.from(cursor, 'base64url').toString('utf8');
  if (!decoded.startsWith(prefix)) throw invalidCursor();
  return decoded.slice(prefix.length);
}

function parseCursor(cursor: string, prefix: string, pattern: RegExp): number {
  const raw = decodeValue(cursor, prefix);
  if (!pattern.test(raw)) throw invalidCursor();
  const value = Number(raw);
  if (!Number.isSafeInteger(value)) throw invalidCursor();
  return value;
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

/** Страница dead-очереди: курсор несёт монотонный dead_seq и id. */
export function deadPageOf<T extends { readonly id: number; readonly deadSeq: number }>(
  rows: readonly T[],
  limit: number,
): BillingPage<T> {
  if (rows.length <= limit) return { items: rows };
  const items = rows.slice(0, limit);
  const last = items[items.length - 1];
  return last === undefined
    ? { items }
    : { items, nextCursor: encodeDeadCursor({ deadSeq: last.deadSeq, id: last.id }) };
}
