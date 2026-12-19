import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { describe, expect, it } from 'vitest';
import { createMemoryPaymentProvider } from '@angarika/payments';
import { describePaymentEventConsumerContract } from '@angarika/payments/testing';
import type {
  CreatePaymentInput,
  PaymentEvent,
  PaymentProvider,
  PaymentSnapshot,
} from '@angarika/payments';
import { createBilling, type Billing } from './billing.js';
import { billingOutboxDeadAtMigration, billingSchemaMigration } from './migrations.js';
import { createSqliteBillingStore } from './sqlite-store.js';

const SECRET = 'billing-test-secret-123';

function freshDb(): DatabaseSync {
  const db = new DatabaseSync(':memory:');
  db.exec('PRAGMA foreign_keys = ON');
  db.exec(billingSchemaMigration.up);
  db.exec(billingOutboxDeadAtMigration.up);
  return db;
}

interface CountingProvider {
  readonly provider: PaymentProvider;
  readonly calls: readonly CreatePaymentInput[];
  readonly responses: readonly PaymentSnapshot[];
}

function countingProvider(): CountingProvider {
  const base = createMemoryPaymentProvider({ secret: SECRET });
  const calls: CreatePaymentInput[] = [];
  const responses: PaymentSnapshot[] = [];
  const provider: PaymentProvider = {
    async createPayment(input) {
      calls.push(input);
      const snapshot = await base.createPayment(input);
      responses.push(snapshot);
      return snapshot;
    },
    getPayment: (paymentId) => base.getPayment(paymentId),
    handleWebhook: (body, headers) => base.handleWebhook(body, headers),
  };
  return { provider, calls, responses };
}

function makeBilling(
  db: DatabaseSync,
  provider: PaymentProvider,
  options: {
    readonly now?: () => number;
    readonly maxOutboxAttempts?: number;
    readonly outboxRetryDelayMs?: number;
  } = {},
): Billing {
  return createBilling({
    store: createSqliteBillingStore({ db }),
    provider,
    providerName: 'memory',
    now: options.now ?? (() => 1000),
    ...(options.maxOutboxAttempts === undefined
      ? {}
      : { maxOutboxAttempts: options.maxOutboxAttempts }),
    ...(options.outboxRetryDelayMs === undefined
      ? {}
      : { outboxRetryDelayMs: options.outboxRetryDelayMs }),
  });
}

async function issueInvoice(billing: Billing, id = 'inv_1'): Promise<void> {
  await billing.createInvoice({
    id,
    customerId: 'customer-host-1',
    currency: 'RUB',
    items: [{ description: 'A item', quantity: 2, unitAmountMinor: 500 }],
  });
}

function succeededEvent(overrides: Partial<PaymentEvent> = {}): PaymentEvent {
  return {
    id: 'evt_1',
    type: 'payment.succeeded',
    paymentId: 'pay_1',
    amount: 1000,
    currency: 'RUB',
    metadata: { billingInvoiceId: 'inv_1', billingAttemptId: 'att_1' },
    ...overrides,
  };
}

describe('createBilling: счета и startPayment', () => {
  it('createInvoice проверяет валюту/строки и возвращает закрытый статус open', async () => {
    const db = freshDb();
    const billing = makeBilling(db, countingProvider().provider);

    const invoice = await billing.createInvoice({
      id: 'inv_1',
      customerId: 'customer-host-1',
      currency: 'RUB',
      items: [{ description: 'A item', quantity: 2, unitAmountMinor: 500 }],
    });
    expect(invoice).toMatchObject({
      id: 'inv_1',
      customerId: 'customer-host-1',
      currency: 'RUB',
      status: 'open',
      totalMinor: 1000,
    });
    expect(invoice.items).toHaveLength(1);
    expect(invoice.items[0]).toMatchObject({
      quantity: 2,
      unitAmountMinor: 500,
      amountMinor: 1000,
    });
    await expect(billing.getInvoice('missing')).resolves.toBeUndefined();

    await expect(
      billing.createInvoice({ customerId: 'c', currency: 'rub', items: [] }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      billing.createInvoice({
        customerId: 'c',
        currency: 'RUB',
        items: [{ description: 'bad', quantity: 1.5, unitAmountMinor: 10 }],
      }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      billing.createInvoice({
        customerId: 'c',
        currency: 'RUB',
        items: [{ description: 'zero', quantity: 1, unitAmountMinor: 0 }],
      }),
    ).rejects.toBeInstanceOf(RangeError);
    await expect(
      billing.createInvoice({
        customerId: 'c',
        currency: 'RUB',
        items: [{ description: 'decimal', quantity: 1, unitAmountMinor: 10.5 }],
      }),
    ).rejects.toBeInstanceOf(RangeError);
  });

  it('invoiceId уникален: повторный и параллельный createInvoice не создают второй счёт', async () => {
    const db = freshDb();
    const billing = makeBilling(db, countingProvider().provider);
    const input = {
      id: 'inv_unique',
      customerId: 'customer-host-1',
      currency: 'RUB',
      items: [{ description: 'A item', quantity: 1, unitAmountMinor: 500 }],
    };
    const results = await Promise.allSettled([
      billing.createInvoice(input),
      billing.createInvoice(input),
    ]);
    expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
    const row = db
      .prepare("SELECT COUNT(*) AS count FROM billing_invoices WHERE id = 'inv_unique'")
      .get() as { readonly count: number };
    expect(row.count).toBe(1);
  });

  it('startPayment идемпотентен по attemptId и передаёт metadata в провайдер', async () => {
    const db = freshDb();
    const counted = countingProvider();
    const billing = makeBilling(db, counted.provider);
    await issueInvoice(billing);

    const first = await billing.startPayment({
      invoiceId: 'inv_1',
      attemptId: 'att_1',
      returnUrl: '/return',
    });
    expect(first).toMatchObject({
      id: 'att_1',
      invoiceId: 'inv_1',
      provider: 'memory',
      idempotencyKey: 'billing:inv_1:att_1',
      amountMinor: 1000,
      currency: 'RUB',
      status: 'created',
      providerPaymentId: 'pay_1',
      paymentUrl: '/payments/mock/pay_1',
    });
    expect(counted.calls).toHaveLength(1);
    expect(counted.calls[0]).toMatchObject({
      amount: 1000,
      currency: 'RUB',
      idempotencyKey: 'billing:inv_1:att_1',
      metadata: { billingInvoiceId: 'inv_1', billingAttemptId: 'att_1' },
    });
    const providerSnapshot = await counted.provider.getPayment('pay_1');
    expect(providerSnapshot.metadata).toEqual({
      billingInvoiceId: 'inv_1',
      billingAttemptId: 'att_1',
    });

    const repeated = await billing.startPayment({
      invoiceId: 'inv_1',
      attemptId: 'att_1',
      returnUrl: '/return',
    });
    expect(repeated).toEqual(first);
    expect(counted.calls).toHaveLength(1);
  });

  it('сбой между createPayment и txn₂ восстанавливается тем же attemptId и ключом', async () => {
    const db = freshDb();
    const counted = countingProvider();
    const billing = makeBilling(db, counted.provider);
    await issueInvoice(billing);
    const row = db.prepare('SELECT 1').get();
    expect(row).toBeDefined();
    db.exec(
      `CREATE TRIGGER billing_test_fail_txn2
       BEFORE UPDATE ON billing_payment_attempts
       WHEN OLD.provider_payment_id IS NULL
       BEGIN SELECT RAISE(ABORT, 'txn2 fail'); END;`,
    );

    await expect(
      billing.startPayment({ invoiceId: 'inv_1', attemptId: 'att_2', returnUrl: '/return' }),
    ).rejects.toThrow(/txn2 fail/u);
    expect(counted.calls).toHaveLength(1);
    expect(counted.responses).toHaveLength(1);
    const pending = db
      .prepare(
        "SELECT status, provider_payment_id FROM billing_payment_attempts WHERE id = 'att_2'",
      )
      .get() as { readonly status: string; readonly provider_payment_id: string | null };
    expect(pending).toEqual({ status: 'pending', provider_payment_id: null });

    db.exec('DROP TRIGGER billing_test_fail_txn2');
    const recovered = await billing.startPayment({
      invoiceId: 'inv_1',
      attemptId: 'att_2',
      returnUrl: '/return',
    });
    expect(counted.calls).toHaveLength(2);
    expect(counted.calls[0]?.idempotencyKey).toBe(counted.calls[1]?.idempotencyKey);
    expect(counted.responses[0]?.paymentId).toBe(counted.responses[1]?.paymentId);
    expect(recovered.providerPaymentId).toBe(counted.responses[0]?.paymentId);
    expect(recovered.status).toBe('created');
  });
});

describe('createBilling: inbox, ledger и outbox', () => {
  it('payment.succeeded применяется атомарно ровно один раз; duplicate не дублирует ledger', async () => {
    const db = freshDb();
    const billing = makeBilling(db, countingProvider().provider);
    await issueInvoice(billing);
    await billing.startPayment({ invoiceId: 'inv_1', attemptId: 'att_1', returnUrl: '/return' });
    const event = succeededEvent();

    await expect(billing.apply(event)).resolves.toBe('applied');
    await expect(billing.getInvoice('inv_1')).resolves.toMatchObject({ status: 'paid' });
    const ledger = await billing.listLedger('inv_1');
    expect(ledger).toHaveLength(1);
    expect(ledger[0]).toMatchObject({
      invoiceId: 'inv_1',
      attemptId: 'att_1',
      eventId: 'memory:evt_1',
      entryType: 'payment',
      amountMinor: 1000,
      currency: 'RUB',
    });
    const inbox = await billing.listInbox();
    expect(inbox).toHaveLength(1);
    expect(inbox[0]).toMatchObject({
      eventId: 'memory:evt_1',
      providerEventId: 'evt_1',
      status: 'applied',
      invoiceId: 'inv_1',
      attemptId: 'att_1',
      rawBody: JSON.stringify(event),
    });

    await expect(billing.apply(event)).resolves.toBe('duplicate');
    expect(await billing.listLedger('inv_1')).toHaveLength(1);
    expect(await billing.listInbox({ status: 'duplicate' })).toHaveLength(1);
    expect(await billing.listInbox({ status: 'applied' })).toHaveLength(1);

    const seen: string[] = [];
    const firstPoll = await billing.pollOutbox({
      handler: (effect) => {
        seen.push(effect.effectKey);
      },
    });
    expect(firstPoll).toEqual({ delivered: 1, failed: 0, dead: 0 });
    expect(seen).toEqual(['memory:evt_1:payment.succeeded']);
    expect((await billing.listLedger('inv_1'))[0]?.eventId).toBe('memory:evt_1');
    const secondPoll = await billing.pollOutbox({
      handler: (effect) => {
        seen.push(effect.effectKey);
      },
    });
    expect(secondPoll).toEqual({ delivered: 0, failed: 0, dead: 0 });
    expect(seen).toHaveLength(1);
  });

  it('metadata/сумма/валюта mismatch — terminal-pending с причиной, без ledger', async () => {
    const db = freshDb();
    const billing = makeBilling(db, countingProvider().provider);
    await issueInvoice(billing);
    await billing.startPayment({ invoiceId: 'inv_1', attemptId: 'att_1', returnUrl: '/return' });

    await expect(billing.apply(succeededEvent({ id: 'evt_amount', amount: 999 }))).resolves.toBe(
      'applied',
    );
    await expect(
      billing.apply({
        id: 'evt_missing_meta',
        type: 'payment.succeeded',
        paymentId: 'pay_1',
        amount: 1000,
        currency: 'RUB',
      }),
    ).resolves.toBe('applied');

    expect(await billing.listLedger('inv_1')).toHaveLength(0);
    expect(await billing.getInvoice('inv_1')).toMatchObject({ status: 'open' });
    const mismatches = await billing.listInbox({ status: 'mismatch' });
    expect(mismatches.map((row) => row.reason)).toEqual(['amount_mismatch', 'missing_metadata']);
    expect(mismatches[0]).toMatchObject({
      eventId: 'memory:evt_amount',
      invoiceId: 'inv_1',
      attemptId: 'att_1',
    });
    expect(mismatches[1]?.eventId).toBe('memory:evt_missing_meta');
  });

  it('pending/awaiting_capture — waiting: дубликат гасится, успешное событие позже применяется', async () => {
    const db = freshDb();
    const billing = makeBilling(db, countingProvider().provider);
    await issueInvoice(billing);
    await billing.startPayment({ invoiceId: 'inv_1', attemptId: 'att_1', returnUrl: '/return' });
    const pending = succeededEvent({ id: 'evt_pending', type: 'payment.pending' });

    await expect(billing.apply(pending)).resolves.toBe('applied');
    await expect(billing.apply(pending)).resolves.toBe('duplicate');
    const waiting = await billing.listInbox({ status: 'waiting' });
    expect(waiting).toHaveLength(1);
    expect(waiting[0]).toMatchObject({ eventId: 'memory:evt_pending', status: 'waiting' });
    expect(await billing.listLedger('inv_1')).toHaveLength(0);
    expect(await billing.getInvoice('inv_1')).toMatchObject({ status: 'open' });
    expect(await billing.listInbox({ status: 'duplicate' })).toHaveLength(1);

    await expect(billing.apply(succeededEvent({ id: 'evt_done' }))).resolves.toBe('applied');
    expect(await billing.getInvoice('inv_1')).toMatchObject({ status: 'paid' });
    expect(await billing.listLedger('inv_1')).toHaveLength(1);
    expect(await billing.listInbox({ status: 'waiting' })).toHaveLength(1);
  });

  it('параллельные apply одного события: один applied, один duplicate, один ledger', async () => {
    const db = freshDb();
    const billing = makeBilling(db, countingProvider().provider);
    await issueInvoice(billing);
    await billing.startPayment({ invoiceId: 'inv_1', attemptId: 'att_1', returnUrl: '/return' });
    const event = succeededEvent({ id: 'evt_race_apply' });

    const results = await Promise.all([billing.apply(event), billing.apply(event)]);

    expect(results.sort()).toEqual(['applied', 'duplicate']);
    expect(await billing.listLedger('inv_1')).toHaveLength(1);
    expect(await billing.listInbox({ status: 'applied' })).toHaveLength(1);
    expect(await billing.listInbox({ status: 'duplicate' })).toHaveLength(1);
  });

  it('pollOutbox отвергает нецелый now(), а не теряет ошибку handler-а', async () => {
    const db = new DatabaseSync(':memory:');
    db.exec(billingSchemaMigration.up);
    db.exec(billingOutboxDeadAtMigration.up);
    try {
      const billing = makeBilling(db, createMemoryPaymentProvider({ secret: SECRET }), {
        now: () => 1.5,
      });
      await expect(billing.pollOutbox({ handler: () => Promise.resolve() })).rejects.toThrow(
        /неотрицательное целое/u,
      );
    } finally {
      db.close();
    }
  });

  it('рестарт SQLite: invoice/ledger/inbox сохраняются, повтор события — duplicate', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'angarika-billing-restart-'));
    const path = join(directory, 'app.sqlite');
    try {
      const provider = createMemoryPaymentProvider({ secret: SECRET });
      const firstDb = new DatabaseSync(path);
      firstDb.exec('PRAGMA foreign_keys = ON');
      firstDb.exec(billingSchemaMigration.up);
      firstDb.exec(billingOutboxDeadAtMigration.up);
      const first = makeBilling(firstDb, provider);
      await issueInvoice(first);
      await first.startPayment({ invoiceId: 'inv_1', attemptId: 'att_1', returnUrl: '/return' });
      const event = succeededEvent({ id: 'evt_restart' });
      await first.apply(event);
      firstDb.close();

      const secondDb = new DatabaseSync(path);
      secondDb.exec('PRAGMA foreign_keys = ON');
      const second = makeBilling(secondDb, provider);
      expect(await second.getInvoice('inv_1')).toMatchObject({ status: 'paid' });
      expect(await second.listLedger('inv_1')).toHaveLength(1);
      await expect(second.apply(event)).resolves.toBe('duplicate');
      expect(await second.listLedger('inv_1')).toHaveLength(1);
      secondDb.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('рестарт SQLite: pending outbox подбирается после reopen ровно один раз', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'angarika-billing-outbox-restart-'));
    const path = join(directory, 'app.sqlite');
    try {
      const provider = createMemoryPaymentProvider({ secret: SECRET });
      const firstDb = new DatabaseSync(path);
      firstDb.exec(billingSchemaMigration.up);
      firstDb.exec(billingOutboxDeadAtMigration.up);
      const first = makeBilling(firstDb, provider);
      await issueInvoice(first);
      await first.startPayment({ invoiceId: 'inv_1', attemptId: 'att_1', returnUrl: '/return' });
      const event = succeededEvent({ id: 'evt_outbox_restart' });
      await first.apply(event);
      firstDb.close();

      const secondDb = new DatabaseSync(path);
      const second = makeBilling(secondDb, provider);
      const foreignKeys = secondDb.prepare('PRAGMA foreign_keys').get() as {
        readonly foreign_keys: number;
      };
      expect(foreignKeys.foreign_keys).toBe(1);
      const deliveredKeys = new Set<string>();
      const calls: string[] = [];
      const handler = (effect: { readonly effectKey: string }): void => {
        if (deliveredKeys.has(effect.effectKey)) throw new Error('duplicate effect');
        deliveredKeys.add(effect.effectKey);
        calls.push(effect.effectKey);
      };

      await expect(second.pollOutbox({ handler })).resolves.toEqual({
        delivered: 1,
        failed: 0,
        dead: 0,
      });
      await expect(second.pollOutbox({ handler })).resolves.toEqual({
        delivered: 0,
        failed: 0,
        dead: 0,
      });
      expect(calls).toEqual(['memory:evt_outbox_restart:payment.succeeded']);
      secondDb.close();
    } finally {
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it('ошибка хранилища откатывает эффект; после повтора событие применяется', async () => {
    const db = freshDb();
    const billing = makeBilling(db, countingProvider().provider);
    await issueInvoice(billing);
    await billing.startPayment({ invoiceId: 'inv_1', attemptId: 'att_1', returnUrl: '/return' });
    const event = succeededEvent({ id: 'evt_retry' });
    db.exec(
      `CREATE TRIGGER billing_test_fail_inbox
       BEFORE INSERT ON billing_inbox_events
       BEGIN SELECT RAISE(ABORT, 'inbox down'); END;`,
    );
    await expect(billing.apply(event)).rejects.toThrow(/inbox down/u);
    expect(await billing.listLedger('inv_1')).toHaveLength(0);
    expect(await billing.listInbox()).toHaveLength(0);
    db.exec('DROP TRIGGER billing_test_fail_inbox');

    await expect(billing.apply(event)).resolves.toBe('applied');
    expect(await billing.getInvoice('inv_1')).toMatchObject({ status: 'paid' });
    expect(await billing.listLedger('inv_1')).toHaveLength(1);
  });

  it('outbox: порядок per-invoice, отложенный retry и повторная доставка только после next_attempt_at', async () => {
    let clock = 1000;
    const db = freshDb();
    const billing = makeBilling(db, countingProvider().provider, {
      now: () => clock,
      maxOutboxAttempts: 2,
      outboxRetryDelayMs: 10,
    });
    await issueInvoice(billing);
    await billing.startPayment({ invoiceId: 'inv_1', attemptId: 'att_1', returnUrl: '/return' });
    await billing.apply(succeededEvent({ id: 'evt_1' }));
    db.prepare(
      `INSERT INTO billing_outbox
        (effect_key, invoice_id, inbox_id, effect_type, payload_json, status, attempts, next_attempt_at, created_at)
       VALUES ('memory:evt_1:payment.succeeded:extra', 'inv_1', NULL, 'extra', '{}', 'pending', 0, 0, ?)`,
    ).run(clock);
    const calls: string[] = [];
    const handler = (effect: { readonly effectKey: string }): void => {
      calls.push(effect.effectKey);
      if (calls.length === 1) throw new Error('smtp down');
    };

    await expect(billing.pollOutbox({ handler })).resolves.toEqual({
      delivered: 0,
      failed: 1,
      dead: 0,
    });
    expect(calls).toEqual(['memory:evt_1:payment.succeeded']);
    await expect(billing.pollOutbox({ handler })).resolves.toEqual({
      delivered: 0,
      failed: 0,
      dead: 0,
    });
    expect(calls).toHaveLength(1);

    clock = 1010;
    await expect(billing.pollOutbox({ handler })).resolves.toEqual({
      delivered: 2,
      failed: 0,
      dead: 0,
    });
    expect(calls).toEqual([
      'memory:evt_1:payment.succeeded',
      'memory:evt_1:payment.succeeded',
      'memory:evt_1:payment.succeeded:extra',
    ]);
    const outbox = db
      .prepare('SELECT status, attempts, delivered_at FROM billing_outbox ORDER BY id')
      .all() as unknown as readonly {
      status: string;
      attempts: number;
      delivered_at: number | null;
    }[];
    expect(outbox.map((row) => row.status)).toEqual(['delivered', 'delivered']);
    expect(outbox.every((row) => row.delivered_at !== null)).toBe(true);
  });

  it('outbox dead наблюдаем через listDead: причина и число попыток не теряются', async () => {
    let clock = 1000;
    const db = freshDb();
    const billing = makeBilling(db, countingProvider().provider, {
      now: () => clock,
      maxOutboxAttempts: 1,
      outboxRetryDelayMs: 10,
    });
    await issueInvoice(billing);
    await billing.startPayment({ invoiceId: 'inv_1', attemptId: 'att_1', returnUrl: '/return' });
    await billing.apply(succeededEvent({ id: 'evt_dead' }));
    let calls = 0;
    const handler = (): void => {
      calls += 1;
      throw new Error('smtp down');
    };

    await expect(billing.pollOutbox({ handler })).resolves.toEqual({
      delivered: 0,
      failed: 1,
      dead: 1,
    });
    expect(calls).toBe(1);
    await expect(billing.pollOutbox({ handler })).resolves.toEqual({
      delivered: 0,
      failed: 0,
      dead: 0,
    });
    expect(calls).toBe(1);
    const dead = await billing.listDead();
    expect(dead).toHaveLength(1);
    expect(dead[0]).toMatchObject({
      effectKey: 'memory:evt_dead:payment.succeeded',
      invoiceId: 'inv_1',
      effectType: 'payment.succeeded',
      attempts: 1,
      lastError: 'smtp down',
    });
    clock += 1000;
  });
});

describePaymentEventConsumerContract(() => makeBilling(freshDb(), countingProvider().provider));
