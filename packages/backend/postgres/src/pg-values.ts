/** Строка из `pg`-row: драйвер отдаёт unknown, приводим безопасно. */
export function pgString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

export function pgRequiredString(value: unknown): string {
  return typeof value === 'string' ? value : '';
}

export function pgNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string') return Number(value);
  return 0;
}

export function pgNumberOrNull(value: unknown): number | null {
  if (value === null || value === undefined) return null;
  return pgNumber(value);
}
