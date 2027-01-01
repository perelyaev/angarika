import { defineFeature, type FeatureDefinition, type FeatureHttpRoute } from '@angarika/core';
import type { Admin } from './feature/admin.js';

export {
  Admin,
  createAdmin,
  type AdminAppInfo,
  type AdminAuditRetentionOptions,
  type AdminLoginRateLimitOptions,
  type AdminOptions,
  type AdminResourcePanelOptions,
} from './feature/admin.js';
export type {
  AdminAuditAppendInput,
  AdminAuditExportQuery,
  AdminAuditPort,
  AdminAuditQuery,
  AdminCreatedMfaChallenge,
  AdminCreatedSession,
  AdminCreateSessionInput,
  AdminIdempotencyPort,
  AdminJsonValue,
  AdminMfaChallengeRow,
  AdminMfaPort,
  AdminOutboxPort,
  AdminSessionLookup,
  AdminSessionsPort,
  AdminStoragePort,
  AdminTransactionPort,
  AdminUserInsert,
  AdminUserRecord,
  AdminUsersPort,
} from './feature/ports.js';
export { registerAuditAdmin, type AuditAdminOptions } from './feature/audit-admin.js';
export { hashAdminPassword, isAdminPasswordHash, verifyAdminPassword } from './feature/password.js';
export { buildOtpauthUrl, generateTotpSecret, totpCode } from './feature/totp.js';
export {
  registerSecurityAdmin,
  type AdminSessionsView,
  type SecurityAdminOptions,
} from './feature/security-admin.js';
export { registerUsersAdmin, type UsersAdminOptions } from './feature/users-admin.js';
export {
  registerSettingsAdmin,
  type SettingsAdminOptions,
  type SettingsUpdateInput,
} from './feature/settings-admin.js';

export interface AdminFeatureDeps {
  readonly admin: Admin;
}

export interface AdminFeatureOptions {
  /**
   * Префикс Admin API, например `/admin/api`. Должен начинаться с `/` и не
   * иметь хвостового `/`. По умолчанию `/api` — прежняя совместимость.
   *
   * Явный префикс не регистрирует глобальный `/api/*`: админка живёт на своём
   * пути и не перехватывает API приложения. JSON-404 для неизвестных
   * admin-маршрутов остаётся, но только под самим префиксом.
   */
  readonly basePath?: string;
}

/** `/admin/api` → `/admin/api/session`; корневой `/` не разрешён. */
function normalizeBasePath(value: string | undefined): string {
  if (value === undefined) return '/api';
  if (typeof value !== 'string' || !value.startsWith('/')) {
    throw new TypeError('createAdminFeature: basePath должен начинаться с /');
  }
  if (value === '/' || value.endsWith('/') || value.includes('?') || value.includes('#')) {
    throw new TypeError(
      'createAdminFeature: basePath должен быть вида /admin/api без хвостового /, ? и #',
    );
  }
  if (/\/{2,}/u.test(value) || /[^\w\-/.]/u.test(value)) {
    throw new TypeError('createAdminFeature: basePath допускает только буквы, цифры, -, _, . и /');
  }
  return value;
}

/**
 * Привязка Admin API к приложению Angarika.
 *
 * Runtime `admin` принадлежит хосту: фича не закрывает БД и не создаёт
 * сессии за него. Маршруты Admin API (`/api` по умолчанию или явный
 * `basePath`) всегда отвечают JSON, включая 404/405.
 */
export function createAdminFeature(
  options: AdminFeatureOptions = {},
): FeatureDefinition<AdminFeatureDeps> {
  const basePath = normalizeBasePath(options.basePath);
  return defineFeature({
    name: 'admin',
    create(deps) {
      let started = false;
      const { admin } = deps;
      const route = (path: string): string => `${basePath}${path}`;
      const routes: FeatureHttpRoute[] = [
        {
          method: 'GET',
          path: route('/session'),
          rawBody: true,
          description: 'Текущая сессия администратора',
          handler: (ctx) => admin.handleSession(ctx),
        },
        {
          method: 'POST',
          path: route('/session'),
          rawBody: true,
          description: 'Вход владельца по паролю',
          handler: (ctx) => admin.handleLogin(ctx),
        },
        {
          method: 'DELETE',
          path: route('/session'),
          rawBody: true,
          description: 'Выход и отзыв серверной сессии',
          handler: (ctx) => admin.handleLogout(ctx),
        },
        {
          method: 'POST',
          path: route('/session/mfa'),
          rawBody: true,
          description: 'Второй шаг входа: код TOTP или резервный код',
          handler: (ctx) => admin.handleMfa(ctx),
        },
        {
          method: 'GET',
          path: route('/manifest'),
          rawBody: true,
          description: 'Навигация, панели и команды, доступные актору',
          handler: (ctx) => admin.handleManifest(ctx),
        },
        {
          method: 'POST',
          path: route('/commands/:id'),
          rawBody: true,
          description: 'Выполнение объявленной команды Admin API',
          handler: (ctx) => admin.handleCommand(ctx),
        },
        {
          method: 'GET',
          path: route('/system'),
          rawBody: true,
          description: 'Версия, health и время сборки',
          handler: (ctx) => admin.handleSystem(ctx),
        },
        {
          method: 'POST',
          path: route('/resources/:id/list'),
          rawBody: true,
          description: 'Страница декларативного read-only AdminResource',
          handler: (ctx) => admin.handleResourceList(ctx),
        },
      ];
      // JSON-404 только под самим префиксом: с явным `basePath` admin не
      // перехватывает глобальный `/api/*` и не мешает API приложения.
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        routes.push({
          method,
          path: route('/*'),
          rawBody: true,
          description: 'JSON-ответ для неизвестного admin-маршрута',
          handler: (ctx) => admin.handleApiFallback(ctx),
        });
      }

      return {
        routes,
        start() {
          started = true;
          return Promise.resolve();
        },
        stop() {
          started = false;
          return Promise.resolve();
        },
        health() {
          return Promise.resolve({
            status: started && !admin.closed ? 'ok' : 'unavailable',
            checks: {
              lifecycle: started ? 'ok' : 'unavailable',
              database: admin.closed ? 'unavailable' : 'ok',
            },
          });
        },
      };
    },
  });
}
