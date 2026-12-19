import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { MigrationRunner } from '@angarika/migrations';
import { createSqliteMigrationStore } from '@angarika/storage-sqlite';
import { createSqliteBillingStore } from './sqlite-store.js';
import {
  BILLING_OUTBOX_DEAD_AT_MIGRATION_ID,
  BILLING_SCHEMA_MIGRATION_ID,
  billingOutboxDeadAtMigration,
  billingSchemaMigration,
} from './migrations.js';

const directories: string[] = [];

function databasePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'angarika-billing-'));
  directories.push(directory);
  return join(directory, 'app.sqlite');
}

afterEach(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  directories.length = 0;
});

async function applySchema(): Promise<{
  readonly path: string;
  readonly applied: readonly string[];
}> {
  const path = databasePath();
  const store = createSqliteMigrationStore({ path });
  try {
    const result = await new MigrationRunner({
      store,
      migrations: [billingSchemaMigration],
    }).migrate();
    return { path, applied: result.applied.map((step) => step.id) };
  } finally {
    store.close();
  }
}

function seedInvoice(db: DatabaseSync): {
  readonly invoiceId: string;
  readonly attemptId: string;
  readonly inboxId: number;
} {
  db.exec('PRAGMA foreign_keys = ON');
  db.prepare(
    `INSERT INTO billing_invoices
      (id, customer_id, currency, status, total_minor, created_at, updated_at)
     VALUES ('inv_1', 'customer-host-1', 'RUB', 'open', 1000, 1000, 1000)`,
  ).run();
  db.prepare(
    `INSERT INTO billing_invoice_items
      (id, invoice_id, position, description, quantity, unit_amount_minor, amount_minor)
     VALUES ('item_1', 'inv_1', 0, 'A item', 2, 500, 1000)`,
  ).run();
  db.prepare(
    `INSERT INTO billing_payment_attempts
      (id, invoice_id, provider, idempotency_key, amount_minor, currency, status, created_at, updated_at)
     VALUES ('att_1', 'inv_1', 'yookassa', 'inv_1:att_1', 1000, 'RUB', 'created', 1000, 1000)`,
  ).run();
  const inbox = db
    .prepare(
      `INSERT INTO billing_inbox_events
      (event_id, provider, provider_event_id, event_type, payment_id, invoice_id, attempt_id,
       status, reason, raw_body, received_at, processed_at)
     VALUES ('yookassa:evt_1', 'yookassa', 'evt_1', 'payment.succeeded', 'pay_1', 'inv_1', 'att_1',
       'applied', '', '{"id":"evt_1"}', 1000, 1000)`,
    )
    .run();
  db.prepare(
    `INSERT INTO billing_ledger_entries
      (invoice_id, attempt_id, inbox_id, event_id, entry_type, amount_minor, currency, created_at)
     VALUES ('inv_1', 'att_1', ?, 'yookassa:evt_1', 'payment', 1000, 'RUB', 1000)`,
  ).run(inbox.lastInsertRowid);
  return {
    invoiceId: 'inv_1',
    attemptId: 'att_1',
    inboxId: Number(inbox.lastInsertRowid),
  };
}

describe('billing schema migration 002_billing_schema', () => {
  it('создаёт таблицы, индексы и триггеры; ledger физически append-only', async () => {
    const { path, applied } = await applySchema();
    expect(applied).toEqual([BILLING_SCHEMA_MIGRATION_ID]);

    const db = new DatabaseSync(path);
    try {
      const objects = db
        .prepare(
          "SELECT type, name FROM sqlite_master WHERE name LIKE 'billing_%' OR name = '_angarika_migrations'",
        )
        .all() as unknown as readonly { type: string; name: string }[];
      const names = new Set(objects.map((entry) => entry.name));
      for (const table of [
        'billing_invoices',
        'billing_invoice_items',
        'billing_payment_attempts',
        'billing_inbox_events',
        'billing_ledger_entries',
        'billing_outbox',
        '_angarika_migrations',
      ]) {
        expect(names.has(table), table).toBe(true);
      }
      expect(
        objects
          .filter((entry) => entry.type === 'trigger')
          .map((entry) => entry.name)
          .sort(),
      ).toEqual(['billing_ledger_no_delete', 'billing_ledger_no_update']);
      expect(names.has('billing_inbox_one_resolution')).toBe(true);
      expect(names.has('billing_ledger_no_update')).toBe(true);

      seedInvoice(db);
      expect(() =>
        db.prepare('UPDATE billing_ledger_entries SET amount_minor = 1 WHERE id = 1').run(),
      ).toThrow(/append-only/u);
      expect(() => db.prepare('DELETE FROM billing_ledger_entries WHERE id = 1').run()).toThrow(
        /append-only/u,
      );

      // duplicate — наблюдаемая строка, второе разрешение того же event_id запрещено.
      db.prepare(
        `INSERT INTO billing_inbox_events
          (event_id, provider, provider_event_id, event_type, payment_id, invoice_id, attempt_id,
           status, reason, raw_body, received_at, processed_at)
         VALUES ('yookassa:evt_1', 'yookassa', 'evt_1', 'payment.succeeded', 'pay_1', 'inv_1', 'att_1',
           'duplicate', 'already applied', '{"id":"evt_1"}', 1001, 1001)`,
      ).run();
      expect(() =>
        db
          .prepare(
            `INSERT INTO billing_inbox_events
            (event_id, provider, provider_event_id, event_type, payment_id, invoice_id, attempt_id,
             status, reason, raw_body, received_at, processed_at)
           VALUES ('yookassa:evt_1', 'yookassa', 'evt_1', 'payment.succeeded', 'pay_1', 'inv_1', 'att_1',
             'applied', '', '{"id":"evt_1"}', 1002, 1002)`,
          )
          .run(),
      ).toThrow(/UNIQUE|constraint/u);

      // CHECK-ограничения ловят расхождения до сервиса.
      expect(() =>
        db
          .prepare(
            `INSERT INTO billing_invoices
            (id, customer_id, currency, status, total_minor, created_at, updated_at)
           VALUES ('inv_bad', 'c', 'RUB', 'processing', 10, 1, 1)`,
          )
          .run(),
      ).toThrow();
      expect(() =>
        db
          .prepare(
            `INSERT INTO billing_invoice_items
            (id, invoice_id, position, description, quantity, unit_amount_minor, amount_minor)
           VALUES ('item_bad', 'inv_1', 1, 'bad', 2, 500, 900)`,
          )
          .run(),
      ).toThrow();
      expect(() =>
        db
          .prepare(
            `INSERT INTO billing_payment_attempts
            (id, invoice_id, provider, idempotency_key, amount_minor, currency, status, created_at, updated_at)
           VALUES ('att_bad', 'inv_1', 'yookassa', 'inv_1:att_1', 1000, 'RUB', 'pending', 1, 1)`,
          )
          .run(),
      ).toThrow();
      expect(() =>
        db
          .prepare(
            `INSERT INTO billing_inbox_events
            (event_id, provider, provider_event_id, event_type, status, reason, raw_body, received_at, processed_at)
           VALUES ('yookassa:evt_bad', 'yookassa', 'evt_bad', 'payment.succeeded', 'applied', '', '{}', 1, 1)`,
          )
          .run(),
      ).toThrow();
    } finally {
      db.close();
    }
  });

  it('rollback удаляет таблицы/триггеры, повторный migrate снова применяет схему', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path });
    try {
      const runner = new MigrationRunner({ store, migrations: [billingSchemaMigration] });
      await runner.migrate();
      const rolled = await runner.rollback({ steps: 1 });
      expect(rolled.rolledBack.map((step) => step.id)).toEqual([BILLING_SCHEMA_MIGRATION_ID]);

      const db = new DatabaseSync(path);
      try {
        const tables = db
          .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name LIKE 'billing_%'")
          .all() as unknown as readonly { name: string }[];
        expect(tables).toEqual([]);
        const triggers = db
          .prepare(
            "SELECT name FROM sqlite_master WHERE type = 'trigger' AND name LIKE 'billing_%'",
          )
          .all() as unknown as readonly { name: string }[];
        expect(triggers).toEqual([]);
      } finally {
        db.close();
      }

      const again = await runner.migrate();
      expect(again.applied.map((step) => step.id)).toEqual([BILLING_SCHEMA_MIGRATION_ID]);
    } finally {
      store.close();
    }
  });
});

describe('billing migration 003_billing_outbox_dead_at', () => {
  it('апгрейдит существующую БД: dead_at=0 по умолчанию и индекс порядка смерти', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path });
    try {
      const onlySchema = new MigrationRunner({ store, migrations: [billingSchemaMigration] });
      await onlySchema.migrate();

      const db = new DatabaseSync(path);
      seedInvoice(db);
      db.prepare(
        `INSERT INTO billing_outbox
          (effect_key, invoice_id, inbox_id, effect_type, payload_json, status, created_at)
         VALUES ('yookassa:evt_1:payment.succeeded', 'inv_1', 1, 'payment.succeeded', '{}', 'pending', 1000)`,
      ).run();
      db.close();

      const upgraded = new MigrationRunner({
        store,
        migrations: [billingSchemaMigration, billingOutboxDeadAtMigration],
      });
      const result = await upgraded.migrate();
      expect(result.applied.map((step) => step.id)).toEqual([BILLING_OUTBOX_DEAD_AT_MIGRATION_ID]);

      const check = new DatabaseSync(path);
      try {
        const row = check
          .prepare(
            "SELECT dead_at, dead_seq, (SELECT count(*) FROM sqlite_master WHERE type = 'index' AND name = 'billing_outbox_dead_order') AS has_index FROM billing_outbox",
          )
          .get() as unknown as { dead_at: number; dead_seq: number; has_index: number };
        expect(row.dead_at).toBe(0);
        expect(row.dead_seq).toBe(0);
        expect(row.has_index).toBe(1);
        check.prepare('UPDATE billing_outbox SET dead_at = 42, dead_seq = 1 WHERE id = 1').run();
        const updated = check
          .prepare('SELECT dead_at, dead_seq FROM billing_outbox WHERE id = 1')
          .get() as unknown as { dead_at: number; dead_seq: number };
        expect(updated.dead_at).toBe(42);
        expect(updated.dead_seq).toBe(1);
      } finally {
        check.close();
      }
    } finally {
      store.close();
    }
  });

  it('store на БД только с 002 отказывает с actionable-ошибкой, а не SQL-сбоем', async () => {
    const path = databasePath();
    const store = createSqliteMigrationStore({ path });
    try {
      await new MigrationRunner({ store, migrations: [billingSchemaMigration] }).migrate();
      const db = new DatabaseSync(path);
      try {
        expect(() => createSqliteBillingStore({ db })).toThrow(/003_billing_outbox_dead_at/u);
      } finally {
        db.close();
      }
    } finally {
      store.close();
    }
  });
});
