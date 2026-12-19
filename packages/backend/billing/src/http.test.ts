import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { createMemoryPaymentProvider } from '@angarika/payments';
import type { CreatePaymentInput, PaymentProvider } from '@angarika/payments';
import { DatabaseSync } from 'node:sqlite';
import { createBilling, type Billing } from './billing.js';
import {
  createInvoiceRoute,
  getInvoiceRoute,
  listDeadRoute,
  listInboxRoute,
  startPaymentRoute,
} from './http.js';
import { billingSchemaMigration } from './migrations.js';
import { createSqliteBillingStore } from './sqlite-store.js';

const SECRET = 'http-billing-secret-123';

function freshBilling(
  provider: PaymentProvider = createMemoryPaymentProvider({ secret: SECRET }),
): Billing {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(billingSchemaMigration.up);
  return createBilling({
    store: createSqliteBillingStore({ db }),
    provider,
    providerName: 'memory',
    now: () => 1000,
  });
}

function customerOf(ctx: { readonly header: (name: string) => string | null }): string | undefined {
  return ctx.header('x-customer') ?? undefined;
}

function appWith(billing: Billing) {
  const app = createApp();
  const customerId = (ctx: Parameters<typeof customerOf>[0]) => customerOf(ctx);
  app.post('/billing/invoices', createInvoiceRoute(billing, { customerId }));
  app.get(
    '/billing/invoices/:id',
    getInvoiceRoute(billing, {
      customerId,
      canAccessInvoice: (ctx, invoice) => ctx.header('x-customer') === invoice.customerId,
    }),
  );
  app.post(
    '/billing/invoices/:id/payments',
    startPaymentRoute(billing, {
      customerId,
      canAccessInvoice: (ctx, invoice) => ctx.header('x-customer') === invoice.customerId,
    }),
  );
  app.get(
    '/billing/admin/inbox',
    listInboxRoute(billing, {
      admin: (ctx) => ctx.header('x-admin') === '1',
      limit: 20,
    }),
  );
  app.get(
    '/billing/admin/outbox/dead',
    listDeadRoute(billing, { admin: (ctx) => ctx.header('x-admin') === '1', limit: 20 }),
  );
  return app;
}

function jsonRequest(path: string, body: unknown, headers: Record<string, string> = {}): Request {
  return new Request(`http://billing.test${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...headers },
    body: JSON.stringify(body),
  });
}

const invoiceBody = {
  id: 'inv_http_1',
  currency: 'RUB',
  items: [{ description: 'A item', quantity: 2, unitAmountMinor: 500 }],
};

describe('billing HTTP adapter', () => {
  it('createInvoice: 401/400/201, идемпотентный повтор 200 и конфликт 409', async () => {
    const app = appWith(freshBilling());

    const unauthorized = await app.fetch(jsonRequest('/billing/invoices', invoiceBody));
    expect(unauthorized.status).toBe(401);

    const invalid = await app.fetch(
      jsonRequest('/billing/invoices', { ...invoiceBody, currency: 'rub' }, { 'x-customer': 'c1' }),
    );
    expect(invalid.status).toBe(400);
    expect((await invalid.json()) as { code: string }).toMatchObject({ code: 'validation_error' });

    const created = await app.fetch(
      jsonRequest('/billing/invoices', invoiceBody, { 'x-customer': 'c1' }),
    );
    expect(created.status).toBe(201);
    expect((await created.json()) as { id: string }).toMatchObject({
      id: 'inv_http_1',
      status: 'open',
      totalMinor: 1000,
    });

    const repeated = await app.fetch(
      jsonRequest('/billing/invoices', invoiceBody, { 'x-customer': 'c1' }),
    );
    expect(repeated.status).toBe(200);
    expect((await repeated.json()) as { id: string }).toMatchObject({ id: 'inv_http_1' });

    const conflict = await app.fetch(
      jsonRequest(
        '/billing/invoices',
        { ...invoiceBody, items: [{ description: 'other', quantity: 1, unitAmountMinor: 1000 }] },
        { 'x-customer': 'c1' },
      ),
    );
    expect(conflict.status).toBe(409);
    expect((await conflict.json()) as { code: string }).toMatchObject({ code: 'conflict' });
  });

  it('getInvoice/startPayment: 401/404, чужой invoice скрыт, 200 и идемпотентный повтор', async () => {
    const provider = createMemoryPaymentProvider({ secret: SECRET });
    const app = appWith(freshBilling(provider));
    await app.fetch(jsonRequest('/billing/invoices', invoiceBody, { 'x-customer': 'c1' }));

    const missingAuth = await app.fetch(
      new Request('http://billing.test/billing/invoices/inv_http_1'),
    );
    expect(missingAuth.status).toBe(401);

    const foreign = await app.fetch(
      new Request('http://billing.test/billing/invoices/inv_http_1', {
        headers: { 'x-customer': 'c2' },
      }),
    );
    expect(foreign.status).toBe(404);
    expect(
      (
        await app.fetch(
          new Request('http://billing.test/billing/invoices/missing', {
            headers: { 'x-customer': 'c1' },
          }),
        )
      ).status,
    ).toBe(404);

    const get = await app.fetch(
      new Request('http://billing.test/billing/invoices/inv_http_1', {
        headers: { 'x-customer': 'c1' },
      }),
    );
    expect(get.status).toBe(200);
    expect((await get.json()) as { id: string }).toMatchObject({ id: 'inv_http_1' });

    const paymentBody = { attemptId: 'att_http_1', returnUrl: '/return' };
    const paid = await app.fetch(
      jsonRequest('/billing/invoices/inv_http_1/payments', paymentBody, { 'x-customer': 'c1' }),
    );
    expect(paid.status).toBe(200);
    expect((await paid.json()) as { providerPaymentId: string }).toMatchObject({
      id: 'att_http_1',
      providerPaymentId: 'pay_1',
      status: 'created',
    });
    const repeated = await app.fetch(
      jsonRequest('/billing/invoices/inv_http_1/payments', paymentBody, { 'x-customer': 'c1' }),
    );
    expect(repeated.status).toBe(200);
    expect((await repeated.json()) as { providerPaymentId: string }).toMatchObject({
      providerPaymentId: 'pay_1',
    });

    const wrongCustomerPayment = await app.fetch(
      jsonRequest('/billing/invoices/inv_http_1/payments', paymentBody, { 'x-customer': 'c2' }),
    );
    expect(wrongCustomerPayment.status).toBe(404);

    const missingInvoice = await app.fetch(
      jsonRequest('/billing/invoices/missing/payments', paymentBody, { 'x-customer': 'c1' }),
    );
    expect(missingInvoice.status).toBe(404);
  });

  it('startPayment provider error → 502 с retryWithSameAttemptId; повтор тем же attemptId восстанавливает', async () => {
    const base = createMemoryPaymentProvider({ secret: SECRET });
    let fail = true;
    const provider: PaymentProvider = {
      async createPayment(input: CreatePaymentInput) {
        if (fail) {
          fail = false;
          throw new TypeError('provider unavailable');
        }
        return base.createPayment(input);
      },
      getPayment: (paymentId) => base.getPayment(paymentId),
      handleWebhook: (body, headers) => base.handleWebhook(body, headers),
    };
    const app = appWith(freshBilling(provider));
    await app.fetch(jsonRequest('/billing/invoices', invoiceBody, { 'x-customer': 'c1' }));

    const first = await app.fetch(
      jsonRequest(
        '/billing/invoices/inv_http_1/payments',
        { attemptId: 'att_http_502', returnUrl: '/return' },
        { 'x-customer': 'c1' },
      ),
    );
    expect(first.status).toBe(502);
    expect(await first.json()).toMatchObject({
      error: 'payment_provider_unavailable',
      retryWithSameAttemptId: true,
    });

    const retry = await app.fetch(
      jsonRequest(
        '/billing/invoices/inv_http_1/payments',
        { attemptId: 'att_http_502', returnUrl: '/return' },
        { 'x-customer': 'c1' },
      ),
    );
    expect(retry.status).toBe(200);
    expect(await retry.json()).toMatchObject({
      id: 'att_http_502',
      providerPaymentId: 'pay_1',
      status: 'created',
    });
  });

  it('storage error → 500 с тем же retryWithSameAttemptId, не 502 провайдера', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(billingSchemaMigration.up);
    const base = createSqliteBillingStore({ db });
    const failingStore = {
      ...base,
      beginPayment: () => Promise.reject(new Error('storage unavailable')),
    };
    const billing = createBilling({
      store: failingStore,
      provider: createMemoryPaymentProvider({ secret: SECRET }),
      providerName: 'memory',
      now: () => 1000,
    });
    const app = appWith(billing);
    await app.fetch(jsonRequest('/billing/invoices', invoiceBody, { 'x-customer': 'c1' }));
    const response = await app.fetch(
      jsonRequest(
        '/billing/invoices/inv_http_1/payments',
        { attemptId: 'att_http_500', returnUrl: '/return' },
        { 'x-customer': 'c1' },
      ),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({
      error: 'billing_internal_error',
      retryWithSameAttemptId: true,
    });
  });

  it('admin inbox: cursor-пагинация через x-next-cursor, тело остаётся массивом', async () => {
    const app = appWith(freshBilling());
    await app.fetch(jsonRequest('/billing/invoices', invoiceBody, { 'x-customer': 'c1' }));

    const first = await app.fetch(
      new Request('http://billing.test/billing/admin/inbox', { headers: { 'x-admin': '1' } }),
    );
    expect(first.status).toBe(200);
    expect(Array.isArray(await first.json())).toBe(true);

    const badCursor = await app.fetch(
      new Request('http://billing.test/billing/admin/inbox?cursor=broken', {
        headers: { 'x-admin': '1' },
      }),
    );
    expect(badCursor.status).toBe(400);

    const second = await app.fetch(
      new Request('http://billing.test/billing/admin/outbox/dead', {
        headers: { 'x-admin': '1' },
      }),
    );
    expect(second.status).toBe(200);
    expect(second.headers.get('x-next-cursor')).toBeNull();
    await expect(second.json()).resolves.toEqual([]);
  });

  it('admin routes: колбэк обязателен при монтировании; false → 403; raw inbox с фильтром', async () => {
    const billing = freshBilling();
    expect(() => listInboxRoute(billing, {} as never)).toThrow(/admin callback/u);
    expect(() => listDeadRoute(billing, {} as never)).toThrow(/admin callback/u);
    const app = appWith(billing);
    await app.fetch(jsonRequest('/billing/invoices', invoiceBody, { 'x-customer': 'c1' }));

    const anonymous = await app.fetch(new Request('http://billing.test/billing/admin/inbox'));
    expect(anonymous.status).toBe(403);
    const filtered = await app.fetch(
      new Request('http://billing.test/billing/admin/inbox?status=mismatch', {
        headers: { 'x-admin': '1' },
      }),
    );
    expect(filtered.status).toBe(200);
    expect(await filtered.json()).toEqual([]);
    const badStatus = await app.fetch(
      new Request('http://billing.test/billing/admin/inbox?status=nope', {
        headers: { 'x-admin': '1' },
      }),
    );
    expect(badStatus.status).toBe(400);
    const dead = await app.fetch(
      new Request('http://billing.test/billing/admin/outbox/dead', {
        headers: { 'x-admin': '1' },
      }),
    );
    expect(dead.status).toBe(200);
    expect(await dead.json()).toEqual([]);
  });
});
