/**
 * Ошибка загрузки/сборки страницы.
 *
 * Отдельный тип, а не строка: handler должен отличить «страницу забыли
 * собрать» (500 с подсказкой) от ошибки `data()` (500 без внутренностей).
 */
export class PageBuildError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PageBuildError';
  }
}

/** `notFound()`: data/рендер просит 404-страницу. */
export class NotFoundError extends Error {
  constructor() {
    super('Страница не найдена');
    this.name = 'NotFoundError';
  }
}

export function notFound(): never {
  throw new NotFoundError();
}

/** Устойчиво к двум копиям пакета (src/dist, bundler). */
export function isNotFoundError(value: unknown): value is NotFoundError {
  return (
    value instanceof NotFoundError || (value instanceof Error && value.name === 'NotFoundError')
  );
}

export type RedirectStatus = 303 | 307 | 308;

/** `redirect()`: 3xx-ответ из data/рендера. */
export class RedirectError extends Error {
  readonly location: string;
  readonly status: RedirectStatus;

  constructor(location: string, status: RedirectStatus = 307) {
    const code: number = status;
    if (code !== 303 && code !== 307 && code !== 308) {
      throw new TypeError('redirect: status должен быть 303, 307 или 308');
    }
    const normalized = normalizeLocation(location);
    super(`redirect: ${normalized}`);
    this.name = 'RedirectError';
    this.location = normalized;
    this.status = code;
  }
}

export function redirect(location: string, status: RedirectStatus = 307): never {
  throw new RedirectError(location, status);
}

function normalizeLocation(location: string): string {
  if (typeof location !== 'string' || location.trim() === '') {
    throw new TypeError('redirect: location не должен быть пустым');
  }
  if (hasControlChars(location)) {
    throw new TypeError('redirect: location содержит управляющие символы');
  }
  let encoded: string;
  try {
    encoded = encodeURI(location);
  } catch {
    throw new TypeError('redirect: location не является валидным URL');
  }
  if (hasControlChars(encoded)) {
    throw new TypeError('redirect: location содержит управляющие символы');
  }
  return encoded;
}

function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.codePointAt(0);
    if (code !== undefined && (code < 0x20 || code === 0x7f)) return true;
  }
  return false;
}

export function isRedirectError(value: unknown): value is RedirectError {
  const status = (value as { status?: unknown } | null)?.status;
  return (
    value instanceof RedirectError ||
    (value instanceof Error &&
      value.name === 'RedirectError' &&
      typeof (value as { location?: unknown }).location === 'string' &&
      (status === 303 || status === 307 || status === 308))
  );
}
