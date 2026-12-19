/* eslint-disable @typescript-eslint/require-await -- DatabaseSync синхронный, Promise-фасад для контракта */
import type { DatabaseSync } from 'node:sqlite';
import {
  BILLING_METADATA_ATTEMPT_ID,
  BILLING_METADATA_INVOICE_ID,
  type BillingInboxStatus,
  type BillingInvoiceStatus,
  type BillingLedgerEntryType,
  type BillingPaymentAttemptStatus,
} from './types.js';
import type {
  ApplyBillingEventInput,
  BeginPaymentStoreInput,
  BeginPaymentStoreResult,
  BillingInboxEvent,
  BillingLedgerEntry,
  BillingOutboxDeadEffect,
  BillingOutboxEffect,
  BillingStore,
  CompletePaymentAttemptInput,
  Invoice,
  OutboxMarkFailedInput,
  PaymentAttempt,
} from './billing.js';
import { deadPageOf, decodeCursor, decodeDeadCursor, pageOf } from './pagination.js';

export interface SqliteBillingStoreOptions {
  /** Открытое соединение. Владелец соединения — вызывающий код. */
  readonly db: DatabaseSync;
}

interface InvoiceRow {
  readonly id: string;
  readonly customer_id: string;
  readonly currency: string;
  readonly status: BillingInvoiceStatus;
  readonly total_minor: number;
  readonly created_at: number;
  readonly updated_at: number;
}

interface InvoiceItemRow {
  readonly id: string;
  readonly invoice_id: string;
  readonly position: number;
  readonly description: string;
  readonly quantity: number;
  readonly unit_amount_minor: number;
  readonly amount_minor: number;
}

interface AttemptRow {
  readonly id: string;
  readonly invoice_id: string;
  readonly provider: string;
  readonly idempotency_key: string;
  readonly amount_minor: number;
  readonly currency: string;
  readonly status: BillingPaymentAttemptStatus;
  readonly provider_payment_id: string | null;
  readonly payment_url: string | null;
  readonly created_at: number;
  readonly updated_at: number;
}

interface InboxRow {
  readonly id: number;
  readonly event_id: string;
  readonly provider: string;
  readonly provider_event_id: string;
  readonly event_type: string;
  readonly payment_id: string | null;
  readonly invoice_id: string | null;
  readonly attempt_id: string | null;
  readonly status: BillingInboxStatus;
  readonly reason: string;
  readonly raw_body: string;
  readonly received_at: number;
  readonly processed_at: number;
}

interface LedgerRow {
  readonly id: number;
  readonly invoice_id: string;
  readonly attempt_id: string;
  readonly inbox_id: number;
  readonly event_id: string;
  readonly entry_type: BillingLedgerEntryType;
  readonly amount_minor: number;
  readonly currency: string;
  readonly created_at: number;
}

interface OutboxRow {
  readonly id: number;
  readonly effect_key: string;
  readonly invoice_id: string;
  readonly inbox_id: number | null;
  readonly effect_type: string;
  readonly payload_json: string;
  readonly attempts: number;
  readonly created_at: number;
  readonly next_attempt_at: number;
}

interface DeadOutboxRow {
  readonly id: number;
  readonly effect_key: string;
  readonly invoice_id: string;
  readonly inbox_id: number | null;
  readonly effect_type: string;
  readonly payload_json: string;
  readonly attempts: number;
  readonly last_error: string | null;
  readonly created_at: number;
  readonly dead_at: number;
  readonly dead_seq: number;
}

interface InboxInsert {
  readonly eventId: string;
  readonly provider: string;
  readonly providerEventId: string;
  readonly eventType: string;
  readonly paymentId: string;
  readonly invoiceId: string | null;
  readonly attemptId: string | null;
  readonly status: BillingInboxStatus;
  readonly reason: string;
  readonly rawBody: string;
}

function withTransaction<T>(db: DatabaseSync, work: () => T): T {
  db.exec('BEGIN IMMEDIATE');
  try {
    const result = work();
    db.exec('COMMIT');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // Исходная ошибка важнее ошибки повторного ROLLBACK.
    }
    throw error;
  }
}

function mapAttempt(row: AttemptRow): PaymentAttempt {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    provider: row.provider,
    idempotencyKey: row.idempotency_key,
    amountMinor: row.amount_minor,
    currency: row.currency,
    status: row.status,
    ...(row.provider_payment_id === null ? {} : { providerPaymentId: row.provider_payment_id }),
    ...(row.payment_url === null ? {} : { paymentUrl: row.payment_url }),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function mapInbox(row: InboxRow): BillingInboxEvent {
  return {
    id: row.id,
    eventId: row.event_id,
    provider: row.provider,
    providerEventId: row.provider_event_id,
    eventType: row.event_type,
    ...(row.payment_id === null ? {} : { paymentId: row.payment_id }),
    ...(row.invoice_id === null ? {} : { invoiceId: row.invoice_id }),
    ...(row.attempt_id === null ? {} : { attemptId: row.attempt_id }),
    status: row.status,
    reason: row.reason,
    rawBody: row.raw_body,
    receivedAt: row.received_at,
    processedAt: row.processed_at,
  };
}

function mapLedger(row: LedgerRow): BillingLedgerEntry {
  return {
    id: row.id,
    invoiceId: row.invoice_id,
    attemptId: row.attempt_id,
    inboxId: row.inbox_id,
    eventId: row.event_id,
    entryType: row.entry_type,
    amountMinor: row.amount_minor,
    currency: row.currency,
    createdAt: row.created_at,
  };
}

/**
 * SQLite-адаптер BillingStore.
 *
 * Схема и соединение принадлежат хосту: адаптер не создаёт файл, не открывает
 * и не закрывает DatabaseSync. Атомарность сценариев обеспечивается
 * транзакциями BEGIN IMMEDIATE.
 */
export function createSqliteBillingStore(options: SqliteBillingStoreOptions): BillingStore {
  const { db } = options;
  // FK включаются на каждом соединении; это настройка соединения, не владение.
  db.exec('PRAGMA foreign_keys = ON');

  // Ранний и понятный отказ вместо `no such column: dead_seq` в глубине
  // dead-запросов: хост, применивший только 002, должен увидеть, что делать.
  const outboxColumns = db
    .prepare('PRAGMA table_info(billing_outbox)')
    .all() as unknown as readonly { name: string }[];
  if (outboxColumns.length > 0 && !outboxColumns.some((column) => column.name === 'dead_seq')) {
    throw new Error(
      'billing: схема billing_outbox устарела — примените 003_billing_outbox_dead_at; ' +
        'используйте billingMigrations из @angarika/billing',
    );
  }

  const findInvoiceRow = (id: string): InvoiceRow | undefined =>
    db.prepare('SELECT * FROM billing_invoices WHERE id = ?').get(id) as InvoiceRow | undefined;
  const findAttemptRow = (id: string): AttemptRow | undefined =>
    db.prepare('SELECT * FROM billing_payment_attempts WHERE id = ?').get(id) as
      AttemptRow | undefined;

  const readInvoice = (row: InvoiceRow): Invoice => {
    const items = db
      .prepare('SELECT * FROM billing_invoice_items WHERE invoice_id = ? ORDER BY position, id')
      .all(row.id) as unknown as readonly InvoiceItemRow[];
    return {
      id: row.id,
      customerId: row.customer_id,
      currency: row.currency,
      status: row.status,
      totalMinor: row.total_minor,
      createdAt: row.created_at,
      updatedAt: row.updated_at,
      items: items.map((item) => ({
        id: item.id,
        invoiceId: item.invoice_id,
        position: item.position,
        description: item.description,
        quantity: item.quantity,
        unitAmountMinor: item.unit_amount_minor,
        amountMinor: item.amount_minor,
      })),
    };
  };

  const insertInbox = (input: InboxInsert, at: number): number => {
    const result = db
      .prepare(
        `INSERT INTO billing_inbox_events
          (event_id, provider, provider_event_id, event_type, payment_id, invoice_id, attempt_id,
           status, reason, raw_body, received_at, processed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventId,
        input.provider,
        input.providerEventId,
        input.eventType,
        input.paymentId,
        input.invoiceId,
        input.attemptId,
        input.status,
        input.reason,
        input.rawBody,
        at,
        at,
      );
    return Number(result.lastInsertRowid);
  };

  const store: BillingStore = {
    async createInvoice(invoice) {
      try {
        return withTransaction(db, () => {
          if (findInvoiceRow(invoice.id) !== undefined) return false;
          db.prepare(
            `INSERT INTO billing_invoices
              (id, customer_id, currency, status, total_minor, created_at, updated_at)
             VALUES (?, ?, ?, 'open', ?, ?, ?)`,
          ).run(
            invoice.id,
            invoice.customerId,
            invoice.currency,
            invoice.totalMinor,
            invoice.createdAt,
            invoice.updatedAt,
          );
          for (const item of invoice.items) {
            db.prepare(
              `INSERT INTO billing_invoice_items
                (id, invoice_id, position, description, quantity, unit_amount_minor, amount_minor)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            ).run(
              item.id,
              invoice.id,
              item.position,
              item.description,
              item.quantity,
              item.unitAmountMinor,
              item.amountMinor,
            );
          }
          return true;
        });
      } catch (error) {
        if (findInvoiceRow(invoice.id) !== undefined) return false;
        throw error;
      }
    },

    async getInvoice(id) {
      const row = findInvoiceRow(id);
      return row === undefined ? undefined : readInvoice(row);
    },

    async beginPayment(input: BeginPaymentStoreInput): Promise<BeginPaymentStoreResult> {
      return withTransaction(db, (): BeginPaymentStoreResult => {
        const invoice = findInvoiceRow(input.invoiceId);
        if (invoice === undefined) return { kind: 'rejected', reason: 'invoice_not_found' };

        const existing = findAttemptRow(input.attemptId);
        if (existing !== undefined) {
          if (existing.invoice_id !== input.invoiceId) {
            return { kind: 'rejected', reason: 'attempt_invoice_mismatch' };
          }
          if (existing.provider !== input.provider) {
            return { kind: 'rejected', reason: 'attempt_provider_mismatch' };
          }
          if (input.amountMinor !== undefined && input.amountMinor !== existing.amount_minor) {
            return { kind: 'rejected', reason: 'attempt_amount_mismatch' };
          }
          const attempt = mapAttempt(existing);
          return existing.provider_payment_id === null
            ? { kind: 'ready', attempt }
            : { kind: 'existing', attempt };
        }

        if (invoice.status !== 'open' && invoice.status !== 'partially_paid') {
          return { kind: 'rejected', reason: 'invoice_not_payable' };
        }
        const amountMinor = input.amountMinor ?? invoice.total_minor;
        if (amountMinor > invoice.total_minor) {
          return { kind: 'rejected', reason: 'amount_exceeds_invoice' };
        }
        const paid = (
          db
            .prepare(
              `SELECT COALESCE(SUM(amount_minor), 0) AS paid
               FROM billing_ledger_entries WHERE invoice_id = ? AND entry_type = 'payment'`,
            )
            .get(input.invoiceId) as { readonly paid: number }
        ).paid;
        if (paid + amountMinor > invoice.total_minor) {
          return { kind: 'rejected', reason: 'overpayment' };
        }

        const idempotencyKey = `billing:${input.invoiceId}:${input.attemptId}`;
        db.prepare(
          `INSERT INTO billing_payment_attempts
            (id, invoice_id, provider, idempotency_key, amount_minor, currency, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        ).run(
          input.attemptId,
          input.invoiceId,
          input.provider,
          idempotencyKey,
          amountMinor,
          invoice.currency,
          input.now,
          input.now,
        );
        const attempt = findAttemptRow(input.attemptId);
        if (attempt === undefined) throw new Error('billing: попытка не найдена после создания');
        return { kind: 'ready', attempt: mapAttempt(attempt) };
      });
    },

    async completePaymentAttempt(input: CompletePaymentAttemptInput) {
      return withTransaction(db, () => {
        db.prepare(
          `UPDATE billing_payment_attempts
             SET provider_payment_id = ?, payment_url = ?, status = 'created', updated_at = ?
           WHERE id = ? AND provider_payment_id IS NULL`,
        ).run(input.providerPaymentId, input.paymentUrl ?? null, input.now, input.attemptId);
        const updated = findAttemptRow(input.attemptId);
        if (updated === undefined) throw new Error('billing: попытка исчезла после оплаты');
        return mapAttempt(updated);
      });
    },

    async applyEvent(input: ApplyBillingEventInput) {
      const { event, provider, rawBody, now: at } = input;
      const providerEventId = event.id;
      const eventId = `${provider}:${providerEventId}`;

      return withTransaction(db, (): 'applied' | 'duplicate' => {
        const existing = db
          .prepare(
            `SELECT status FROM billing_inbox_events
             WHERE event_id = ? AND status IN ('applied', 'mismatch', 'failed', 'waiting')
             ORDER BY id LIMIT 1`,
          )
          .get(eventId) as { readonly status: BillingInboxStatus } | undefined;
        if (existing !== undefined) {
          insertInbox(
            {
              eventId,
              provider,
              providerEventId,
              eventType: event.type,
              paymentId: event.paymentId,
              invoiceId: null,
              attemptId: null,
              status: 'duplicate',
              reason: `already ${existing.status}`,
              rawBody,
            },
            at,
          );
          return 'duplicate';
        }

        const metadata = event.metadata;
        const metadataInvoiceId = metadata?.[BILLING_METADATA_INVOICE_ID];
        const metadataAttemptId = metadata?.[BILLING_METADATA_ATTEMPT_ID];
        const invoice =
          typeof metadataInvoiceId === 'string' ? findInvoiceRow(metadataInvoiceId) : undefined;
        const attempt =
          typeof metadataAttemptId === 'string' ? findAttemptRow(metadataAttemptId) : undefined;
        const mismatch = (reason: string): 'applied' => {
          insertInbox(
            {
              eventId,
              provider,
              providerEventId,
              eventType: event.type,
              paymentId: event.paymentId,
              invoiceId: invoice?.id ?? null,
              attemptId: attempt?.id ?? null,
              status: 'mismatch',
              reason,
              rawBody,
            },
            at,
          );
          return 'applied';
        };

        if (metadataInvoiceId === undefined || metadataAttemptId === undefined) {
          return mismatch('missing_metadata');
        }
        if (invoice === undefined) return mismatch('invoice_not_found');
        if (attempt === undefined) return mismatch('attempt_not_found');
        if (attempt.invoice_id !== invoice.id) return mismatch('invoice_mismatch');
        if (attempt.provider !== provider) return mismatch('provider_mismatch');
        if (invoice.currency !== attempt.currency) return mismatch('invoice_currency_mismatch');
        if (event.currency !== undefined && event.currency !== attempt.currency) {
          return mismatch('currency_mismatch');
        }
        if (event.amount !== undefined && event.amount !== attempt.amount_minor) {
          return mismatch('amount_mismatch');
        }
        if (event.paymentId === '') return mismatch('missing_payment_id');
        if (
          attempt.provider_payment_id !== null &&
          event.paymentId !== attempt.provider_payment_id
        ) {
          return mismatch('payment_id_mismatch');
        }

        if (event.type === 'payment.succeeded') {
          if (event.amount === undefined || event.currency === undefined) {
            return mismatch('missing_amount_or_currency');
          }
          if (attempt.status === 'succeeded') return mismatch('attempt_already_succeeded');
          if (invoice.status !== 'open' && invoice.status !== 'partially_paid') {
            return mismatch('invoice_not_payable');
          }
          const paid = (
            db
              .prepare(
                `SELECT COALESCE(SUM(amount_minor), 0) AS paid
                 FROM billing_ledger_entries WHERE invoice_id = ? AND entry_type = 'payment'`,
              )
              .get(invoice.id) as { readonly paid: number }
          ).paid;
          if (paid + attempt.amount_minor > invoice.total_minor) return mismatch('overpayment');

          const inboxId = insertInbox(
            {
              eventId,
              provider,
              providerEventId,
              eventType: event.type,
              paymentId: event.paymentId,
              invoiceId: invoice.id,
              attemptId: attempt.id,
              status: 'applied',
              reason: '',
              rawBody,
            },
            at,
          );
          db.prepare(
            `INSERT INTO billing_ledger_entries
              (invoice_id, attempt_id, inbox_id, event_id, entry_type, amount_minor, currency, created_at)
             VALUES (?, ?, ?, ?, 'payment', ?, ?, ?)`,
          ).run(
            invoice.id,
            attempt.id,
            inboxId,
            eventId,
            attempt.amount_minor,
            attempt.currency,
            at,
          );
          db.prepare(
            `UPDATE billing_payment_attempts
               SET status = 'succeeded',
                   provider_payment_id = COALESCE(provider_payment_id, ?),
                   updated_at = ?
             WHERE id = ?`,
          ).run(event.paymentId, at, attempt.id);
          const newStatus: BillingInvoiceStatus =
            paid + attempt.amount_minor >= invoice.total_minor ? 'paid' : 'partially_paid';
          db.prepare('UPDATE billing_invoices SET status = ?, updated_at = ? WHERE id = ?').run(
            newStatus,
            at,
            invoice.id,
          );
          const effectKey = `${eventId}:payment.succeeded`;
          db.prepare(
            `INSERT INTO billing_outbox
              (effect_key, invoice_id, inbox_id, effect_type, payload_json, status, attempts, next_attempt_at, created_at)
             VALUES (?, ?, ?, 'payment.succeeded', ?, 'pending', 0, 0, ?)`,
          ).run(
            effectKey,
            invoice.id,
            inboxId,
            JSON.stringify({
              invoiceId: invoice.id,
              attemptId: attempt.id,
              paymentId: event.paymentId,
              amountMinor: attempt.amount_minor,
              currency: attempt.currency,
            }),
            at,
          );
          return 'applied';
        }

        const waiting =
          event.type === 'payment.pending' || event.type === 'payment.awaiting_capture';
        insertInbox(
          {
            eventId,
            provider,
            providerEventId,
            eventType: event.type,
            paymentId: event.paymentId,
            invoiceId: invoice.id,
            attemptId: attempt.id,
            status: waiting ? 'waiting' : 'applied',
            reason: '',
            rawBody,
          },
          at,
        );
        if (event.type === 'payment.failed' || event.type === 'payment.canceled') {
          db.prepare(
            `UPDATE billing_payment_attempts
               SET status = ?, provider_payment_id = COALESCE(provider_payment_id, ?), updated_at = ?
             WHERE id = ?`,
          ).run(
            event.type === 'payment.failed' ? 'failed' : 'canceled',
            event.paymentId,
            at,
            attempt.id,
          );
        }
        return 'applied';
      });
    },

    async listInbox(input) {
      const rows =
        input.status === undefined
          ? (db
              .prepare('SELECT * FROM billing_inbox_events ORDER BY id LIMIT ?')
              .all(input.limit) as unknown as readonly InboxRow[])
          : (db
              .prepare('SELECT * FROM billing_inbox_events WHERE status = ? ORDER BY id LIMIT ?')
              .all(input.status, input.limit) as unknown as readonly InboxRow[]);
      return rows.map(mapInbox);
    },

    async listLedger(invoiceId) {
      const rows =
        invoiceId === undefined
          ? (db
              .prepare('SELECT * FROM billing_ledger_entries ORDER BY id')
              .all() as unknown as readonly LedgerRow[])
          : (db
              .prepare('SELECT * FROM billing_ledger_entries WHERE invoice_id = ? ORDER BY id')
              .all(invoiceId) as unknown as readonly LedgerRow[]);
      return rows.map(mapLedger);
    },

    async listDead(input) {
      const rows = db
        .prepare(
          `SELECT id, effect_key, invoice_id, inbox_id, effect_type, payload_json,
                  attempts, last_error, created_at, dead_at, dead_seq
           FROM billing_outbox WHERE status = 'dead' ORDER BY dead_seq, id LIMIT ?`,
        )
        .all(input.limit) as unknown as readonly DeadOutboxRow[];
      return rows.map((row) => ({
        id: row.id,
        effectKey: row.effect_key,
        invoiceId: row.invoice_id,
        inboxId: row.inbox_id,
        effectType: row.effect_type,
        payload: JSON.parse(row.payload_json) as unknown,
        attempts: row.attempts,
        lastError: row.last_error,
        createdAt: row.created_at,
      }));
    },

    async listInboxPage(input) {
      const after = input.cursor === undefined ? 0 : decodeCursor(input.cursor);
      const rows =
        input.status === undefined
          ? (db
              .prepare('SELECT * FROM billing_inbox_events WHERE id > ? ORDER BY id LIMIT ?')
              .all(after, input.limit + 1) as unknown as readonly InboxRow[])
          : (db
              .prepare(
                'SELECT * FROM billing_inbox_events WHERE status = ? AND id > ? ORDER BY id LIMIT ?',
              )
              .all(input.status, after, input.limit + 1) as unknown as readonly InboxRow[]);
      return pageOf(rows.map(mapInbox), input.limit);
    },

    async listLedgerPage(input) {
      const after = input.cursor === undefined ? 0 : decodeCursor(input.cursor);
      const rows =
        input.invoiceId === undefined
          ? (db
              .prepare('SELECT * FROM billing_ledger_entries WHERE id > ? ORDER BY id LIMIT ?')
              .all(after, input.limit + 1) as unknown as readonly LedgerRow[])
          : (db
              .prepare(
                `SELECT * FROM billing_ledger_entries
                 WHERE invoice_id = ? AND id > ? ORDER BY id LIMIT ?`,
              )
              .all(input.invoiceId, after, input.limit + 1) as unknown as readonly LedgerRow[]);
      return pageOf(rows.map(mapLedger), input.limit);
    },

    async listDeadPage(input) {
      const after = input.cursor === undefined ? undefined : decodeDeadCursor(input.cursor);
      const deadSeq = after?.deadSeq ?? 0;
      const id = after?.id ?? 0;
      const rows = db
        .prepare(
          `SELECT id, effect_key, invoice_id, inbox_id, effect_type, payload_json,
                  attempts, last_error, created_at, dead_at, dead_seq
           FROM billing_outbox
           WHERE status = 'dead'
             AND (dead_seq > ? OR (dead_seq = ? AND id > ?))
           ORDER BY dead_seq, id LIMIT ?`,
        )
        .all(deadSeq, deadSeq, id, input.limit + 1) as unknown as readonly DeadOutboxRow[];
      const selected = rows.map((row) => ({
        id: row.id,
        deadSeq: row.dead_seq,
        effect: {
          id: row.id,
          effectKey: row.effect_key,
          invoiceId: row.invoice_id,
          inboxId: row.inbox_id,
          effectType: row.effect_type,
          payload: JSON.parse(row.payload_json) as unknown,
          attempts: row.attempts,
          lastError: row.last_error,
          createdAt: row.created_at,
        } satisfies BillingOutboxDeadEffect,
      }));
      const page = deadPageOf(selected, input.limit);
      const items = page.items.map((row) => row.effect);
      return page.nextCursor === undefined ? { items } : { items, nextCursor: page.nextCursor };
    },

    async dueOutbox(input) {
      const rows = db
        .prepare(
          `SELECT o.*
           FROM billing_outbox o
           WHERE o.status = 'pending'
             AND o.next_attempt_at <= ?
             AND NOT EXISTS (
               SELECT 1 FROM billing_outbox p
               WHERE p.invoice_id = o.invoice_id
                 AND p.status = 'pending'
                 AND p.id < o.id
             )
           ORDER BY o.invoice_id, o.id
           LIMIT ?`,
        )
        .all(input.now, input.limit) as unknown as readonly OutboxRow[];
      return rows.map((row): BillingOutboxEffect => ({
        id: row.id,
        effectKey: row.effect_key,
        invoiceId: row.invoice_id,
        inboxId: row.inbox_id,
        effectType: row.effect_type,
        payload: JSON.parse(row.payload_json) as unknown,
        attempts: row.attempts,
        createdAt: row.created_at,
      }));
    },

    async markOutboxDelivered(input) {
      db.prepare(
        `UPDATE billing_outbox
           SET status = 'delivered', attempts = attempts + 1, delivered_at = ?, last_error = NULL
         WHERE id = ? AND status = 'pending'`,
      ).run(input.at, input.id);
    },

    async markOutboxFailed(input: OutboxMarkFailedInput) {
      if (!Number.isSafeInteger(input.at) || input.at < 0) {
        throw new RangeError('billing: markOutboxFailed.at должен быть неотрицательным целым');
      }
      db.prepare(
        `UPDATE billing_outbox
           SET attempts = ?, status = ?, next_attempt_at = ?, last_error = ?,
               dead_at = CASE WHEN ? THEN ? ELSE dead_at END,
               dead_seq = CASE WHEN ? THEN
                 (SELECT COALESCE(MAX(dead_seq), 0) + 1 FROM billing_outbox)
               ELSE dead_seq END
         WHERE id = ? AND status = 'pending'`,
      ).run(
        input.attempts,
        input.dead ? 'dead' : 'pending',
        input.nextAttemptAt,
        input.error,
        input.dead ? 1 : 0,
        input.at,
        input.dead ? 1 : 0,
        input.id,
      );
    },
  };

  return store;
}
