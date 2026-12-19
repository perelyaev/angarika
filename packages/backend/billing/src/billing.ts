/* eslint-disable @typescript-eslint/require-await -- DatabaseSync синхронный, Promise-фасад для API */
import { randomUUID } from 'node:crypto';
import type { DatabaseSync } from 'node:sqlite';
import type {
  CreatePaymentInput,
  PaymentEvent,
  PaymentEventConsumer,
  PaymentProvider,
  PaymentSnapshot,
} from '@angarika/payments';
import {
  BILLING_METADATA_ATTEMPT_ID,
  BILLING_METADATA_INVOICE_ID,
  type BillingInboxStatus,
  type BillingInvoiceStatus,
  type BillingLedgerEntryType,
  type BillingPaymentAttemptStatus,
} from './types.js';

export type BillingErrorCode = 'invalid' | 'conflict' | 'not_found';

/**
 * Типизированная ошибка сервиса. Наследует RangeError ради совместимости
 * существующего поведения; HTTP-адаптер различает исходы по code, а не по
 * тексту сообщения.
 */
export class BillingError extends RangeError {
  readonly code: BillingErrorCode;

  constructor(code: BillingErrorCode, message: string) {
    super(message);
    this.name = 'BillingError';
    this.code = code;
  }
}

export interface CreateInvoiceItemInput {
  readonly id?: string;
  readonly description: string;
  readonly quantity: number;
  readonly unitAmountMinor: number;
}

export interface CreateInvoiceInput {
  readonly id?: string;
  readonly customerId: string;
  readonly currency: string;
  readonly items: readonly CreateInvoiceItemInput[];
}

export interface InvoiceItem {
  readonly id: string;
  readonly invoiceId: string;
  readonly position: number;
  readonly description: string;
  readonly quantity: number;
  readonly unitAmountMinor: number;
  readonly amountMinor: number;
}

export interface Invoice {
  readonly id: string;
  readonly customerId: string;
  readonly currency: string;
  readonly status: BillingInvoiceStatus;
  readonly totalMinor: number;
  readonly createdAt: number;
  readonly updatedAt: number;
  readonly items: readonly InvoiceItem[];
}

export interface StartPaymentInput {
  readonly invoiceId: string;
  readonly attemptId: string;
  readonly returnUrl: string;
  readonly amountMinor?: number;
  readonly description?: string;
}

export interface PaymentAttempt {
  readonly id: string;
  readonly invoiceId: string;
  readonly provider: string;
  readonly idempotencyKey: string;
  readonly amountMinor: number;
  readonly currency: string;
  readonly status: BillingPaymentAttemptStatus;
  readonly providerPaymentId?: string;
  readonly paymentUrl?: string;
  readonly createdAt: number;
  readonly updatedAt: number;
}

export interface BillingInboxEvent {
  readonly id: number;
  readonly eventId: string;
  readonly provider: string;
  readonly providerEventId: string;
  readonly eventType: string;
  readonly paymentId?: string;
  readonly invoiceId?: string;
  readonly attemptId?: string;
  readonly status: BillingInboxStatus;
  readonly reason: string;
  readonly rawBody: string;
  readonly receivedAt: number;
  readonly processedAt: number;
}

export interface BillingLedgerEntry {
  readonly id: number;
  readonly invoiceId: string;
  readonly attemptId: string;
  readonly inboxId: number;
  readonly eventId: string;
  readonly entryType: BillingLedgerEntryType;
  readonly amountMinor: number;
  readonly currency: string;
  readonly createdAt: number;
}

export interface BillingOutboxEffect {
  readonly id: number;
  readonly effectKey: string;
  readonly invoiceId: string;
  readonly inboxId: number | null;
  readonly effectType: string;
  readonly payload: unknown;
  readonly attempts: number;
  readonly createdAt: number;
}

export interface BillingOutboxDeadEffect {
  readonly id: number;
  readonly effectKey: string;
  readonly invoiceId: string;
  readonly inboxId: number | null;
  readonly effectType: string;
  readonly payload: unknown;
  readonly attempts: number;
  readonly lastError: string | null;
  readonly createdAt: number;
}

export type BillingOutboxHandler = (effect: BillingOutboxEffect) => void | Promise<void>;

export interface PollOutboxOptions {
  readonly handler: BillingOutboxHandler;
  readonly limit?: number;
}

export interface PollOutboxResult {
  readonly delivered: number;
  readonly failed: number;
  readonly dead: number;
}

export interface BillingOptions {
  /**
   * Открытое соединение node:sqlite. Runtime billing Node-only; этот тип не
   * является частью переносимого доменного контракта.
   */
  readonly db: DatabaseSync;
  readonly provider: PaymentProvider;
  readonly providerName: string;
  readonly now?: () => number;
  readonly maxOutboxAttempts?: number;
  readonly outboxRetryDelayMs?: number;
}

export interface Billing extends PaymentEventConsumer {
  createInvoice(input: CreateInvoiceInput): Promise<Invoice>;
  getInvoice(id: string): Promise<Invoice | undefined>;
  startPayment(input: StartPaymentInput): Promise<PaymentAttempt>;
  apply(
    event: PaymentEvent,
    options?: { readonly rawBody?: string },
  ): Promise<'applied' | 'duplicate'>;
  listInbox(options?: {
    readonly status?: BillingInboxStatus;
    readonly limit?: number;
  }): Promise<BillingInboxEvent[]>;
  listLedger(invoiceId?: string): Promise<BillingLedgerEntry[]>;
  listDead(options?: { readonly limit?: number }): Promise<BillingOutboxDeadEffect[]>;
  pollOutbox(options: PollOutboxOptions): Promise<PollOutboxResult>;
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
}

const INBOX_STATUSES: readonly BillingInboxStatus[] = [
  'applied',
  'duplicate',
  'mismatch',
  'failed',
  'waiting',
];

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

function normalizeCurrency(currency: string): string {
  if (!/^[A-Z]{3}$/u.test(currency)) {
    throw new BillingError(
      'invalid',
      'billing.currency: ожидается ISO 4217 из трёх заглавных букв',
    );
  }
  return currency;
}

function requiredString(value: string, field: string): string {
  if (typeof value !== 'string' || value.trim() === '') {
    throw new BillingError('invalid', `billing.${field}: непустая строка обязательна`);
  }
  return value;
}

function safeInteger(value: number, field: string, minimum: number): number {
  if (!Number.isSafeInteger(value) || value < minimum) {
    throw new BillingError('invalid', `billing.${field}: целое >= ${String(minimum)} обязательно`);
  }
  return value;
}

export function createBilling(options: BillingOptions): Billing {
  const { db, provider } = options;
  // Соединение принадлежит вызывающему; включаем FK на каждом соединении,
  // чтобы рестарт/второе соединение не теряли ссылочную целостность.
  db.exec('PRAGMA foreign_keys = ON');
  const providerName = requiredString(options.providerName, 'providerName');
  const now = options.now ?? Date.now;
  const maxOutboxAttempts = options.maxOutboxAttempts ?? 5;
  const outboxRetryDelayMs = options.outboxRetryDelayMs ?? 1000;
  safeInteger(maxOutboxAttempts, 'maxOutboxAttempts', 1);
  safeInteger(outboxRetryDelayMs, 'outboxRetryDelayMs', 0);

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

  const insertInbox = (
    input: {
      readonly eventId: string;
      readonly providerEventId: string;
      readonly eventType: string;
      readonly paymentId: string;
      readonly invoiceId: string | null;
      readonly attemptId: string | null;
      readonly status: BillingInboxStatus;
      readonly reason: string;
      readonly rawBody: string;
    },
    at: number,
  ): number => {
    const result = db
      .prepare(
        `INSERT INTO billing_inbox_events
          (event_id, provider, provider_event_id, event_type, payment_id, invoice_id, attempt_id,
           status, reason, raw_body, received_at, processed_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .run(
        input.eventId,
        providerName,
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

  return {
    async createInvoice(input) {
      const id = input.id === undefined ? `inv_${randomUUID()}` : requiredString(input.id, 'id');
      const customerId = requiredString(input.customerId, 'customerId');
      const currency = normalizeCurrency(input.currency);
      if (input.items.length === 0) {
        throw new BillingError('invalid', 'billing.items: нужна хотя бы одна строка');
      }
      const items = input.items.map((item, position) => {
        const description = requiredString(item.description, 'description');
        const quantity = safeInteger(item.quantity, 'quantity', 1);
        const unitAmountMinor = safeInteger(item.unitAmountMinor, 'unitAmountMinor', 0);
        const amountMinor = quantity * unitAmountMinor;
        if (!Number.isSafeInteger(amountMinor)) {
          throw new BillingError('invalid', 'billing.item.amountMinor: переполнение суммы строки');
        }
        return {
          id:
            item.id === undefined
              ? `${id}:item:${String(position)}`
              : requiredString(item.id, 'item.id'),
          position,
          description,
          quantity,
          unitAmountMinor,
          amountMinor,
        };
      });
      const totalMinor = items.reduce((sum, item) => sum + item.amountMinor, 0);
      if (!Number.isSafeInteger(totalMinor) || totalMinor <= 0) {
        throw new BillingError(
          'invalid',
          'billing.totalMinor: итог счёта должен быть положительным целым',
        );
      }
      const at = now();
      try {
        withTransaction(db, () => {
          if (findInvoiceRow(id) !== undefined) {
            throw new BillingError('conflict', `billing: invoice ${id} уже существует`);
          }
          db.prepare(
            `INSERT INTO billing_invoices
              (id, customer_id, currency, status, total_minor, created_at, updated_at)
             VALUES (?, ?, ?, 'open', ?, ?, ?)`,
          ).run(id, customerId, currency, totalMinor, at, at);
          for (const item of items) {
            db.prepare(
              `INSERT INTO billing_invoice_items
                (id, invoice_id, position, description, quantity, unit_amount_minor, amount_minor)
               VALUES (?, ?, ?, ?, ?, ?, ?)`,
            ).run(
              item.id,
              id,
              item.position,
              item.description,
              item.quantity,
              item.unitAmountMinor,
              item.amountMinor,
            );
          }
        });
      } catch (error) {
        if (error instanceof BillingError) throw error;
        if (findInvoiceRow(id) !== undefined) {
          throw new BillingError('conflict', `billing: invoice ${id} уже существует`);
        }
        throw error;
      }
      const row = findInvoiceRow(id);
      if (row === undefined) throw new Error('billing: счёт не найден после создания');
      return readInvoice(row);
    },

    async getInvoice(id) {
      const row = findInvoiceRow(id);
      return row === undefined ? undefined : readInvoice(row);
    },

    async startPayment(input) {
      const invoiceId = requiredString(input.invoiceId, 'invoiceId');
      const attemptId = requiredString(input.attemptId, 'attemptId');
      const returnUrl = requiredString(input.returnUrl, 'returnUrl');
      if (input.amountMinor !== undefined) safeInteger(input.amountMinor, 'amountMinor', 1);

      const prepared = withTransaction(db, () => {
        const invoice = findInvoiceRow(invoiceId);
        if (invoice === undefined) {
          throw new BillingError('not_found', `billing: invoice ${invoiceId} не найден`);
        }
        const existing = findAttemptRow(attemptId);
        if (existing !== undefined) {
          if (existing.invoice_id !== invoiceId) {
            throw new BillingError(
              'conflict',
              `billing: attemptId ${attemptId} уже привязан к другому invoice`,
            );
          }
          if (existing.provider !== providerName) {
            throw new BillingError(
              'conflict',
              `billing: attemptId ${attemptId} принадлежит другому provider`,
            );
          }
          if (input.amountMinor !== undefined && input.amountMinor !== existing.amount_minor) {
            throw new BillingError(
              'conflict',
              'billing: amountMinor не совпадает с существующей попыткой',
            );
          }
          return { attempt: existing, needsProviderCall: existing.provider_payment_id === null };
        }
        if (invoice.status !== 'open' && invoice.status !== 'partially_paid') {
          throw new BillingError(
            'conflict',
            `billing: invoice ${invoiceId} не принимает оплату (${invoice.status})`,
          );
        }
        const amountMinor = input.amountMinor ?? invoice.total_minor;
        safeInteger(amountMinor, 'amountMinor', 1);
        if (amountMinor > invoice.total_minor) {
          throw new BillingError('invalid', 'billing: amountMinor больше суммы счёта');
        }
        const paid = (
          db
            .prepare(
              `SELECT COALESCE(SUM(amount_minor), 0) AS paid
               FROM billing_ledger_entries WHERE invoice_id = ? AND entry_type = 'payment'`,
            )
            .get(invoiceId) as { readonly paid: number }
        ).paid;
        if (paid + amountMinor > invoice.total_minor) {
          throw new BillingError('conflict', 'billing: платёж превышает остаток счёта');
        }
        const at = now();
        const idempotencyKey = `billing:${invoiceId}:${attemptId}`;
        db.prepare(
          `INSERT INTO billing_payment_attempts
            (id, invoice_id, provider, idempotency_key, amount_minor, currency, status, created_at, updated_at)
           VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
        ).run(
          attemptId,
          invoiceId,
          providerName,
          idempotencyKey,
          amountMinor,
          invoice.currency,
          at,
          at,
        );
        const attempt = findAttemptRow(attemptId);
        if (attempt === undefined) throw new Error('billing: попытка не найдена после создания');
        return { attempt, needsProviderCall: true };
      });

      let attempt = prepared.attempt;
      if (!prepared.needsProviderCall) return mapAttempt(attempt);

      const paymentInput: CreatePaymentInput = {
        amount: attempt.amount_minor,
        currency: attempt.currency,
        description: input.description ?? `Invoice ${invoiceId}`,
        returnUrl,
        idempotencyKey: attempt.idempotency_key,
        metadata: {
          [BILLING_METADATA_INVOICE_ID]: invoiceId,
          [BILLING_METADATA_ATTEMPT_ID]: attemptId,
        },
      };
      const snapshot: PaymentSnapshot = await provider.createPayment(paymentInput);
      if (typeof snapshot.paymentId !== 'string' || snapshot.paymentId.trim() === '') {
        throw new Error('billing: provider.createPayment вернул пустой paymentId');
      }
      if (snapshot.amount !== undefined && snapshot.amount !== attempt.amount_minor) {
        throw new Error('billing: provider вернул другую сумму платежа');
      }
      if (snapshot.currency !== undefined && snapshot.currency !== attempt.currency) {
        throw new Error('billing: provider вернул другую валюту платежа');
      }
      const at = now();
      withTransaction(db, () => {
        db.prepare(
          `UPDATE billing_payment_attempts
             SET provider_payment_id = ?, payment_url = ?, status = 'created', updated_at = ?
           WHERE id = ? AND provider_payment_id IS NULL`,
        ).run(snapshot.paymentId, snapshot.confirmationUrl ?? null, at, attemptId);
        const updated = findAttemptRow(attemptId);
        if (updated === undefined) throw new Error('billing: попытка исчезла после txn₂');
        attempt = updated;
      });
      return mapAttempt(attempt);
    },

    async apply(event, applyOptions = {}) {
      const providerEventId = requiredString(event.id, 'event.id');
      const eventId = `${providerName}:${providerEventId}`;
      const rawBody = applyOptions.rawBody ?? JSON.stringify(event);
      const at = now();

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
        if (attempt.provider !== providerName) return mismatch('provider_mismatch');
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

    async listInbox(listOptions = {}) {
      const limit = listOptions.limit ?? 100;
      safeInteger(limit, 'limit', 1);
      const status = listOptions.status;
      if (status !== undefined && !INBOX_STATUSES.includes(status)) {
        throw new BillingError('invalid', 'billing: неизвестный статус inbox');
      }
      const rows =
        status === undefined
          ? (db
              .prepare('SELECT * FROM billing_inbox_events ORDER BY id LIMIT ?')
              .all(limit) as unknown as readonly InboxRow[])
          : (db
              .prepare('SELECT * FROM billing_inbox_events WHERE status = ? ORDER BY id LIMIT ?')
              .all(status, limit) as unknown as readonly InboxRow[]);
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

    async listDead(listOptions = {}) {
      const limit = listOptions.limit ?? 100;
      safeInteger(limit, 'limit', 1);
      const rows = db
        .prepare(
          `SELECT id, effect_key, invoice_id, inbox_id, effect_type, payload_json,
                  attempts, last_error, created_at
           FROM billing_outbox WHERE status = 'dead' ORDER BY id LIMIT ?`,
        )
        .all(limit) as unknown as readonly DeadOutboxRow[];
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

    async pollOutbox(pollOptions) {
      const limit = pollOptions.limit ?? 50;
      safeInteger(limit, 'limit', 1);
      const handler = pollOptions.handler;
      let delivered = 0;
      let failed = 0;
      let dead = 0;
      let processed = 0;
      for (;;) {
        if (processed >= limit) break;
        const at = now();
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
          .all(at, limit - processed) as unknown as readonly OutboxRow[];
        if (rows.length === 0) break;
        for (const row of rows) {
          processed += 1;
          let payload: unknown;
          try {
            payload = JSON.parse(row.payload_json) as unknown;
            await handler({
              id: row.id,
              effectKey: row.effect_key,
              invoiceId: row.invoice_id,
              inboxId: row.inbox_id,
              effectType: row.effect_type,
              payload,
              attempts: row.attempts,
              createdAt: row.created_at,
            });
          } catch (error) {
            failed += 1;
            const attempts = row.attempts + 1;
            const isDead = attempts >= maxOutboxAttempts;
            if (isDead) dead += 1;
            const errorMessage = error instanceof Error ? error.message : String(error);
            const nextAttemptAt = isDead
              ? 0
              : at + Math.max(1, outboxRetryDelayMs * 2 ** (attempts - 1));
            db.prepare(
              `UPDATE billing_outbox
                 SET attempts = ?, status = ?, next_attempt_at = ?, last_error = ?
               WHERE id = ? AND status = 'pending'`,
            ).run(attempts, isDead ? 'dead' : 'pending', nextAttemptAt, errorMessage, row.id);
            continue;
          }
          delivered += 1;
          db.prepare(
            `UPDATE billing_outbox
               SET status = 'delivered', attempts = attempts + 1, delivered_at = ?, last_error = NULL
             WHERE id = ? AND status = 'pending'`,
          ).run(at, row.id);
        }
      }
      return { delivered, failed, dead };
    },
  };
}
