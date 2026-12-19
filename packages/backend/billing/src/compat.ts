import type { DatabaseSync } from 'node:sqlite';
import {
  createBilling as createBillingWithStore,
  type BillingOptions,
  type BillingWithPages,
} from './billing.js';
import { createSqliteBillingStore } from './sqlite-store.js';

/**
 * Прежняя форма createBilling({ db, ... }) на время 1.x.
 *
 * Новый код передаёт `store` явно. Переходная обёртка только создаёт
 * SQLite-адаптер вокруг переданного соединения; владение им остаётся у хоста.
 *
 * Устаревшая форма: используйте `createBilling({ store, ... })` и
 * импортируйте `createSqliteBillingStore` из `@angarika/billing/sqlite`.
 */
export interface LegacySqliteBillingOptions extends Omit<BillingOptions, 'store'> {
  readonly db: DatabaseSync;
}

export function createBilling(
  options: BillingOptions | LegacySqliteBillingOptions,
): BillingWithPages {
  if ('store' in options) return createBillingWithStore(options);

  const { db, ...rest } = options;
  return createBillingWithStore({ ...rest, store: createSqliteBillingStore({ db }) });
}
