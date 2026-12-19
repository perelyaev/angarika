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
 * Типизированная ошибка домена. Наследует RangeError ради совместимости
 * существующего поведения; HTTP-адаптер различает исходы по code.
 */
export class BillingError extends RangeError {
  readonly code: BillingErrorCode;

  constructor(code: BillingErrorCode, message: string) {
    super(message);
    this.name = 'BillingError';
    this.code = code;
  }
}

/**
 * Сбой провайдера на границе billing: сеть, таймаут, HTTP-ошибка,
 * нечитаемый ответ или невалидный снимок. Класс объявлен в billing, чтобы
 * автономный корень не импортировал `@angarika/payments` в рантайме;
 * классификация — по типу ошибки, а не по её JS-имени.
 */
export class PaymentProviderError extends Error {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, options);
    this.name = 'PaymentProviderError';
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

export interface BeginPaymentStoreInput {
  readonly invoiceId: string;
  readonly attemptId: string;
  readonly provider: string;
  readonly amountMinor?: number;
  readonly now: number;
}

export type BeginPaymentRejection =
  | 'invoice_not_found'
  | 'attempt_invoice_mismatch'
  | 'attempt_provider_mismatch'
  | 'attempt_amount_mismatch'
  | 'invoice_not_payable'
  | 'amount_exceeds_invoice'
  | 'overpayment';

export type BeginPaymentStoreResult =
  | { readonly kind: 'ready'; readonly attempt: PaymentAttempt }
  | { readonly kind: 'existing'; readonly attempt: PaymentAttempt }
  | { readonly kind: 'rejected'; readonly reason: BeginPaymentRejection };

export interface CompletePaymentAttemptInput {
  readonly attemptId: string;
  readonly providerPaymentId: string;
  readonly paymentUrl?: string;
  readonly now: number;
}

export interface ApplyBillingEventInput {
  readonly event: PaymentEvent;
  readonly provider: string;
  readonly rawBody: string;
  readonly now: number;
}

export interface OutboxMarkFailedInput {
  readonly id: number;
  readonly attempts: number;
  readonly nextAttemptAt: number;
  readonly dead: boolean;
  readonly error: string;
  /** Момент фиксации сбоя; при `dead: true` становится временем смерти. */
  readonly at: number;
}

export interface BillingPage<T> {
  readonly items: readonly T[];
  /** Непрозрачный курсор следующей страницы; отсутствует на последней. */
  readonly nextCursor?: string;
}

/**
 * Доменный порт хранилища биллинга.
 *
 * Методы — атомарные операции сценария, а не SQL-таблицы. Адаптер сам
 * выбирает транзакции, блокировки и схему; сервис не знает о драйвере.
 * Два обязательных эталонных адаптера: memory (тесты/эталон поведения) и
 * SQLite (продакшен-хранилище на одном узле). Оба проходят один контрактный
 * сьют. Универсальный DatabasePort/ORM сюда не вводится.
 */
export interface BillingStore {
  /** true — счёт создан; false — счёт с таким id уже существует. */
  createInvoice(invoice: Invoice): Promise<boolean>;
  getInvoice(id: string): Promise<Invoice | undefined>;

  beginPayment(input: BeginPaymentStoreInput): Promise<BeginPaymentStoreResult>;
  completePaymentAttempt(input: CompletePaymentAttemptInput): Promise<PaymentAttempt>;

  /** Идемпотентно применяет событие и атомарно пишет inbox/ledger/outbox. */
  applyEvent(input: ApplyBillingEventInput): Promise<'applied' | 'duplicate'>;

  listInbox(input: {
    readonly status?: BillingInboxStatus;
    readonly limit: number;
  }): Promise<BillingInboxEvent[]>;
  listLedger(invoiceId?: string): Promise<BillingLedgerEntry[]>;
  listDead(input: { readonly limit: number }): Promise<BillingOutboxDeadEffect[]>;
  listInboxPage(input: {
    readonly status?: BillingInboxStatus;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<BillingPage<BillingInboxEvent>>;
  listLedgerPage(input: {
    readonly invoiceId?: string;
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<BillingPage<BillingLedgerEntry>>;
  listDeadPage(input: {
    readonly limit: number;
    readonly cursor?: string;
  }): Promise<BillingPage<BillingOutboxDeadEffect>>;

  /** Только самый ранний pending каждой invoice, уже достигший now. */
  dueOutbox(input: {
    readonly now: number;
    readonly limit: number;
  }): Promise<BillingOutboxEffect[]>;
  markOutboxDelivered(input: { readonly id: number; readonly at: number }): Promise<void>;
  markOutboxFailed(input: OutboxMarkFailedInput): Promise<void>;
}

export interface BillingOptions {
  /** Доменное хранилище; SQLite-адаптер подключается в `@angarika/billing/sqlite`. */
  readonly store: BillingStore;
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

/**
 * Расширение доменного сервиса cursor-страницами. Отдельный интерфейс, чтобы
 * опубликованный `Billing` не получил новые обязательные методы: внешние
 * реализации и моки продолжают компилироваться, а HTTP-адаптер и фича требуют
 * именно `BillingWithPages`.
 */
export interface BillingWithPages extends Billing {
  listInboxPage(options?: {
    readonly status?: BillingInboxStatus;
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<BillingPage<BillingInboxEvent>>;
  listLedgerPage(
    invoiceId?: string,
    options?: { readonly limit?: number; readonly cursor?: string },
  ): Promise<BillingPage<BillingLedgerEntry>>;
  listDeadPage(options?: {
    readonly limit?: number;
    readonly cursor?: string;
  }): Promise<BillingPage<BillingOutboxDeadEffect>>;
}

const INBOX_STATUSES: readonly BillingInboxStatus[] = [
  'applied',
  'duplicate',
  'mismatch',
  'failed',
  'waiting',
];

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

function paymentRejection(
  reason: BeginPaymentRejection,
  input: { readonly invoiceId: string; readonly attemptId: string },
): BillingError {
  switch (reason) {
    case 'invoice_not_found':
      return new BillingError('not_found', `billing: invoice ${input.invoiceId} не найден`);
    case 'attempt_invoice_mismatch':
      return new BillingError(
        'conflict',
        `billing: attemptId ${input.attemptId} уже привязан к другому invoice`,
      );
    case 'attempt_provider_mismatch':
      return new BillingError(
        'conflict',
        `billing: attemptId ${input.attemptId} принадлежит другому provider`,
      );
    case 'attempt_amount_mismatch':
      return new BillingError(
        'conflict',
        'billing: amountMinor не совпадает с существующей попыткой',
      );
    case 'invoice_not_payable':
      return new BillingError(
        'conflict',
        `billing: invoice ${input.invoiceId} не принимает оплату`,
      );
    case 'amount_exceeds_invoice':
      return new BillingError('invalid', 'billing: amountMinor больше суммы счёта');
    case 'overpayment':
      return new BillingError('conflict', 'billing: платёж превышает остаток счёта');
  }
}

export function createBilling(options: BillingOptions): BillingWithPages {
  const { store, provider } = options;
  const providerName = requiredString(options.providerName, 'providerName');
  const now = options.now ?? Date.now;
  const maxOutboxAttempts = options.maxOutboxAttempts ?? 5;
  const outboxRetryDelayMs = options.outboxRetryDelayMs ?? 1000;
  safeInteger(maxOutboxAttempts, 'maxOutboxAttempts', 1);
  safeInteger(outboxRetryDelayMs, 'outboxRetryDelayMs', 0);

  return {
    async createInvoice(input) {
      const id =
        input.id === undefined ? `inv_${crypto.randomUUID()}` : requiredString(input.id, 'id');
      const customerId = requiredString(input.customerId, 'customerId');
      const currency = normalizeCurrency(input.currency);
      if (input.items.length === 0) {
        throw new BillingError('invalid', 'billing.items: нужна хотя бы одна строка');
      }
      const items: InvoiceItem[] = input.items.map((item, position) => {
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
          invoiceId: id,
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
      const invoice: Invoice = {
        id,
        customerId,
        currency,
        status: 'open',
        totalMinor,
        createdAt: at,
        updatedAt: at,
        items,
      };
      if (!(await store.createInvoice(invoice))) {
        throw new BillingError('conflict', `billing: invoice ${id} уже существует`);
      }
      return invoice;
    },

    async getInvoice(id) {
      return store.getInvoice(id);
    },

    async startPayment(input) {
      const invoiceId = requiredString(input.invoiceId, 'invoiceId');
      const attemptId = requiredString(input.attemptId, 'attemptId');
      const returnUrl = requiredString(input.returnUrl, 'returnUrl');
      if (input.amountMinor !== undefined) safeInteger(input.amountMinor, 'amountMinor', 1);

      const prepared = await store.beginPayment({
        invoiceId,
        attemptId,
        provider: providerName,
        ...(input.amountMinor === undefined ? {} : { amountMinor: input.amountMinor }),
        now: now(),
      });
      if (prepared.kind === 'rejected') throw paymentRejection(prepared.reason, input);
      if (prepared.kind === 'existing') return prepared.attempt;

      const attempt = prepared.attempt;
      const paymentInput: CreatePaymentInput = {
        amount: attempt.amountMinor,
        currency: attempt.currency,
        description: input.description ?? `Invoice ${invoiceId}`,
        returnUrl,
        idempotencyKey: attempt.idempotencyKey,
        metadata: {
          [BILLING_METADATA_INVOICE_ID]: invoiceId,
          [BILLING_METADATA_ATTEMPT_ID]: attemptId,
        },
      };
      // Граница ошибки провайдера: сюда попадают только сетевой сбой, отказ
      // API и невалидный снимок. Всё остальное (store, now, логика) остаётся
      // за пределами try и не маскируется под недоступность провайдера.
      let snapshot: PaymentSnapshot;
      try {
        snapshot = await provider.createPayment(paymentInput);
        if (typeof snapshot.paymentId !== 'string' || snapshot.paymentId.trim() === '') {
          throw new Error('billing: provider.createPayment вернул пустой paymentId');
        }
        if (snapshot.amount !== undefined && snapshot.amount !== attempt.amountMinor) {
          throw new Error('billing: provider вернул другую сумму платежа');
        }
        if (snapshot.currency !== undefined && snapshot.currency !== attempt.currency) {
          throw new Error('billing: provider вернул другую валюту платежа');
        }
      } catch (error) {
        if (error instanceof PaymentProviderError) throw error;
        throw new PaymentProviderError('billing: платёжный провайдер недоступен', {
          cause: error,
        });
      }
      return store.completePaymentAttempt({
        attemptId,
        providerPaymentId: snapshot.paymentId,
        ...(snapshot.confirmationUrl === undefined ? {} : { paymentUrl: snapshot.confirmationUrl }),
        now: now(),
      });
    },

    async apply(event, applyOptions = {}) {
      requiredString(event.id, 'event.id');
      return store.applyEvent({
        event,
        provider: providerName,
        rawBody: applyOptions.rawBody ?? JSON.stringify(event),
        now: now(),
      });
    },

    async listInbox(listOptions = {}) {
      const limit = listOptions.limit ?? 100;
      safeInteger(limit, 'limit', 1);
      const status = listOptions.status;
      if (status !== undefined && !INBOX_STATUSES.includes(status)) {
        throw new BillingError('invalid', 'billing: неизвестный статус inbox');
      }
      return store.listInbox({ ...(status === undefined ? {} : { status }), limit });
    },

    async listLedger(invoiceId) {
      return store.listLedger(invoiceId);
    },

    async listDead(listOptions = {}) {
      const limit = listOptions.limit ?? 100;
      safeInteger(limit, 'limit', 1);
      return store.listDead({ limit });
    },

    async listInboxPage(listOptions = {}) {
      const limit = listOptions.limit ?? 100;
      safeInteger(limit, 'limit', 1);
      const status = listOptions.status;
      if (status !== undefined && !INBOX_STATUSES.includes(status)) {
        throw new BillingError('invalid', 'billing: неизвестный статус inbox');
      }
      return store.listInboxPage({
        ...(status === undefined ? {} : { status }),
        limit,
        ...(listOptions.cursor === undefined ? {} : { cursor: listOptions.cursor }),
      });
    },

    async listLedgerPage(invoiceId, pageOptions = {}) {
      const limit = pageOptions.limit ?? 100;
      safeInteger(limit, 'limit', 1);
      return store.listLedgerPage({
        ...(invoiceId === undefined ? {} : { invoiceId }),
        limit,
        ...(pageOptions.cursor === undefined ? {} : { cursor: pageOptions.cursor }),
      });
    },

    async listDeadPage(pageOptions = {}) {
      const limit = pageOptions.limit ?? 100;
      safeInteger(limit, 'limit', 1);
      return store.listDeadPage({
        limit,
        ...(pageOptions.cursor === undefined ? {} : { cursor: pageOptions.cursor }),
      });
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
        if (!Number.isSafeInteger(at) || at < 0) {
          throw new BillingError(
            'invalid',
            'billing: now() должен возвращать неотрицательное целое',
          );
        }
        const rows = await store.dueOutbox({ now: at, limit: limit - processed });
        if (rows.length === 0) break;

        for (const row of rows) {
          processed += 1;
          try {
            await handler(row);
          } catch (error) {
            failed += 1;
            const attempts = row.attempts + 1;
            const isDead = attempts >= maxOutboxAttempts;
            if (isDead) dead += 1;
            const errorMessage = error instanceof Error ? error.message : String(error);
            const nextAttemptAt = isDead
              ? 0
              : at + Math.max(1, outboxRetryDelayMs * 2 ** (attempts - 1));
            await store.markOutboxFailed({
              id: row.id,
              attempts,
              nextAttemptAt,
              dead: isDead,
              error: errorMessage,
              at,
            });
            continue;
          }
          delivered += 1;
          await store.markOutboxDelivered({ id: row.id, at });
        }
      }

      return { delivered, failed, dead };
    },
  };
}
