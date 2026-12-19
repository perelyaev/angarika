/** Закрытые union-статусы биллинга; SQL CHECK повторяет эти значения. */
export type BillingInvoiceStatus =
  'open' | 'partially_paid' | 'paid' | 'partially_refunded' | 'refunded' | 'void';

export type BillingPaymentAttemptStatus =
  'pending' | 'created' | 'succeeded' | 'failed' | 'canceled';

export type BillingInboxStatus = 'applied' | 'duplicate' | 'mismatch' | 'failed';

export type BillingLedgerEntryType = 'payment' | 'refund' | 'adjustment';

export type BillingOutboxStatus = 'pending' | 'delivered' | 'dead';

/** Метаданные, которые биллинг передаёт в PaymentProvider.createPayment. */
export const BILLING_METADATA_INVOICE_ID = 'billingInvoiceId';
export const BILLING_METADATA_ATTEMPT_ID = 'billingAttemptId';
