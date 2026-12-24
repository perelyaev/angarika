import {
  defineAdminCommand,
  type AdminIssue,
  type AdminSchema,
  type AdminSecurityPanelDescriptor,
  type AdminSecurityPanelCommands,
  type AdminSessionSummary,
} from '../index.js';
import type { Admin } from './admin.js';

export interface SecurityAdminOptions {
  readonly panelId?: string;
  readonly title?: string;
  readonly description?: string;
  readonly order?: number;
}

interface ChangePasswordInput {
  readonly currentPassword: string;
  readonly newPassword: string;
}

interface RevokeSessionInput {
  readonly id: string;
}

export interface AdminSessionsView {
  readonly items: readonly AdminSessionSummary[];
}

const CHANGE_PASSWORD_INPUT: AdminSchema<ChangePasswordInput> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const issues: AdminIssue[] = [];
      for (const key of ['currentPassword', 'newPassword'] as const) {
        const value = raw[key];
        if (typeof value !== 'string' || value.length === 0 || value.length > 1024) {
          issues.push({ path: [key], message: 'Ожидается непустая строка до 1024 символов' });
        }
      }
      if (issues.length > 0) return { issues };
      return {
        value: {
          currentPassword: raw.currentPassword as string,
          newPassword: raw.newPassword as string,
        },
      };
    },
  },
};

const REVOKE_SESSION_INPUT: AdminSchema<RevokeSessionInput> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const id = raw.id;
      if (typeof id !== 'string' || !/^[A-Za-z0-9_-]{8,64}$/u.test(id)) {
        return { issues: [{ path: ['id'], message: 'Некорректный id сессии' }] };
      }
      return { value: { id } };
    },
  },
};

/**
 * Регистрирует панель безопасности: смена пароля, список сессий, отзыв одной
 * сессии и «выйти на всех устройствах». Пароли не попадают в аудит.
 */
export function registerSecurityAdmin(admin: Admin, options: SecurityAdminOptions = {}): void {
  const commands: AdminSecurityPanelCommands = {
    sessions: 'security.sessions',
    changePassword: 'security.changePassword',
    revokeSession: 'security.revokeSession',
    logoutEverywhere: 'security.logoutEverywhere',
  };

  admin.registerCommand(
    defineAdminCommand<undefined, AdminSessionsView>({
      id: commands.sessions,
      title: 'Активные сессии владельца',
      description: 'Список сессий: устройство, IP, срок и признак текущей',
      capability: 'security.read',
      mutates: false,
      run: (_input, context) => ({ items: admin.listSessions(context.sessionId) }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<ChangePasswordInput, { sessionsRevoked: number; updatedAt: string }>({
      id: commands.changePassword,
      title: 'Сменить пароль владельца',
      capability: 'security.write',
      mutates: true,
      input: CHANGE_PASSWORD_INPUT,
      run: (input, context) =>
        admin.changePassword(input, {
          ...(context.sessionId === undefined ? {} : { sessionId: context.sessionId }),
        }),
      auditDetails: (output) => ({ sessionsRevoked: output.sessionsRevoked }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<RevokeSessionInput, { removed: number }>({
      id: commands.revokeSession,
      title: 'Завершить сессию',
      capability: 'security.write',
      mutates: true,
      input: REVOKE_SESSION_INPUT,
      run: (input) => admin.revokeSession(input.id),
      auditDetails: (output) => ({ removed: output.removed }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<undefined, { removed: number }>({
      id: commands.logoutEverywhere,
      title: 'Выйти на всех устройствах',
      description: 'Завершает все сессии, включая текущую',
      capability: 'security.write',
      mutates: true,
      danger: true,
      run: () => admin.revokeAllSessions(),
      auditDetails: (output) => ({ removed: output.removed }),
    }),
  );

  const panel: AdminSecurityPanelDescriptor = {
    kind: 'security',
    id: options.panelId ?? 'security',
    title: options.title ?? 'Безопасность',
    description:
      options.description ??
      'Пароль владельца и активные сессии. Смена пароля завершает остальные сессии.',
    capability: 'security.read',
    order: options.order ?? 800,
    commands,
    policy: { minLength: admin.passwordMinLength },
  };
  admin.registerPanel(panel);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}
