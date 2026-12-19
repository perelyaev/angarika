import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { serve } from '@angarika/node';
import { signWebhook } from '@angarika/payments';
import { websocket } from '@angarika/websocket';
import { createDemoApp, DEMO_TOKEN } from './backend/app.js';
import {
  createDemoBillingRuntime,
  mountDemoBilling,
  type DemoBillingRuntime,
} from './backend/billing.js';

const SECRET = 'demo-billing-webhook-secret-123';
const directories: string[] = [];

function dataDirectory(): string {
  const directory = mkdtempSync(join(tmpdir(), 'angarika-demo-billing-'));
  directories.push(directory);
  return directory;
}

afterEach(() => {
  for (const directory of directories) rmSync(directory, { recursive: true, force: true });
  directories.length = 0;
});

async function waitFor(check: () => Promise<boolean>, timeoutMs = 5000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (await check()) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error('waitFor: timeout');
}

async function createRuntime(
  directory: string,
  onOutboxEffect?: (effect: { readonly effectKey: string }) => void,
): Promise<DemoBillingRuntime> {
  return createDemoBillingRuntime({
    billingPath: join(directory, 'billing.sqlite'),
    queuePath: join(directory, 'queue.sqlite'),
    secret: SECRET,
    pollIntervalMs: 0,
    log: () => undefined,
    ...(onOutboxEffect === undefined ? {} : { onOutboxEffect }),
  });
}

function authHeaders(extra: Record<string, string> = {}): Record<string, string> {
  return {
    authorization: `Bearer ${DEMO_TOKEN}`,
    'content-type': 'application/json',
    ...extra,
  };
}

async function createAndStartPayment(
  baseUrl: string,
  invoiceId: string,
  attemptId: string,
  doFetch: (input: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<{
  readonly amountMinor: number;
  readonly currency: string;
  readonly paymentId: string;
}> {
  const invoiceResponse = await doFetch(`${baseUrl}/billing/invoices`, {
    method: 'POST',
    headers: authHeaders(),
    body: JSON.stringify({
      id: invoiceId,
      currency: 'RUB',
      items: [{ description: 'Demo item', quantity: 1, unitAmountMinor: 12500 }],
    }),
  });
  expect(invoiceResponse.status).toBe(201);
  const invoice = (await invoiceResponse.json()) as { totalMinor: number; currency: string };
  const paymentResponse = await doFetch(
    `${baseUrl}/billing/invoices/${encodeURIComponent(invoiceId)}/payments`,
    {
      method: 'POST',
      headers: authHeaders(),
      body: JSON.stringify({ attemptId, returnUrl: '/' }),
    },
  );
  expect(paymentResponse.status).toBe(200);
  const attempt = (await paymentResponse.json()) as {
    id: string;
    providerPaymentId: string;
    amountMinor: number;
    currency: string;
  };
  expect(attempt.providerPaymentId).toBeTruthy();
  return {
    amountMinor: invoice.totalMinor,
    currency: invoice.currency,
    paymentId: attempt.providerPaymentId,
  };
}

function webhookEvent(
  invoiceId: string,
  attemptId: string,
  payment: { readonly amountMinor: number; readonly currency: string; readonly paymentId: string },
): { readonly event: Record<string, unknown>; readonly raw: string } {
  const event = {
    id: `evt_demo_${invoiceId}_${attemptId}`,
    type: 'payment.succeeded',
    paymentId: payment.paymentId,
    amount: payment.amountMinor,
    currency: payment.currency,
    metadata: { billingInvoiceId: invoiceId, billingAttemptId: attemptId },
  };
  return { event, raw: JSON.stringify(event, null, 2) };
}

async function postWebhook(
  baseUrl: string,
  raw: string,
  doFetch: (input: string, init?: RequestInit) => Promise<Response> = fetch,
): Promise<Response> {
  return doFetch(`${baseUrl}/payments/webhook`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-payment-signature': signWebhook(raw, SECRET),
    },
    body: raw,
  });
}

describe('demo billing: payments → queue → inbox/ledger → outbox', () => {
  it('reopen demo runtime: worker подбирает очередь, duplicate не дублирует ledger, outbox доставляется один раз', async () => {
    const directory = dataDirectory();
    const delivered: string[] = [];
    const seen = new Set<string>();
    const receiver = (effect: { readonly effectKey: string }): void => {
      if (seen.has(effect.effectKey)) throw new Error('duplicate outbox effect');
      seen.add(effect.effectKey);
      delivered.push(effect.effectKey);
    };
    const first = await createRuntime(directory);
    const firstApp = createDemoApp();
    mountDemoBilling(firstApp, first);
    const baseUrl = 'http://demo.local';
    const firstFetch = (url: string, init?: RequestInit): Promise<Response> =>
      firstApp.fetch(new Request(new URL(url, baseUrl), init));

    const invoiceId = 'inv_chain_1';
    const attemptId = 'att_chain_1';
    const payment = await createAndStartPayment(baseUrl, invoiceId, attemptId, firstFetch);
    const { raw } = webhookEvent(invoiceId, attemptId, payment);
    const webhook = await postWebhook(baseUrl, raw, firstFetch);
    expect(webhook.status).toBe(200);
    await waitFor(async () => (await first.billing.getInvoice(invoiceId))?.status === 'paid');
    await first.close();

    const second = await createRuntime(directory, receiver);
    try {
      const secondApp = createDemoApp();
      mountDemoBilling(secondApp, second);
      const secondFetch = (url: string, init?: RequestInit): Promise<Response> =>
        secondApp.fetch(new Request(new URL(url, baseUrl), init));

      // Повторная доставка после рестарта: worker должен поднять задачу из
      // queue, а inbox — погасить её как duplicate без второго ledger.
      await postWebhook(baseUrl, raw, secondFetch);
      await waitFor(async () => {
        const duplicates = await second.billing.listInbox({ status: 'duplicate' });
        return duplicates.length === 1;
      });
      expect(await second.billing.listLedger(invoiceId)).toHaveLength(1);
      expect(await second.billing.listInbox({ status: 'applied' })).toHaveLength(1);

      // Outbox пережил рестарт и доставлен ровно один раз.
      await expect(second.pollOnce()).resolves.toEqual({ delivered: 1, failed: 0, dead: 0 });
      await expect(second.pollOnce()).resolves.toEqual({ delivered: 0, failed: 0, dead: 0 });
      expect(delivered).toEqual([`memory:evt_demo_${invoiceId}_${attemptId}:payment.succeeded`]);
      expect(await second.billing.listLedger(invoiceId)).toHaveLength(1);
    } finally {
      await second.close();
    }
  });

  it('реальный сокет: rawBody вебхука не перекодируется, x-request-id есть, chain доходит до paid', async () => {
    const directory = dataDirectory();
    const runtime = await createRuntime(directory);
    const app = createDemoApp();
    mountDemoBilling(app, runtime);
    const handle = serve(app, {
      port: 0,
      host: '127.0.0.1',
      shutdownTimeout: 500,
      fast: true,
      ...websocket(app),
    });
    await handle.ready();
    const baseUrl = `http://127.0.0.1:${String(handle.port)}`;
    try {
      const invoiceId = 'inv_socket_1';
      const attemptId = 'att_socket_1';
      const payment = await createAndStartPayment(baseUrl, invoiceId, attemptId);
      const { raw } = webhookEvent(invoiceId, attemptId, payment);
      const response = await postWebhook(baseUrl, raw);
      expect(response.status).toBe(200);
      expect(response.headers.get('x-request-id')).toBeTruthy();
      await waitFor(async () => (await runtime.billing.getInvoice(invoiceId))?.status === 'paid');
      await expect(runtime.pollOnce()).resolves.toEqual({ delivered: 1, failed: 0, dead: 0 });
      expect(await runtime.billing.listLedger(invoiceId)).toHaveLength(1);
    } finally {
      await handle.shutdown({ signal: AbortSignal.timeout(2_000) });
      await runtime.close();
    }
  });
});
