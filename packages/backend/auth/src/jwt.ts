import { decodeBase64Url, encodeBase64Url } from './encoding.js';
import type { CryptoPort, Principal } from './port.js';

/**
 * JWT HS256 (RFC 7519) — минимальная, но полная реализация для наших нужд.
 *
 * Осознанно нет: iat-валидации, RS256/ES256, вложенных claims.
 * Всё это — по скоуп-гейту, когда появится реальная нужда (см. docs/auth.md).
 */

const HEADER = encodeBase64Url(
  new TextEncoder().encode(JSON.stringify({ alg: 'HS256', typ: 'JWT' })),
);

const encoder = new TextEncoder();
// fatal: битый UTF-8 — отказ, а не замена на U+FFFD: JSON.parse не должен
// получать «исправленные» байты.
const decoder = new TextDecoder('utf-8', { fatal: true });

/** Единственный алгоритм, который мы принимаем: allowlist, не «выбор по заголовку». */
const ALGORITHM = 'HS256';

export interface JwtSignOptions {
  /** Обязательно: бессрочных токенов по умолчанию не выпускаем. */
  expiresInSeconds: number;
  /** iss: только если задан. */
  issuer?: string;
  /** aud: только если задан. */
  audience?: string;
  /** Для тестов и детерминированных сценариев. */
  now?: number;
}

export interface JwtVerifyOptions {
  /** Текущее время в миллисекундах (как Date.now()), не в секундах. */
  now?: number;
  /** Проверяется только при заданном значении. */
  issuer?: string;
  /** Проверяется только при заданном значении; поддерживает aud-массив. */
  audience?: string;
  /** Допустимый clock skew в секундах; по умолчанию 0. */
  leewaySeconds?: number;
}

/**
 * Подписывает токен. payload — минимум: sub (id) и roles.
 * exp ставится всегда, `expiresInSeconds` обязателен.
 */
export function signJwt(
  principal: Principal,
  key: Uint8Array,
  crypto: CryptoPort,
  options: JwtSignOptions,
): string {
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);

  if (!Number.isSafeInteger(options.expiresInSeconds) || options.expiresInSeconds <= 0) {
    throw new RangeError('JWT: expiresInSeconds должен быть положительным целым');
  }

  const payload: Record<string, unknown> = {
    sub: principal.id,
    exp: nowSeconds + options.expiresInSeconds,
    iat: nowSeconds,
  };

  if (principal.roles !== undefined) payload.roles = principal.roles;
  if (options.issuer !== undefined) payload.iss = options.issuer;
  if (options.audience !== undefined) payload.aud = options.audience;

  const body = `${HEADER}.${encodeBase64Url(encoder.encode(JSON.stringify(payload)))}`;
  const signature = crypto.sign(encoder.encode(body), key);

  return `${body}.${encodeBase64Url(signature)}`;
}

/**
 * Проверяет токен. Любой «нормальный» отказ — null, без исключений:
 * структура, alg, подпись, exp. Исключение наружу — только от порта (баг).
 *
 * Порядок проверок: структура → alg (allowlist) → подпись → exp.
 * exp после подписи: иначе непроверенный токен сообщает «просрочен» и
 * превращается в оракул о содержимом.
 */
export function verifyJwt(
  token: unknown,
  key: Uint8Array,
  crypto: CryptoPort,
  options: JwtVerifyOptions = {},
): Principal | null {
  const leeway = options.leewaySeconds ?? 0;

  // Опция проверяется до разбора токена: невалидная конфигурация не должна
  // зависеть от содержимого запроса (мусорный токен не «лечит» ошибку опции).
  if (!Number.isSafeInteger(leeway) || leeway < 0) {
    throw new RangeError('JWT: leewaySeconds должен быть неотрицательным целым');
  }

  if (typeof token !== 'string') return null;

  const parts = token.split('.');
  if (parts.length !== 3) return null;

  const [headerPart, payloadPart, signaturePart] = parts;
  if (headerPart === undefined || payloadPart === undefined || signaturePart === undefined) {
    return null;
  }

  const header = parseSegment(headerPart);
  if (header === null) return null;

  // Allowlist: alg: none и подмена алгоритма отсекаются до проверки подписи.
  if (header.alg !== ALGORITHM) return null;

  // Никаких расширений JWT мы не поддерживаем: любое `crit` означает, что
  // токен требует обработки, которой нет, — такой токен невалиден (RFC 7515).
  if (header.crit !== undefined) return null;

  const signature = decodeBase64Url(signaturePart);
  if (signature === null) return null;

  if (!crypto.verify(encoder.encode(`${headerPart}.${payloadPart}`), signature, key)) {
    return null;
  }

  const payload = parseSegment(payloadPart);
  if (payload === null) return null;

  const subject = payload.sub;
  if (typeof subject !== 'string' || subject.length === 0) return null;

  const expires = payload.exp;
  // exp обязателен: токен без срока жизни — бессрочный, отклоняем.
  // NumericDate — целые секунды в безопасном диапазоне: Number.MAX_VALUE
  // формально «не истёк», но это не дата, а мусор; за 2^53 точность теряется.
  if (typeof expires !== 'number' || !Number.isSafeInteger(expires) || expires < 0) return null;

  // Сравниваем в секундах, как NumericDate. `expires <= now - leeway`
  // эквивалентно `expires + leeway <= now`, но не переполняется при
  // expires = Number.MAX_SAFE_INTEGER.
  const nowSeconds = Math.floor((options.now ?? Date.now()) / 1000);
  if (expires <= nowSeconds - leeway) return null;

  // nbf необязателен, но если он есть — токен до этого момента невалиден.
  const notBefore = payload.nbf;
  if (notBefore !== undefined) {
    if (typeof notBefore !== 'number' || !Number.isSafeInteger(notBefore) || notBefore < 0) {
      return null;
    }
    if (notBefore > nowSeconds + leeway) return null;
  }

  if (options.issuer !== undefined && payload.iss !== options.issuer) return null;

  if (options.audience !== undefined) {
    const audience = payload.aud;
    const matches = Array.isArray(audience)
      ? audience.includes(options.audience)
      : audience === options.audience;
    if (!matches) return null;
  }

  const rolesResult = parseRoles(payload.roles);
  if (!rolesResult.ok) return null;

  return rolesResult.roles === undefined
    ? { id: subject }
    : { id: subject, roles: rolesResult.roles };
}

function parseSegment(segment: string): Record<string, unknown> | null {
  const bytes = decodeBase64Url(segment);
  if (bytes === null) return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(decoder.decode(bytes));
  } catch {
    return null;
  }

  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return null;

  return parsed as Record<string, unknown>;
}

type RolesResult = { ok: true; roles?: readonly string[] } | { ok: false };

function parseRoles(value: unknown): RolesResult {
  if (value === undefined) return { ok: true };
  if (!Array.isArray(value)) return { ok: false };

  // Строго: roles: ["admin", 42] — некорректный клейм целиком, а не частичное
  // принятие. Тот же принцип, что TextDecoder({ fatal: true }).
  if (!value.every((role): role is string => typeof role === 'string')) return { ok: false };

  return { ok: true, roles: value };
}
