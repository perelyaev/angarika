/* eslint-disable @typescript-eslint/require-await -- memory-store синхронный, Promise-фасад для контракта */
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
import {
  BILLING_METADATA_ATTEMPT_ID,
  BILLING_METADATA_INVOICE_ID,
  type BillingInboxStatus,
} from './types.js';
import { deadPageOf, decodeCursor, decodeDeadCursor, pageOf } from './pagination.js';

interface StoredOutbox {
  readonly id: number;
  readonly effectKey: string;
  readonly invoiceId: string;
  readonly inboxId: number | null;
  readonly effectType: string;
  readonly payload: unknown;
  readonly createdAt: number;
  attempts: number;
  nextAttemptAt: number;
  status: 'pending' | 'delivered' | 'dead';
  lastError: string | null;
  deliveredAt: number | null;
  /** Момент перехода в dead; 0 — эффект ещё не умирал. */
  deadAt: number;
  /** Монотонный номер смерти: порядок пагинации, не зависящий от часов. */
  deadSeq: number;
}

const RESOLVED_INBOX_STATUSES: readonly BillingInboxStatus[] = [
  'applied',
  'mismatch',
  'failed',
  'waiting',
];

function cloneInvoice(invoice: Invoice): Invoice {
  return { ...invoice, items: invoice.items.map((item) => ({ ...item })) };
}

function cloneAttempt(attempt: PaymentAttempt): PaymentAttempt {
  return { ...attempt };
}

function deadEffectOf(entry: StoredOutbox): BillingOutboxDeadEffect {
  return {
    id: entry.id,
    effectKey: entry.effectKey,
    invoiceId: entry.invoiceId,
    inboxId: entry.inboxId,
    effectType: entry.effectType,
    payload: structuredClone(entry.payload),
    attempts: entry.attempts,
    lastError: entry.lastError,
    createdAt: entry.createdAt,
  };
}

/**
 * Memory-эталон BillingStore для тестов и разработки.
 *
 * Семантика сценариев совпадает с SQLite-адаптером; данные живут только в
 * памяти процесса и теряются при рестарте. Это не durable-хранилище и оно не
 * заявляет соответствующий профиль.
 */
export function createMemoryBillingStore(): BillingStore {
  const invoices = new Map<string, Invoice>();
  const attempts = new Map<string, PaymentAttempt>();
  const inbox: BillingInboxEvent[] = [];
  const ledger: BillingLedgerEntry[] = [];
  const outbox: StoredOutbox[] = [];
  let deadSequence = 0;
  let inboxSequence = 0;
  let ledgerSequence = 0;
  let outboxSequence = 0;

  const insertInbox = (
    input: {
      readonly eventId: string;
      readonly provider: string;
      readonly providerEventId: string;
      readonly eventType: string;
      readonly paymentId: string;
      readonly invoiceId?: string;
      readonly attemptId?: string;
      readonly status: BillingInboxStatus;
      readonly reason: string;
      readonly rawBody: string;
    },
    at: number,
  ): number => {
    const id = ++inboxSequence;
    inbox.push({
      id,
      eventId: input.eventId,
      provider: input.provider,
      providerEventId: input.providerEventId,
      eventType: input.eventType,
      paymentId: input.paymentId,
      ...(input.invoiceId === undefined ? {} : { invoiceId: input.invoiceId }),
      ...(input.attemptId === undefined ? {} : { attemptId: input.attemptId }),
      status: input.status,
      reason: input.reason,
      rawBody: input.rawBody,
      receivedAt: at,
      processedAt: at,
    });
    return id;
  };

  return {
    async createInvoice(invoice) {
      if (invoices.has(invoice.id)) return false;
      invoices.set(invoice.id, cloneInvoice(invoice));
      return true;
    },

    async getInvoice(id) {
      const invoice = invoices.get(id);
      return invoice === undefined ? undefined : cloneInvoice(invoice);
    },

    async beginPayment(input: BeginPaymentStoreInput): Promise<BeginPaymentStoreResult> {
      const invoice = invoices.get(input.invoiceId);
      if (invoice === undefined) return { kind: 'rejected', reason: 'invoice_not_found' };

      const existing = attempts.get(input.attemptId);
      if (existing !== undefined) {
        if (existing.invoiceId !== input.invoiceId) {
          return { kind: 'rejected', reason: 'attempt_invoice_mismatch' };
        }
        if (existing.provider !== input.provider) {
          return { kind: 'rejected', reason: 'attempt_provider_mismatch' };
        }
        if (input.amountMinor !== undefined && input.amountMinor !== existing.amountMinor) {
          return { kind: 'rejected', reason: 'attempt_amount_mismatch' };
        }
        return existing.providerPaymentId === undefined
          ? { kind: 'ready', attempt: cloneAttempt(existing) }
          : { kind: 'existing', attempt: cloneAttempt(existing) };
      }

      if (invoice.status !== 'open' && invoice.status !== 'partially_paid') {
        return { kind: 'rejected', reason: 'invoice_not_payable' };
      }
      const amountMinor = input.amountMinor ?? invoice.totalMinor;
      if (amountMinor > invoice.totalMinor) {
        return { kind: 'rejected', reason: 'amount_exceeds_invoice' };
      }
      const paid = ledger
        .filter((entry) => entry.invoiceId === invoice.id && entry.entryType === 'payment')
        .reduce((sum, entry) => sum + entry.amountMinor, 0);
      if (paid + amountMinor > invoice.totalMinor) {
        return { kind: 'rejected', reason: 'overpayment' };
      }

      const attempt: PaymentAttempt = {
        id: input.attemptId,
        invoiceId: input.invoiceId,
        provider: input.provider,
        idempotencyKey: `billing:${input.invoiceId}:${input.attemptId}`,
        amountMinor,
        currency: invoice.currency,
        status: 'pending',
        createdAt: input.now,
        updatedAt: input.now,
      };
      attempts.set(attempt.id, attempt);
      return { kind: 'ready', attempt: cloneAttempt(attempt) };
    },

    async completePaymentAttempt(input: CompletePaymentAttemptInput) {
      const attempt = attempts.get(input.attemptId);
      if (attempt === undefined) throw new Error('billing: попытка исчезла после оплаты');
      if (attempt.providerPaymentId === undefined) {
        const updated: PaymentAttempt = {
          ...attempt,
          providerPaymentId: input.providerPaymentId,
          ...(input.paymentUrl === undefined ? {} : { paymentUrl: input.paymentUrl }),
          status: 'created',
          updatedAt: input.now,
        };
        attempts.set(updated.id, updated);
        return cloneAttempt(updated);
      }
      return cloneAttempt(attempt);
    },

    async applyEvent(input: ApplyBillingEventInput) {
      const { event, provider, rawBody, now: at } = input;
      const providerEventId = event.id;
      const eventId = `${provider}:${providerEventId}`;

      const existing = inbox.find(
        (entry) => entry.eventId === eventId && RESOLVED_INBOX_STATUSES.includes(entry.status),
      );
      if (existing !== undefined) {
        insertInbox(
          {
            eventId,
            provider,
            providerEventId,
            eventType: event.type,
            paymentId: event.paymentId,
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
        typeof metadataInvoiceId === 'string' ? invoices.get(metadataInvoiceId) : undefined;
      const attempt =
        typeof metadataAttemptId === 'string' ? attempts.get(metadataAttemptId) : undefined;

      const mismatch = (reason: string): 'applied' => {
        insertInbox(
          {
            eventId,
            provider,
            providerEventId,
            eventType: event.type,
            paymentId: event.paymentId,
            ...(invoice === undefined ? {} : { invoiceId: invoice.id }),
            ...(attempt === undefined ? {} : { attemptId: attempt.id }),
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
      if (attempt.invoiceId !== invoice.id) return mismatch('invoice_mismatch');
      if (attempt.provider !== provider) return mismatch('provider_mismatch');
      if (invoice.currency !== attempt.currency) return mismatch('invoice_currency_mismatch');
      if (event.currency !== undefined && event.currency !== attempt.currency) {
        return mismatch('currency_mismatch');
      }
      if (event.amount !== undefined && event.amount !== attempt.amountMinor) {
        return mismatch('amount_mismatch');
      }
      if (event.paymentId === '') return mismatch('missing_payment_id');
      if (
        attempt.providerPaymentId !== undefined &&
        event.paymentId !== attempt.providerPaymentId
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
        const paid = ledger
          .filter((entry) => entry.invoiceId === invoice.id && entry.entryType === 'payment')
          .reduce((sum, entry) => sum + entry.amountMinor, 0);
        if (paid + attempt.amountMinor > invoice.totalMinor) return mismatch('overpayment');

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
        ledger.push({
          id: ++ledgerSequence,
          invoiceId: invoice.id,
          attemptId: attempt.id,
          inboxId,
          eventId,
          entryType: 'payment',
          amountMinor: attempt.amountMinor,
          currency: attempt.currency,
          createdAt: at,
        });
        attempts.set(attempt.id, {
          ...attempt,
          status: 'succeeded',
          providerPaymentId: attempt.providerPaymentId ?? event.paymentId,
          updatedAt: at,
        });
        invoices.set(invoice.id, {
          ...invoice,
          status: paid + attempt.amountMinor >= invoice.totalMinor ? 'paid' : 'partially_paid',
          updatedAt: at,
        });
        outbox.push({
          id: ++outboxSequence,
          effectKey: `${eventId}:payment.succeeded`,
          invoiceId: invoice.id,
          inboxId,
          effectType: 'payment.succeeded',
          payload: {
            invoiceId: invoice.id,
            attemptId: attempt.id,
            paymentId: event.paymentId,
            amountMinor: attempt.amountMinor,
            currency: attempt.currency,
          },
          createdAt: at,
          attempts: 0,
          nextAttemptAt: 0,
          status: 'pending',
          lastError: null,
          deliveredAt: null,
          deadAt: 0,
          deadSeq: 0,
        });
        return 'applied';
      }

      const waiting = event.type === 'payment.pending' || event.type === 'payment.awaiting_capture';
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
        attempts.set(attempt.id, {
          ...attempt,
          status: event.type === 'payment.failed' ? 'failed' : 'canceled',
          providerPaymentId: attempt.providerPaymentId ?? event.paymentId,
          updatedAt: at,
        });
      }
      return 'applied';
    },

    async listInbox(input) {
      return inbox
        .filter((entry) => input.status === undefined || entry.status === input.status)
        .slice(0, input.limit)
        .map((entry) => ({ ...entry }));
    },

    async listLedger(invoiceId) {
      return ledger
        .filter((entry) => invoiceId === undefined || entry.invoiceId === invoiceId)
        .map((entry) => ({ ...entry }));
    },

    async listDead(input) {
      return outbox
        .filter((entry) => entry.status === 'dead')
        .sort((left, right) => left.deadSeq - right.deadSeq || left.id - right.id)
        .slice(0, input.limit)
        .map(deadEffectOf);
    },

    async listInboxPage(input) {
      const after = input.cursor === undefined ? 0 : decodeCursor(input.cursor);
      const rows = inbox
        .filter(
          (entry) =>
            entry.id > after && (input.status === undefined || entry.status === input.status),
        )
        .slice(0, input.limit + 1)
        .map((entry) => ({ ...entry }));
      return pageOf(rows, input.limit);
    },

    async listLedgerPage(input) {
      const after = input.cursor === undefined ? 0 : decodeCursor(input.cursor);
      const rows = ledger
        .filter(
          (entry) =>
            entry.id > after &&
            (input.invoiceId === undefined || entry.invoiceId === input.invoiceId),
        )
        .slice(0, input.limit + 1)
        .map((entry) => ({ ...entry }));
      return pageOf(rows, input.limit);
    },

    async listDeadPage(input) {
      const after = input.cursor === undefined ? undefined : decodeDeadCursor(input.cursor);
      const rows = outbox
        .filter(
          (entry) =>
            entry.status === 'dead' &&
            (after === undefined ||
              entry.deadSeq > after.deadSeq ||
              (entry.deadSeq === after.deadSeq && entry.id > after.id)),
        )
        .sort((left, right) => left.deadSeq - right.deadSeq || left.id - right.id)
        .slice(0, input.limit + 1)
        .map((entry) => ({ id: entry.id, deadSeq: entry.deadSeq, entry }));
      const page = deadPageOf(rows, input.limit);
      const items = page.items.map((row) => deadEffectOf(row.entry));
      return page.nextCursor === undefined ? { items } : { items, nextCursor: page.nextCursor };
    },

    async dueOutbox(input) {
      const earliestByInvoice = new Map<string, StoredOutbox>();
      for (const entry of outbox) {
        if (entry.status !== 'pending') continue;
        if (!earliestByInvoice.has(entry.invoiceId)) earliestByInvoice.set(entry.invoiceId, entry);
      }
      return [...earliestByInvoice.values()]
        .filter((entry) => entry.nextAttemptAt <= input.now)
        .sort((left, right) =>
          left.invoiceId < right.invoiceId
            ? -1
            : left.invoiceId > right.invoiceId
              ? 1
              : left.id - right.id,
        )
        .slice(0, input.limit)
        .map((entry): BillingOutboxEffect => ({
          id: entry.id,
          effectKey: entry.effectKey,
          invoiceId: entry.invoiceId,
          inboxId: entry.inboxId,
          effectType: entry.effectType,
          payload: structuredClone(entry.payload),
          attempts: entry.attempts,
          createdAt: entry.createdAt,
        }));
    },

    async markOutboxDelivered(input) {
      const entry = outbox.find((candidate) => candidate.id === input.id);
      if (entry?.status !== 'pending') return;
      entry.status = 'delivered';
      entry.attempts += 1;
      entry.deliveredAt = input.at;
      entry.lastError = null;
    },

    async markOutboxFailed(input: OutboxMarkFailedInput) {
      if (!Number.isSafeInteger(input.at) || input.at < 0) {
        throw new RangeError('billing: markOutboxFailed.at должен быть неотрицательным целым');
      }
      const entry = outbox.find((candidate) => candidate.id === input.id);
      if (entry?.status !== 'pending') return;
      entry.attempts = input.attempts;
      entry.status = input.dead ? 'dead' : 'pending';
      entry.nextAttemptAt = input.nextAttemptAt;
      entry.lastError = input.error;
      if (input.dead) {
        entry.deadAt = input.at;
        entry.deadSeq = ++deadSequence;
      }
    },
  };
}
