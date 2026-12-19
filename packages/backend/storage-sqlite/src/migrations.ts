/**
 * Совместимый реэкспорт: SQLite-драйвер миграций переехал в фундамент
 * `@angarika/migrations/sqlite`, чтобы от него не зависели конкретные адаптеры
 * (очередь не должна тянуть за собой storage-sqlite).
 */
export {
  createSqliteMigrationStore,
  MIGRATIONS_TABLE,
  SqliteMigrationStore,
  type SqliteMigrationStoreOptions,
} from '@angarika/migrations/sqlite';
