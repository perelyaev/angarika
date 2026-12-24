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

/**
 * Привязка Admin API к приложению Angarika.
 *
 * Runtime `admin` принадлежит хосту: фича не закрывает БД и не создаёт
 * сессии за него. Маршруты `/api/*` всегда отвечают JSON, включая 404/405.
 */
export function createAdminFeature(): FeatureDefinition<AdminFeatureDeps> {
  return defineFeature({
    name: 'admin',
    create(deps) {
      let started = false;
      const { admin } = deps;
      const routes: FeatureHttpRoute[] = [
        {
          method: 'GET',
          path: '/api/session',
          rawBody: true,
          description: 'Текущая сессия администратора',
          handler: (ctx) => admin.handleSession(ctx),
        },
        {
          method: 'POST',
          path: '/api/session',
          rawBody: true,
          description: 'Вход владельца по паролю',
          handler: (ctx) => admin.handleLogin(ctx),
        },
        {
          method: 'DELETE',
          path: '/api/session',
          rawBody: true,
          description: 'Выход и отзыв серверной сессии',
          handler: (ctx) => admin.handleLogout(ctx),
        },
        {
          method: 'POST',
          path: '/api/session/mfa',
          rawBody: true,
          description: 'Второй шаг входа: код TOTP или резервный код',
          handler: (ctx) => admin.handleMfa(ctx),
        },
        {
          method: 'GET',
          path: '/api/manifest',
          rawBody: true,
          description: 'Навигация, панели и команды, доступные актору',
          handler: (ctx) => admin.handleManifest(ctx),
        },
        {
          method: 'POST',
          path: '/api/commands/:id',
          rawBody: true,
          description: 'Выполнение объявленной команды Admin API',
          handler: (ctx) => admin.handleCommand(ctx),
        },
        {
          method: 'GET',
          path: '/api/system',
          rawBody: true,
          description: 'Версия, health и время сборки',
          handler: (ctx) => admin.handleSystem(ctx),
        },
        {
          method: 'POST',
          path: '/api/resources/:id/list',
          rawBody: true,
          description: 'Страница декларативного read-only AdminResource',
          handler: (ctx) => admin.handleResourceList(ctx),
        },
      ];
      for (const method of ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'] as const) {
        routes.push({
          method,
          path: '/api/*',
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
