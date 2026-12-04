import type { Context } from './context.js';
import { expectedHttpError } from './errors.js';

/**
 * Аутентифицированный субъект. Минимум по скоуп-гейту: произвольный payload
 * не тянем до реальной нужды (профиль, tenant, scopes — когда понадобятся).
 */
export interface Principal {
  readonly id: string;
  readonly roles?: readonly string[];
}

/**
 * Порт аутентификации: только криптография.
 *
 * Извлечение токена (Authorization, позже cookie) — забота ядра, а не порта:
 * политика «откуда берём токен» остаётся нашей. Sync: проверка подписи —
 * чистые вычисления, без I/O (async-сессии — отдельное решение, когда появятся).
 *
 * Невалидный токен — `null`. Исключение — наружу (500): это баг реализации
 * порта, и тишина в виде 401 стоила бы часа диагностики.
 */
export interface AuthPort {
  verify(token: string): Principal | null;
}

/**
 * Guard — данные + поведение раздельно: name/roles читает IR без вызова,
 * check исполняет ядро после middleware и до валидации.
 *
 * Поведение отказа — только `throw HttpError`: второй механизм (Result)
 * нарушил бы правило «не даём двух способов».
 */
export interface Guard {
  readonly name: string;
  readonly roles?: readonly string[];
  check(ctx: Context): void;
}

/** Требует аутентификации: `ctx.principal` вычислен ядром лениво. */
export function requireAuth(): Guard {
  return {
    name: 'auth',
    check(ctx) {
      if (ctx.principal === null) {
        throw expectedHttpError(401, ctx.messages.unauthorized, { code: 'unauthorized' });
      }
    },
  };
}

/**
 * Требует одну из ролей.
 *
 * Без principal — 401, а не 403: сервер не знает, кто вы (идентичности нет),
 * а не знает, что вам нельзя. 403 — только когда субъект есть, но роли не те.
 */
export function requireRole(...roles: string[]): Guard {
  return {
    name: 'role',
    roles,
    check(ctx) {
      const principal = ctx.principal;

      if (principal === null) {
        throw expectedHttpError(401, ctx.messages.unauthorized, { code: 'unauthorized' });
      }

      const allowed = principal.roles?.some((role) => roles.includes(role)) ?? false;

      if (!allowed) {
        throw expectedHttpError(403, ctx.messages.forbidden, { code: 'forbidden' });
      }
    },
  };
}
