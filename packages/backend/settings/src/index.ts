export { SettingsConflictError, SettingsValidationError } from './errors.js';
export {
  createSettings,
  defineSettings,
  describeSettings,
  type SettingsOptions,
} from './settings.js';
export { MemorySettingsStore, createMemorySettingsStore } from './store-memory.js';
export {
  SqliteSettingsStore,
  createSqliteSettingsStore,
  type SqliteSettingsStoreOptions,
} from './store-sqlite.js';
export type {
  SettingDefinition,
  Settings,
  SettingsDefinitionMap,
  SettingsFieldInfo,
  SettingsInputKind,
  SettingsIssue,
  SettingsPatch,
  SettingsSchema,
  SettingsSchemaFailure,
  SettingsSchemaIssue,
  SettingsSchemaResult,
  SettingsSchemaSuccess,
  SettingsSnapshot,
  SettingsStore,
  SettingsStoreRecord,
  SettingsStoreUpdate,
  SettingsStoreWriteResult,
  SettingsUpdateOptions,
  SettingsUpdateResult,
  SettingsValues,
} from './types.js';

export const VERSION = '0.1.0';
