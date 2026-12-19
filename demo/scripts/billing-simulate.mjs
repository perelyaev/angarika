#!/usr/bin/env node
/**
 * Dev-only симулятор оплаты для demo: подписывает вебхук memory-provider.
 *
 * Не является HTTP-маршрутом demo и не попадает в публичный код приложения.
 * Требует тот же PAYMENTS_WEBHOOK_SECRET, с которым запущен demo.
 */

import { randomUUID } from 'node:crypto';
import { signWebhook } from '@angarika/payments';

const baseUrl = (process.env.DEMO_URL ?? 'http://127.0.0.1:8790').replace(/\/+$/u, '');
const token = process.env.DEMO_TOKEN ?? 'demo-token';
const secret = process.env.PAYMENTS_WEBHOOK_SECRET;
if (secret === undefined || secret.length < 16) {
  console.error('PAYMENTS_WEBHOOK_SECRET (минимум 16 символов) обязателен для симулятора');
  process.exit(1);
}

const stamp = String(Date.now());
const invoiceId = process.env.DEMO_INVOICE_ID ?? `inv_demo_${stamp}_${randomUUID().slice(0, 8)}`;
const attemptId = process.env.DEMO_ATTEMPT_ID ?? `att_demo_${stamp}_${randomUUID().slice(0, 8)}`;
const auth = {
  authorization: `Bearer ${token}`,
  'content-type': 'application/json',
};

async function jsonRequest(path, init) {
  const response = await fetch(`${baseUrl}${path}`, init);
  const text = await response.text();
  let body = text;
  try {
    body = JSON.parse(text);
  } catch {
    // Оставляем текстовый ответ для диагностики.
  }
  if (!response.ok) {
    throw new Error(`${init?.method ?? 'GET'} ${path} → ${String(response.status)}: ${text}`);
  }
  return body;
}

const invoice = await jsonRequest('/billing/invoices', {
  method: 'POST',
  headers: auth,
  body: JSON.stringify({
    id: invoiceId,
    currency: 'RUB',
    items: [{ description: 'Demo item', quantity: 1, unitAmountMinor: 12500 }],
  }),
});

const attempt = await jsonRequest(`/billing/invoices/${encodeURIComponent(invoice.id)}/payments`, {
  method: 'POST',
  headers: auth,
  body: JSON.stringify({ attemptId, returnUrl: '/', description: `Demo ${invoice.id}` }),
});

const event = {
  id: `evt_demo_${invoice.id}_${attempt.id}`,
  type: 'payment.succeeded',
  paymentId: attempt.providerPaymentId,
  amount: attempt.amountMinor,
  currency: attempt.currency,
  metadata: {
    billingInvoiceId: invoice.id,
    billingAttemptId: attempt.id,
  },
};
const rawBody = JSON.stringify(event, null, 2);
const webhook = await jsonRequest('/payments/webhook', {
  method: 'POST',
  headers: {
    'content-type': 'application/json',
    'x-payment-signature': signWebhook(rawBody, secret),
  },
  body: rawBody,
});

let status = invoice.status;
for (let attemptNumber = 0; attemptNumber < 50; attemptNumber += 1) {
  const current = await jsonRequest(`/billing/invoices/${encodeURIComponent(invoice.id)}`, {
    headers: auth,
  });
  status = current.status;
  if (status === 'paid') break;
  await new Promise((resolve) => setTimeout(resolve, 100));
}

console.log(
  JSON.stringify(
    {
      invoiceId: invoice.id,
      attemptId: attempt.id,
      providerPaymentId: attempt.providerPaymentId,
      webhook,
      invoiceStatus: status,
    },
    null,
    2,
  ),
);
if (status !== 'paid') {
  console.error('invoice не перешёл в paid: проверьте queue worker и demo logs');
  process.exitCode = 1;
}
