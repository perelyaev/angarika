import {
  defineAdminCommand,
  type AdminIssue,
  type AdminSchema,
  type AdminSecurityPanelDescriptor,
  type AdminSecurityPanelCommands,
  type AdminSessionSummary,
  type AdminMfaStatus,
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

interface MfaCodeInput {
  readonly code: string;
}

interface MfaDisableInput {
  readonly password: string;
  readonly code: string;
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

const MFA_CODE_INPUT: AdminSchema<MfaCodeInput> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const code = raw.code;
      if (typeof code !== 'string' || code.trim().length < 6 || code.length > 64) {
        return { issues: [{ path: ['code'], message: 'Ожидается код из приложения' }] };
      }
      return { value: { code: code.trim() } };
    },
  },
};

const MFA_DISABLE_INPUT: AdminSchema<MfaDisableInput> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const issues: AdminIssue[] = [];
      if (typeof raw.password !== 'string' || raw.password.length === 0) {
        issues.push({ path: ['password'], message: 'Введите текущий пароль' });
      }
      if (typeof raw.code !== 'string' || raw.code.trim().length < 6) {
        issues.push({ path: ['code'], message: 'Введите код из приложения' });
      }
      if (issues.length > 0) return { issues };
      return {
        value: {
          password: raw.password as string,
          code: (raw.code as string).trim(),
        },
      };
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
    mfaStatus: 'security.mfaStatus',
    mfaStart: 'security.mfaStart',
    mfaConfirm: 'security.mfaConfirm',
    mfaDisable: 'security.mfaDisable',
  };

  admin.registerCommand(
    defineAdminCommand<undefined, AdminSessionsView>({
      id: commands.sessions,
      title: 'Активные сессии владельца',
      description: 'Список сессий: устройство, IP, срок и признак текущей',
      capability: 'security.read',
      mutates: false,
      run: async (_input, context) => ({
        items: await admin.listSessions(context.actor.id, context.sessionId),
      }),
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
          actorId: context.actor.id,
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
      run: (input, context) => admin.revokeSession(input.id, context.actor.id),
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
      run: (_input, context) => admin.revokeAllSessions(context.actor.id),
      auditDetails: (output) => ({ removed: output.removed }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<undefined, AdminMfaStatus>({
      id: commands.mfaStatus ?? 'security.mfaStatus',
      title: 'Состояние двухфакторного входа',
      capability: 'security.read',
      mutates: false,
      run: (_input, context) => admin.mfaStatus(context.actor.id),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<undefined, { secret: string; otpauthUrl: string }>({
      id: commands.mfaStart ?? 'security.mfaStart',
      title: 'Начать подключение 2FA',
      description: 'Создаёт секрет TOTP; вход изменится только после подтверждения',
      capability: 'security.write',
      mutates: true,
      run: (_input, context) => admin.startMfaEnrollment(context.actor.id),
      auditDetails: () => ({ stage: 'started' }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<MfaCodeInput, { recoveryCodes: readonly string[]; enabledAt: string }>({
      id: commands.mfaConfirm ?? 'security.mfaConfirm',
      title: 'Подтвердить 2FA кодом',
      description: 'Включает второй фактор и выдаёт резервные коды (показываются один раз)',
      capability: 'security.write',
      mutates: true,
      input: MFA_CODE_INPUT,
      run: (input, context) =>
        admin.confirmMfaEnrollment(input, context.now, context.actor.id, context.sessionId),
      auditDetails: (output) => ({
        recoveryCodes: output.recoveryCodes.length,
        enabledAt: output.enabledAt,
      }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<MfaDisableInput, { disabled: true }>({
      id: commands.mfaDisable ?? 'security.mfaDisable',
      title: 'Выключить 2FA',
      description: 'Требует пароль и действующий код',
      capability: 'security.write',
      mutates: true,
      danger: true,
      input: MFA_DISABLE_INPUT,
      run: (input, context) =>
        admin.disableMfa(input, context.now, context.actor.id, context.sessionId),
      auditDetails: () => ({ disabled: true }),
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
