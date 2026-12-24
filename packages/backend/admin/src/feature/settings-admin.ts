import type {
  Settings,
  SettingsDefinitionMap,
  SettingsIssue,
  SettingsPatch,
  SettingsSnapshot,
  SettingsUpdateResult,
  SettingsValues,
} from '@angarika/settings';
import {
  AdminCommandError,
  defineAdminCommand,
  type AdminCommandDefinition,
  type AdminIssue,
  type AdminSettingField,
  type AdminSettingsPanelDescriptor,
} from '../index.js';
import type { Admin } from './admin.js';

export interface SettingsAdminOptions {
  /** Префикс id команд и панели; по умолчанию `settings`. */
  readonly prefix?: string;
  readonly title?: string;
  readonly description?: string;
  readonly readCapability?: string;
  readonly writeCapability?: string;
  readonly order?: number;
}

export interface SettingsUpdateInput {
  readonly expectedVersion: number;
  readonly values: Readonly<Record<string, unknown>>;
}

const ID_PATTERN = /^[a-z][A-Za-z0-9]*$/u;

/**
 * Подключает типизированные настройки к Admin API:
 * read-команду, CAS-команду обновления и декларативную панель для UI.
 *
 * Доменный код по-прежнему читает значения через `settings.get()`, не зная
 * о сессиях, манифесте и командах.
 */
export function registerSettingsAdmin<D extends SettingsDefinitionMap>(
  admin: Admin,
  settings: Settings<D>,
  options: SettingsAdminOptions = {},
): void {
  const prefix = options.prefix ?? 'settings';
  if (!ID_PATTERN.test(prefix)) {
    throw new TypeError('registerSettingsAdmin: prefix должен быть lowerCamel-идентификатором');
  }
  const readCapability = options.readCapability ?? `${prefix}.read`;
  const writeCapability = options.writeCapability ?? `${prefix}.write`;
  const readId = `${prefix}.read`;
  const updateId = `${prefix}.update`;
  type Values = SettingsValues<D>;

  const readCommand: AdminCommandDefinition<
    undefined,
    SettingsSnapshot<Values>
  > = defineAdminCommand<undefined, SettingsSnapshot<Values>>({
    id: readId,
    title: `Прочитать: ${options.title ?? 'Настройки'}`,
    description: 'Текущие значения настроек и их версия',
    capability: readCapability,
    mutates: false,
    run: () => settings.read(),
  });

  const updateCommand: AdminCommandDefinition<
    SettingsUpdateInput,
    SettingsUpdateResult<Values>
  > = defineAdminCommand<SettingsUpdateInput, SettingsUpdateResult<Values>>({
    id: updateId,
    title: `Изменить: ${options.title ?? 'Настройки'}`,
    description: 'Проверяет значения, сохраняет их с проверкой версии и пишет аудит',
    capability: writeCapability,
    mutates: true,
    input: SETTINGS_UPDATE_INPUT_SCHEMA,
    run: async (input, context) => {
      try {
        return await settings.update(input.values as SettingsPatch<D>, {
          expectedVersion: input.expectedVersion,
          at: context.now.toISOString(),
        });
      } catch (error) {
        if (isSettingsValidationError(error)) {
          const issues: AdminIssue[] = error.issues.map((issue) => ({
            path: ['values', ...issue.path],
            message: issue.message,
          }));
          throw new AdminCommandError('validation_error', 'Проверьте поля', { issues });
        }
        if (isSettingsConflictError(error)) {
          throw new AdminCommandError(
            'conflict',
            'Настройки уже изменены в другой вкладке — обновите страницу',
          );
        }
        throw error;
      }
    },
    auditDetails: (output) => ({
      changedKeys: output.changedKeys,
      version: output.version,
    }),
  });

  const fields: AdminSettingField[] = settings
    .describe()
    .map((field) => ({ ...field, defaultValue: structuredClone(field.defaultValue) }));
  const panel: AdminSettingsPanelDescriptor = {
    kind: 'settings',
    id: prefix,
    title: options.title ?? 'Настройки',
    ...(options.description === undefined ? {} : { description: options.description }),
    capability: readCapability,
    order: options.order ?? 100,
    readCommand: readId,
    command: updateId,
    fields,
  };

  admin.registerCommand(readCommand);
  admin.registerCommand(updateCommand);
  admin.registerPanel(panel);
}

/**
 * Проверяет только оболочку команды. Каждое значение отдельно валидирует
 * @angarika/settings, чтобы ошибки имели путь values.<ключ>.
 */
const SETTINGS_UPDATE_INPUT_SCHEMA = {
  '~standard': {
    version: 1 as const,
    vendor: 'angarika-admin',
    validate(raw: unknown) {
      const issues: AdminIssue[] = [];
      if (!isPlainRecord(raw)) {
        return { issues: [{ path: [], message: 'Ожидается объект с expectedVersion и values' }] };
      }
      const expectedVersion = raw.expectedVersion;
      if (
        typeof expectedVersion !== 'number' ||
        !Number.isInteger(expectedVersion) ||
        expectedVersion < 0
      ) {
        issues.push({
          path: ['expectedVersion'],
          message: 'Ожидается неотрицательное целое число',
        });
      }
      const values = raw.values;
      if (!isPlainRecord(values)) {
        issues.push({ path: ['values'], message: 'Ожидается объект значений' });
      }
      if (issues.length > 0) return { issues };
      return {
        value: {
          expectedVersion: expectedVersion as number,
          values: values as Readonly<Record<string, unknown>>,
        },
      };
    },
  },
};

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value) as object | null;
  return prototype === Object.prototype || prototype === null;
}

function isSettingsValidationError(
  error: unknown,
): error is { readonly issues: readonly SettingsIssue[] } {
  return (
    error instanceof Error &&
    error.name === 'SettingsValidationError' &&
    Array.isArray((error as { readonly issues?: unknown }).issues)
  );
}

function isSettingsConflictError(error: unknown): boolean {
  return error instanceof Error && error.name === 'SettingsConflictError';
}
