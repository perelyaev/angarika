import type { Migration } from '@angarika/migrations';

/** Идентификатор миграции; сортируется после `001_queue_schema`. */
export const BILLING_SCHEMA_MIGRATION_ID = '002_billing_schema';

/**
 * Схема биллинга из `docs/adr/0007-billing.md`.
 *
 * SQLite-триггеры делают ledger физически append-only. Inbox хранит журнал
 * исходов: partial unique index разрешает только одно разрешение
 * (applied/mismatch/failed) на provider-prefixed event_id, а duplicate-строки
 * остаются наблюдаемым аудитом повторных доставок.
 */
export const billingSchemaMigration: Migration = {
  id: BILLING_SCHEMA_MIGRATION_ID,
  up: `
    CREATE TABLE billing_invoices (
      id           TEXT PRIMARY KEY,
      customer_id  TEXT NOT NULL,
      currency     TEXT NOT NULL CHECK (length(currency) = 3 AND currency = upper(currency)),
      status       TEXT NOT NULL CHECK (status IN (
        'open', 'partially_paid', 'paid', 'partially_refunded', 'refunded', 'void'
      )),
      total_minor  INTEGER NOT NULL CHECK (total_minor >= 0),
      created_at   INTEGER NOT NULL,
      updated_at   INTEGER NOT NULL
    );

    CREATE INDEX billing_invoices_customer
      ON billing_invoices(customer_id, created_at);

    CREATE TABLE billing_invoice_items (
      id                 TEXT PRIMARY KEY,
      invoice_id         TEXT NOT NULL REFERENCES billing_invoices(id) ON DELETE RESTRICT,
      position           INTEGER NOT NULL CHECK (position >= 0),
      description        TEXT NOT NULL,
      quantity           INTEGER NOT NULL CHECK (quantity > 0),
      unit_amount_minor  INTEGER NOT NULL CHECK (unit_amount_minor >= 0),
      amount_minor       INTEGER NOT NULL CHECK (
        amount_minor >= 0 AND amount_minor = quantity * unit_amount_minor
      ),
      UNIQUE (invoice_id, position)
    );

    CREATE INDEX billing_invoice_items_invoice
      ON billing_invoice_items(invoice_id);

    CREATE TABLE billing_payment_attempts (
      id                 TEXT PRIMARY KEY,
      invoice_id         TEXT NOT NULL REFERENCES billing_invoices(id) ON DELETE RESTRICT,
      provider           TEXT NOT NULL CHECK (length(provider) > 0),
      idempotency_key    TEXT NOT NULL CHECK (length(idempotency_key) > 0),
      amount_minor       INTEGER NOT NULL CHECK (amount_minor > 0),
      currency           TEXT NOT NULL CHECK (length(currency) = 3 AND currency = upper(currency)),
      status             TEXT NOT NULL CHECK (status IN (
        'pending', 'created', 'succeeded', 'failed', 'canceled'
      )),
      provider_payment_id TEXT,
      payment_url        TEXT,
      created_at         INTEGER NOT NULL,
      updated_at         INTEGER NOT NULL,
      UNIQUE (provider, idempotency_key)
    );

    CREATE UNIQUE INDEX billing_payment_attempts_provider_payment
      ON billing_payment_attempts(provider, provider_payment_id)
      WHERE provider_payment_id IS NOT NULL;

    CREATE INDEX billing_payment_attempts_invoice
      ON billing_payment_attempts(invoice_id, created_at);

    CREATE TABLE billing_inbox_events (
      id                INTEGER PRIMARY KEY AUTOINCREMENT,
      event_id          TEXT NOT NULL,
      provider          TEXT NOT NULL CHECK (length(provider) > 0),
      provider_event_id TEXT NOT NULL CHECK (length(provider_event_id) > 0),
      event_type        TEXT NOT NULL,
      payment_id        TEXT,
      invoice_id        TEXT REFERENCES billing_invoices(id) ON DELETE RESTRICT,
      attempt_id        TEXT REFERENCES billing_payment_attempts(id) ON DELETE RESTRICT,
      status            TEXT NOT NULL CHECK (status IN (
        'applied', 'duplicate', 'mismatch', 'failed', 'waiting'
      )),
      reason            TEXT NOT NULL DEFAULT '',
      raw_body          TEXT NOT NULL,
      received_at       INTEGER NOT NULL,
      processed_at      INTEGER NOT NULL,
      CHECK (event_id = provider || ':' || provider_event_id),
      CHECK (status NOT IN ('applied', 'waiting') OR (
        invoice_id IS NOT NULL AND attempt_id IS NOT NULL AND payment_id IS NOT NULL
      ))
    );

    CREATE UNIQUE INDEX billing_inbox_one_resolution
      ON billing_inbox_events(event_id)
      WHERE status IN ('applied', 'mismatch', 'failed', 'waiting');

    CREATE INDEX billing_inbox_status
      ON billing_inbox_events(status, id);

    CREATE INDEX billing_inbox_invoice
      ON billing_inbox_events(invoice_id, id);

    CREATE TABLE billing_ledger_entries (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      invoice_id     TEXT NOT NULL REFERENCES billing_invoices(id) ON DELETE RESTRICT,
      attempt_id     TEXT NOT NULL REFERENCES billing_payment_attempts(id) ON DELETE RESTRICT,
      inbox_id       INTEGER NOT NULL REFERENCES billing_inbox_events(id) ON DELETE RESTRICT,
      event_id       TEXT NOT NULL,
      entry_type     TEXT NOT NULL CHECK (entry_type IN ('payment', 'refund', 'adjustment')),
      amount_minor   INTEGER NOT NULL CHECK (amount_minor <> 0),
      currency       TEXT NOT NULL CHECK (length(currency) = 3 AND currency = upper(currency)),
      created_at     INTEGER NOT NULL,
      UNIQUE (inbox_id, entry_type),
      UNIQUE (event_id, entry_type)
    );

    CREATE INDEX billing_ledger_invoice
      ON billing_ledger_entries(invoice_id, id);

    CREATE INDEX billing_ledger_attempt
      ON billing_ledger_entries(attempt_id, id);

    CREATE TRIGGER billing_ledger_no_update
    BEFORE UPDATE ON billing_ledger_entries
    BEGIN
      SELECT RAISE(ABORT, 'billing_ledger_entries is append-only');
    END;

    CREATE TRIGGER billing_ledger_no_delete
    BEFORE DELETE ON billing_ledger_entries
    BEGIN
      SELECT RAISE(ABORT, 'billing_ledger_entries is append-only');
    END;

    CREATE TABLE billing_outbox (
      id               INTEGER PRIMARY KEY AUTOINCREMENT,
      effect_key       TEXT NOT NULL UNIQUE,
      invoice_id       TEXT NOT NULL REFERENCES billing_invoices(id) ON DELETE RESTRICT,
      inbox_id         INTEGER REFERENCES billing_inbox_events(id) ON DELETE RESTRICT,
      effect_type      TEXT NOT NULL CHECK (length(effect_type) > 0),
      payload_json     TEXT NOT NULL,
      status           TEXT NOT NULL CHECK (status IN ('pending', 'delivered', 'dead')),
      attempts         INTEGER NOT NULL DEFAULT 0 CHECK (attempts >= 0),
      next_attempt_at  INTEGER NOT NULL DEFAULT 0,
      last_error       TEXT,
      created_at       INTEGER NOT NULL,
      delivered_at     INTEGER,
      CHECK (status <> 'delivered' OR delivered_at IS NOT NULL)
    );

    CREATE INDEX billing_outbox_invoice_order
      ON billing_outbox(invoice_id, id);

    CREATE INDEX billing_outbox_pending
      ON billing_outbox(status, invoice_id, id);
  `,
  down: `
    DROP TRIGGER billing_ledger_no_delete;
    DROP TRIGGER billing_ledger_no_update;
    DROP TABLE billing_outbox;
    DROP TABLE billing_ledger_entries;
    DROP TABLE billing_inbox_events;
    DROP TABLE billing_payment_attempts;
    DROP TABLE billing_invoice_items;
    DROP TABLE billing_invoices;
  `,
};

/**
 * Момент смерти outbox-эффекта.
 *
 * `dead` — более поздний статус строки, поэтому порядок по `id` не является
 * порядком смерти: письмо с меньшим id может умереть после уже просмотренных
 * страниц. Админский обход dead-очереди идёт по `(dead_at, id)` и не теряет
 * такие письма.
 */
export const BILLING_OUTBOX_DEAD_AT_MIGRATION_ID = '003_billing_outbox_dead_at';

export const billingOutboxDeadAtMigration: Migration = {
  id: BILLING_OUTBOX_DEAD_AT_MIGRATION_ID,
  up: `
    ALTER TABLE billing_outbox ADD COLUMN dead_at INTEGER NOT NULL DEFAULT 0;
    ALTER TABLE billing_outbox ADD COLUMN dead_seq INTEGER NOT NULL DEFAULT 0;

    CREATE INDEX billing_outbox_dead_order
      ON billing_outbox(status, dead_seq, id);
  `,
  down: `
    DROP INDEX billing_outbox_dead_order;
    ALTER TABLE billing_outbox DROP COLUMN dead_seq;
    ALTER TABLE billing_outbox DROP COLUMN dead_at;
  `,
};

/**
 * Полный набор миграций биллинга в порядке применения.
 *
 * Хосту нужны обе: `003` добавляет `dead_at`/`dead_seq`, без неё dead-запросы
 * падают `no such column`. `createBillingFeature()` объявляет этот набор.
 */
export const billingMigrations: readonly Migration[] = [
  billingSchemaMigration,
  billingOutboxDeadAtMigration,
];
