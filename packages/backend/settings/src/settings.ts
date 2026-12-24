import { isDeepStrictEqual } from 'node:util';
import { SettingsConflictError, SettingsValidationError } from './errors.js';
import type {
  SettingDefinition,
  Settings,
  SettingsDefinitionMap,
  SettingsFieldInfo,
  SettingsIssue,
  SettingsPatch,
  SettingsSnapshot,
  SettingsStore,
  SettingsUpdateOptions,
  SettingsUpdateResult,
  SettingsValues,
} from './types.js';
import {
  isPlainRecord,
  jsonIssues,
  resolveKind,
  validateDefinition,
  validateKey,
  validateWithSchema,
} from './validation.js';

export interface SettingsOptions<D extends SettingsDefinitionMap> {
  readonly definition: D;
  readonly store: SettingsStore;
  /** Пространство ключей в общем хранилище; по умолчанию `default`. */
  readonly namespace?: string;
}

const DEFAULT_NAMESPACE = 'default';
const NAMESPACE_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]*$/u;

/**
 * Объявляет типизированный набор runtime-настроек.
 *
 * Значения по умолчанию не пишутся в БД: хранятся только переопределения,
 * поэтому изменение default в коде применяется к незатронутым ключам.
 */
export function defineSettings<const D extends SettingsDefinitionMap>(definition: D): D {
  if (!isPlainRecord(definition)) {
    throw new TypeError('defineSettings: определения должны быть объектом');
  }
  const keys = Object.keys(definition);
  if (keys.length === 0) {
    throw new TypeError('defineSettings: нужна хотя бы одна настройка');
  }
  for (const key of keys) {
    validateKey(key);
    const setting = definition[key];
    if (setting === undefined) continue;
    validateDefinition(setting);
  }
  return definition;
}

export function describeSettings(definition: SettingsDefinitionMap): readonly SettingsFieldInfo[] {
  return Object.entries(definition).map(([key, setting]) => {
    const info: {
      key: string;
      label: string;
      description?: string;
      kind: SettingsFieldInfo['kind'];
      required: boolean;
      defaultValue: unknown;
    } = {
      key,
      label: setting.label ?? key,
      kind: resolveKind(setting),
      required: setting.required ?? true,
      defaultValue: setting.default,
    };
    if (setting.description !== undefined) info.description = setting.description;
    return info;
  });
}

export function createSettings<const D extends SettingsDefinitionMap>(
  options: SettingsOptions<D>,
): Settings<D> {
  const definition = defineSettings(options.definition);
  const namespace = options.namespace ?? DEFAULT_NAMESPACE;
  if (!NAMESPACE_PATTERN.test(namespace)) {
    throw new TypeError(
      'createSettings: namespace должен начинаться с буквы/цифры и содержать только буквы, цифры, . _ -',
    );
  }
  const { store } = options;
  const keys = Object.keys(definition) as (keyof D & string)[];
  const fields = describeSettings(definition);

  async function resolveSnapshot(): Promise<{
    record: Awaited<ReturnType<SettingsStore['read']>>;
    values: SettingsValues<D>;
    overrides: Readonly<Record<string, unknown>>;
  }> {
    const record = await store.read(namespace);
    if (
      typeof record.version !== 'number' ||
      !Number.isInteger(record.version) ||
      record.version < 0
    ) {
      throw new TypeError('settings: хранилище вернуло некорректную версию');
    }
    if (!isPlainRecord(record.values)) {
      throw new TypeError('settings: хранилище вернуло некорректные значения');
    }

    const issues: SettingsIssue[] = [];
    const entries: [string, unknown][] = [];
    for (const key of keys) {
      const setting = settingOf(definition, key);
      const hasOverride = Object.prototype.hasOwnProperty.call(record.values, key);
      const raw = hasOverride ? record.values[key] : setting.default;
      const checked = await validateWithSchema(setting.schema, raw);
      if (!checked.ok) {
        for (const issue of checked.issues) {
          issues.push({ path: [key, ...issue.path], message: issue.message });
        }
        continue;
      }
      const json = jsonIssues(checked.value, [key]);
      if (json.length > 0) {
        issues.push(...json);
        continue;
      }
      entries.push([key, checked.value]);
    }
    if (issues.length > 0) {
      throw new SettingsValidationError('Настройки не прошли проверку схемы', issues);
    }

    return {
      record,
      values: Object.fromEntries(entries) as SettingsValues<D>,
      overrides: record.values,
    };
  }

  return {
    namespace,
    definition,
    async read(): Promise<SettingsSnapshot<SettingsValues<D>>> {
      const resolved = await resolveSnapshot();
      return {
        values: resolved.values,
        version: resolved.record.version,
        updatedAt: resolved.record.updatedAt,
      };
    },
    async get<K extends keyof SettingsValues<D>>(key: K): Promise<SettingsValues<D>[K]> {
      if (!(keys as readonly string[]).includes(key as string)) {
        throw new RangeError(`settings: неизвестная настройка ${String(key)}`);
      }
      const snapshot = await resolveSnapshot();
      return snapshot.values[key];
    },
    async update(
      patch: SettingsPatch<D>,
      updateOptions: SettingsUpdateOptions,
    ): Promise<SettingsUpdateResult<SettingsValues<D>>> {
      assertExpectedVersion(updateOptions.expectedVersion);
      const at = updateOptions.at ?? new Date().toISOString();
      assertTimestamp(at);
      if (!isPlainRecord(patch)) {
        throw new TypeError('settings.update: patch должен быть объектом');
      }

      const issues: SettingsIssue[] = [];
      const validated: Record<string, unknown> = {};
      const rawToStore: Record<string, unknown> = {};
      for (const [key, raw] of Object.entries(patch)) {
        if (!Object.prototype.hasOwnProperty.call(definition, key)) {
          issues.push({ path: [key], message: 'Неизвестная настройка' });
          continue;
        }
        const setting = settingOf(definition, key);
        const checked = await validateWithSchema(setting.schema, raw);
        if (!checked.ok) {
          for (const issue of checked.issues) {
            issues.push({ path: [key, ...issue.path], message: issue.message });
          }
          continue;
        }
        const rawJson = jsonIssues(raw, [key]);
        if (rawJson.length > 0) {
          issues.push(...rawJson);
          continue;
        }
        const json = jsonIssues(checked.value, [key]);
        if (json.length > 0) {
          issues.push(...json);
          continue;
        }
        validated[key] = checked.value;
        rawToStore[key] = raw;
      }
      if (issues.length > 0) {
        throw new SettingsValidationError('Настройки не прошли проверку', issues);
      }

      const current = await resolveSnapshot();
      if (current.record.version !== updateOptions.expectedVersion) {
        throw new SettingsConflictError(updateOptions.expectedVersion, current.record.version);
      }

      const changedKeys: string[] = [];
      for (const key of Object.keys(validated)) {
        const before = (current.values as Record<string, unknown>)[key];
        if (!isDeepStrictEqual(before, validated[key])) changedKeys.push(key);
      }

      // В хранилище лежит исходный вход, а не результат преобразования схемы:
      // иначе неидемпотентный transform применялся бы повторно при каждом чтении.
      const nextOverrides = { ...current.overrides, ...rawToStore };
      const storeOverrides: Record<string, unknown> = {};
      for (const key of keys) {
        if (Object.prototype.hasOwnProperty.call(nextOverrides, key)) {
          storeOverrides[key] = nextOverrides[key];
        }
      }

      const written = await store.compareAndSet(namespace, {
        expectedVersion: updateOptions.expectedVersion,
        values: storeOverrides,
        updatedAt: at,
      });
      if (!written.ok) {
        throw new SettingsConflictError(updateOptions.expectedVersion, written.currentVersion);
      }

      return {
        values: { ...current.values, ...validated },
        version: written.version,
        updatedAt: at,
        changedKeys,
      };
    },
    describe(): readonly SettingsFieldInfo[] {
      return fields;
    },
  };
}

function assertExpectedVersion(version: number): void {
  if (typeof version !== 'number' || !Number.isInteger(version) || version < 0) {
    throw new RangeError('settings.update: expectedVersion должен быть неотрицательным целым');
  }
}

function settingOf(definition: SettingsDefinitionMap, key: string): SettingDefinition {
  const setting = definition[key];
  if (setting === undefined) {
    throw new TypeError(`settings: отсутствует описание настройки ${key}`);
  }
  return setting;
}

function assertTimestamp(value: string): void {
  if (typeof value !== 'string' || Number.isNaN(Date.parse(value))) {
    throw new RangeError('settings.update: at должен быть корректной датой ISO');
  }
}
