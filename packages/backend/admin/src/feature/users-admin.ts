import {
  defineAdminCommand,
  type AdminIssue,
  type AdminRole,
  type AdminSchema,
  type AdminUserSummary,
  type AdminUsersPanelDescriptor,
} from '../index.js';
import type { Admin } from './admin.js';

export interface UsersAdminOptions {
  readonly panelId?: string;
  readonly title?: string;
  readonly description?: string;
  readonly order?: number;
}

interface CreateUserInput {
  readonly username: string;
  readonly password: string;
  readonly role: AdminRole;
}

interface SetRoleInput {
  readonly id: string;
  readonly role: AdminRole;
}

interface SetDisabledInput {
  readonly id: string;
  readonly disabled: boolean;
}

interface ResetPasswordInput {
  readonly id: string;
  readonly password: string;
}

const ROLES: readonly { readonly value: AdminRole; readonly label: string }[] = [
  { value: 'owner', label: 'Владелец' },
  { value: 'editor', label: 'Редактор' },
  { value: 'viewer', label: 'Наблюдатель' },
];
const ROLE_VALUES = new Set<string>(ROLES.map((role) => role.value));

function isRole(value: unknown): value is AdminRole {
  return typeof value === 'string' && ROLE_VALUES.has(value);
}

const CREATE_INPUT: AdminSchema<CreateUserInput> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const issues: AdminIssue[] = [];
      if (typeof raw.username !== 'string' || raw.username.trim() === '') {
        issues.push({ path: ['username'], message: 'Введите логин' });
      }
      if (typeof raw.password !== 'string' || raw.password.length < 8) {
        issues.push({ path: ['password'], message: 'Пароль слишком короткий' });
      }
      if (!isRole(raw.role)) {
        issues.push({ path: ['role'], message: 'Допустимо: owner, editor, viewer' });
      }
      if (issues.length > 0) return { issues };
      return {
        value: {
          username: (raw.username as string).trim().toLowerCase(),
          password: raw.password as string,
          role: raw.role as AdminRole,
        },
      };
    },
  },
};

const SET_ROLE_INPUT: AdminSchema<SetRoleInput> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const issues: AdminIssue[] = [];
      if (typeof raw.id !== 'string' || raw.id.trim() === '') {
        issues.push({ path: ['id'], message: 'Ожидается id пользователя' });
      }
      if (!isRole(raw.role)) {
        issues.push({ path: ['role'], message: 'Допустимо: owner, editor, viewer' });
      }
      if (issues.length > 0) return { issues };
      return { value: { id: raw.id as string, role: raw.role as AdminRole } };
    },
  },
};

const SET_DISABLED_INPUT: AdminSchema<SetDisabledInput> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const issues: AdminIssue[] = [];
      if (typeof raw.id !== 'string' || raw.id.trim() === '') {
        issues.push({ path: ['id'], message: 'Ожидается id пользователя' });
      }
      if (typeof raw.disabled !== 'boolean') {
        issues.push({ path: ['disabled'], message: 'Ожидается true или false' });
      }
      if (issues.length > 0) return { issues };
      return { value: { id: raw.id as string, disabled: raw.disabled as boolean } };
    },
  },
};

const RESET_PASSWORD_INPUT: AdminSchema<ResetPasswordInput> = {
  '~standard': {
    version: 1,
    vendor: 'angarika-admin',
    validate(raw) {
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект запроса' }] };
      }
      const issues: AdminIssue[] = [];
      if (typeof raw.id !== 'string' || raw.id.trim() === '') {
        issues.push({ path: ['id'], message: 'Ожидается id пользователя' });
      }
      if (typeof raw.password !== 'string' || raw.password.length < 8) {
        issues.push({ path: ['password'], message: 'Пароль слишком короткий' });
      }
      if (issues.length > 0) return { issues };
      return { value: { id: raw.id as string, password: raw.password as string } };
    },
  },
};

/**
 * Регистрирует панель «Пользователи» и команды управления ролями.
 * Команды требуют `users.read` / `users.write`: по умолчанию их получает
 * только владелец, поэтому редактор и наблюдатель панель не видят.
 */
export function registerUsersAdmin(admin: Admin, options: UsersAdminOptions = {}): void {
  const commands = {
    list: 'users.list',
    create: 'users.create',
    setRole: 'users.setRole',
    setDisabled: 'users.setDisabled',
    resetPassword: 'users.resetPassword',
  };

  admin.registerCommand(
    defineAdminCommand<undefined, { readonly items: readonly AdminUserSummary[] }>({
      id: commands.list,
      title: 'Список пользователей',
      capability: 'users.read',
      mutates: false,
      run: async () => ({ items: await admin.listUsers() }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<CreateUserInput, AdminUserSummary>({
      id: commands.create,
      title: 'Создать пользователя',
      description: 'Пароль задаётся владельцем; логин — lower-case латиница',
      capability: 'users.write',
      mutates: true,
      input: CREATE_INPUT,
      run: (input, context) => admin.createUser(input, context.actor.id),
      auditDetails: (output) => ({ userId: output.id, role: output.role }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<SetRoleInput, AdminUserSummary>({
      id: commands.setRole,
      title: 'Сменить роль пользователя',
      capability: 'users.write',
      mutates: true,
      input: SET_ROLE_INPUT,
      run: (input, context) => admin.setUserRole(input, context.actor.id),
      auditDetails: (output) => ({ userId: output.id, role: output.role }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<SetDisabledInput, AdminUserSummary>({
      id: commands.setDisabled,
      title: 'Отключить или включить пользователя',
      description: 'Отключение сразу завершает его сессии',
      capability: 'users.write',
      mutates: true,
      danger: true,
      input: SET_DISABLED_INPUT,
      run: (input, context) => admin.setUserDisabled(input, context.actor.id),
      auditDetails: (output) => ({ userId: output.id, disabled: output.disabled }),
    }),
  );

  admin.registerCommand(
    defineAdminCommand<ResetPasswordInput, { readonly revoked: number }>({
      id: commands.resetPassword,
      title: 'Сбросить пароль пользователя',
      description: 'Задаёт новый пароль и завершает сессии пользователя',
      capability: 'users.write',
      mutates: true,
      danger: true,
      input: RESET_PASSWORD_INPUT,
      run: (input, context) => admin.resetUserPassword(input, context.actor.id),
      auditDetails: (output) => ({ revoked: output.revoked }),
    }),
  );

  const panel: AdminUsersPanelDescriptor = {
    kind: 'users',
    id: options.panelId ?? 'users',
    title: options.title ?? 'Пользователи',
    description:
      options.description ??
      'Роли: владелец, редактор (контент и медиа), наблюдатель (только чтение).',
    capability: 'users.read',
    order: options.order ?? 700,
    commands,
    roles: ROLES,
    policy: { minLength: admin.passwordMinLength },
  };
  admin.registerPanel(panel);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}
