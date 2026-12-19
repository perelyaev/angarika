import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { createMemoryPaymentProvider } from '@angarika/payments';
import type { CreatePaymentInput, PaymentProvider } from '@angarika/payments';
import { DatabaseSync } from 'node:sqlite';
import { createBilling, type BillingWithPages } from './billing.js';
import {
  createInvoiceRoute,
  getInvoiceRoute,
  listDeadRoute,
  listInboxRoute,
  startPaymentRoute,
} from './http.js';
import { billingOutboxDeadAtMigration, billingSchemaMigration } from './migrations.js';
import { createSqliteBillingStore } from './sqlite-store.js';
import { BILLING_METADATA_ATTEMPT_ID, BILLING_METADATA_INVOICE_ID } from './types.js';

const SECRET = 'http-billing-secret-123';

function freshBilling(
  provider: PaymentProvider = createMemoryPaymentProvider({ secret: SECRET }),
): BillingWithPages {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(billingSchemaMigration.up);
  db.exec(billingOutboxDeadAtMigration.up);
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

function appWith(billing: BillingWithPages, adminLimit = 20) {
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
      limit: adminLimit,
    }),
  );
  app.get(
    '/billing/admin/outbox/dead',
    listDeadRoute(billing, { admin: (ctx) => ctx.header('x-admin') === '1', limit: adminLimit }),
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
          // Провайдер — публичный порт: обычная Error, не TypeError.
          throw new Error('provider unavailable');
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

  it('сбой ответа провайдера (SyntaxError/пустой id/сумма) — это 502, а не 500', async () => {
    const base = createMemoryPaymentProvider({ secret: SECRET });
    const providerOf = (createPayment: PaymentProvider['createPayment']): PaymentProvider => ({
      createPayment,
      getPayment: (paymentId) => base.getPayment(paymentId),
      handleWebhook: (body, headers) => base.handleWebhook(body, headers),
    });
    const cases: readonly PaymentProvider[] = [
      providerOf(() => Promise.reject(new SyntaxError('Unexpected token < in JSON'))),
      providerOf(() => Promise.resolve({ paymentId: '   ', status: 'pending' })),
      providerOf(() => Promise.resolve({ paymentId: 'pay_1', status: 'pending', amount: 999 })),
    ];

    for (const provider of cases) {
      const app = appWith(freshBilling(provider));
      await app.fetch(jsonRequest('/billing/invoices', invoiceBody, { 'x-customer': 'c1' }));
      const response = await app.fetch(
        jsonRequest(
          '/billing/invoices/inv_http_1/payments',
          { attemptId: 'att_http_provider', returnUrl: '/return' },
          { 'x-customer': 'c1' },
        ),
      );
      expect(response.status).toBe(502);
      expect(await response.json()).toMatchObject({
        error: 'payment_provider_unavailable',
        retryWithSameAttemptId: true,
      });
    }
  });

  it('storage error → 500 с тем же retryWithSameAttemptId, не 502 провайдера', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(billingSchemaMigration.up);
    db.exec(billingOutboxDeadAtMigration.up);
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

  it('TypeError из store — тоже 500: тип ошибки не делает её провайдерской', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(billingSchemaMigration.up);
    db.exec(billingOutboxDeadAtMigration.up);
    const base = createSqliteBillingStore({ db });
    const failingStore = {
      ...base,
      beginPayment: () => Promise.reject(new TypeError('sqlite binding failed')),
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
        { attemptId: 'att_http_type', returnUrl: '/return' },
        { 'x-customer': 'c1' },
      ),
    );
    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: 'billing_internal_error' });
  });

  it('admin inbox/dead: x-next-cursor round-trip без потерь и дублей; тело — массив', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(billingSchemaMigration.up);
    db.exec(billingOutboxDeadAtMigration.up);
    const store = createSqliteBillingStore({ db });
    const billing = createBilling({
      store,
      provider: createMemoryPaymentProvider({ secret: SECRET }),
      providerName: 'memory',
      now: () => 1000,
    });

    for (const n of [1, 2, 3, 4] as const) {
      const id = `inv_page_${String(n)}`;
      const attemptId = `att_page_${String(n)}`;
      await billing.createInvoice({
        id,
        customerId: 'c1',
        currency: 'RUB',
        items: [{ description: 'A item', quantity: 1, unitAmountMinor: 1000 }],
      });
      const attempt = await billing.startPayment({
        invoiceId: id,
        attemptId,
        returnUrl: '/return',
      });
      await billing.apply({
        id: `evt_page_${String(n)}`,
        type: 'payment.succeeded',
        paymentId: attempt.providerPaymentId ?? '',
        amount: 1000,
        currency: 'RUB',
        metadata: {
          [BILLING_METADATA_INVOICE_ID]: id,
          [BILLING_METADATA_ATTEMPT_ID]: attemptId,
        },
      });
    }

    // Сначала умирают две строки; две следующие — уже между страницами.
    const due = await store.dueOutbox({ now: 1000, limit: 10 });
    expect(due).toHaveLength(4);
    for (const [index, row] of [due[2], due[3]].entries()) {
      await store.markOutboxFailed({
        id: row?.id ?? 0,
        attempts: 5,
        nextAttemptAt: 0,
        dead: true,
        error: `before-${String(index)}`,
        at: 1000,
      });
    }
    // Третья смерть до первой страницы: иначе nextCursor не выставляется.
    await store.markOutboxFailed({
      id: due[0]?.id ?? 0,
      attempts: 5,
      nextAttemptAt: 0,
      dead: true,
      error: 'mid-0',
      at: 900,
    });

    const app = appWith(billing, 2);
    const get = (path: string): Promise<Response> =>
      app.fetch(new Request(`http://billing.test${path}`, { headers: { 'x-admin': '1' } }));

    const inboxFirst = await get('/billing/admin/inbox');
    const inboxFirstCursor = inboxFirst.headers.get('x-next-cursor');
    expect(inboxFirst.status).toBe(200);
    expect(inboxFirstCursor).not.toBeNull();
    const inboxFirstBody = (await inboxFirst.json()) as { id: number }[];
    expect(Array.isArray(inboxFirstBody)).toBe(true);
    expect(inboxFirstBody).toHaveLength(2);

    const inboxSecond = await get(
      `/billing/admin/inbox?cursor=${encodeURIComponent(inboxFirstCursor ?? '')}`,
    );
    const inboxSecondBody = (await inboxSecond.json()) as { id: number }[];
    expect(inboxSecondBody).toHaveLength(2);
    expect(inboxSecond.headers.get('x-next-cursor')).toBeNull();
    const inboxIds = [...inboxFirstBody, ...inboxSecondBody].map((row) => row.id);
    expect(new Set(inboxIds).size).toBe(4);

    // Первая страница dead отдана; только теперь умирают оставшиеся две,
    // причём с меньшим wall-clock временем — порядок задаёт dead_seq.
    const deadFirst = await get('/billing/admin/outbox/dead');
    const deadFirstCursor = deadFirst.headers.get('x-next-cursor');
    expect(deadFirstCursor).not.toBeNull();
    const deadFirstBody = (await deadFirst.json()) as { id: number; lastError: string }[];
    expect(deadFirstBody).toHaveLength(2);
    expect(deadFirstBody.map((row) => row.lastError)).toEqual(['before-0', 'before-1']);

    for (const [index, row] of [due[1]].entries()) {
      await store.markOutboxFailed({
        id: row?.id ?? 0,
        attempts: 5,
        nextAttemptAt: 0,
        dead: true,
        error: `after-${String(index)}`,
        at: 500,
      });
    }

    const deadSecond = await get(
      `/billing/admin/outbox/dead?cursor=${encodeURIComponent(deadFirstCursor ?? '')}`,
    );
    const deadSecondBody = (await deadSecond.json()) as { id: number; lastError: string }[];
    expect(deadSecondBody.map((row) => row.lastError)).toEqual(['mid-0', 'after-0']);
    expect(deadSecond.headers.get('x-next-cursor')).toBeNull();
    expect(new Set([...deadFirstBody, ...deadSecondBody].map((row) => row.id)).size).toBe(4);

    const badCursor = await get('/billing/admin/inbox?cursor=broken');
    expect(badCursor.status).toBe(400);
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
