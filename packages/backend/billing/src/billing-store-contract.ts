import type { PaymentEvent } from '@angarika/payments';
import { describe, expect, it } from 'vitest';
import type { BillingStore, Invoice, PaymentAttempt } from './billing.js';
import { BILLING_METADATA_ATTEMPT_ID, BILLING_METADATA_INVOICE_ID } from './types.js';

export type BillingStoreFactory = () => BillingStore | Promise<BillingStore>;

function invoice(id = 'inv_1', totalMinor = 1000): Invoice {
  return {
    id,
    customerId: 'customer-host-1',
    currency: 'RUB',
    status: 'open',
    totalMinor,
    createdAt: 100,
    updatedAt: 100,
    items: [
      {
        id: `${id}:item:0`,
        invoiceId: id,
        position: 0,
        description: 'A item',
        quantity: 1,
        unitAmountMinor: totalMinor,
        amountMinor: totalMinor,
      },
    ],
  };
}

function succeededEvent(id = 'evt_1', invoiceId = 'inv_1', attemptId = 'att_1'): PaymentEvent {
  return {
    id,
    type: 'payment.succeeded',
    paymentId: 'pay_1',
    amount: 1000,
    currency: 'RUB',
    metadata: {
      [BILLING_METADATA_INVOICE_ID]: invoiceId,
      [BILLING_METADATA_ATTEMPT_ID]: attemptId,
    },
  };
}

function expectReady(result: Awaited<ReturnType<BillingStore['beginPayment']>>): PaymentAttempt {
  expect(result.kind).toBe('ready');
  if (result.kind !== 'ready') throw new Error('ожидался готовый к оплате attempt');
  return result.attempt;
}

/**
 * Контракт доменного BillingStore. Один и тот же сьют обязаны проходить
 * memory-эталон и SQLite-адаптер (а в будущем — любой другой адаптер).
 */
export function describeBillingStoreContract(label: string, factory: BillingStoreFactory): void {
  describe(`BillingStore contract: ${label}`, () => {
    it('создаёт счёт атомарно: дубль id не перезаписывает счёт', async () => {
      const store = await factory();

      expect(await store.createInvoice(invoice())).toBe(true);
      expect(await store.createInvoice(invoice())).toBe(false);
      await expect(store.getInvoice('inv_1')).resolves.toEqual(invoice());
      await expect(store.getInvoice('missing')).resolves.toBeUndefined();
    });

    it('startPayment-часть: beginPayment идемпотентен, complete фиксирует provider id один раз', async () => {
      const store = await factory();
      await store.createInvoice(invoice());

      const first = await store.beginPayment({
        invoiceId: 'inv_1',
        attemptId: 'att_1',
        provider: 'memory',
        now: 1000,
      });
      const attempt = expectReady(first);
      expect(attempt).toMatchObject({
        id: 'att_1',
        invoiceId: 'inv_1',
        provider: 'memory',
        idempotencyKey: 'billing:inv_1:att_1',
        amountMinor: 1000,
        currency: 'RUB',
        status: 'pending',
        createdAt: 1000,
        updatedAt: 1000,
      });

      const repeated = expectReady(
        await store.beginPayment({
          invoiceId: 'inv_1',
          attemptId: 'att_1',
          provider: 'memory',
          now: 1050,
        }),
      );
      expect(repeated).toEqual(attempt);

      const completed = await store.completePaymentAttempt({
        attemptId: 'att_1',
        providerPaymentId: 'pay_1',
        paymentUrl: '/payments/mock/pay_1',
        now: 1100,
      });
      expect(completed).toMatchObject({
        status: 'created',
        providerPaymentId: 'pay_1',
        paymentUrl: '/payments/mock/pay_1',
        updatedAt: 1100,
      });

      // Повтор с другим provider id не перезаписывает первый.
      const completedAgain = await store.completePaymentAttempt({
        attemptId: 'att_1',
        providerPaymentId: 'pay_2',
        now: 1200,
      });
      expect(completedAgain).toEqual(completed);

      const existing = await store.beginPayment({
        invoiceId: 'inv_1',
        attemptId: 'att_1',
        provider: 'memory',
        now: 1300,
      });
      expect(existing).toEqual({ kind: 'existing', attempt: completed });
    });

    it('beginPayment отклоняет чужие invoice/provider/amount и неплатёжеспособный счёт', async () => {
      const store = await factory();
      await store.createInvoice(invoice('inv_1'));
      await store.createInvoice(invoice('inv_2'));

      await expect(
        store.beginPayment({
          invoiceId: 'missing',
          attemptId: 'att_x',
          provider: 'memory',
          now: 1000,
        }),
      ).resolves.toEqual({ kind: 'rejected', reason: 'invoice_not_found' });

      await store.beginPayment({
        invoiceId: 'inv_1',
        attemptId: 'att_1',
        provider: 'memory',
        now: 1000,
      });
      await expect(
        store.beginPayment({
          invoiceId: 'inv_2',
          attemptId: 'att_1',
          provider: 'memory',
          now: 1000,
        }),
      ).resolves.toEqual({ kind: 'rejected', reason: 'attempt_invoice_mismatch' });
      await expect(
        store.beginPayment({
          invoiceId: 'inv_1',
          attemptId: 'att_1',
          provider: 'other',
          now: 1000,
        }),
      ).resolves.toEqual({ kind: 'rejected', reason: 'attempt_provider_mismatch' });
      await expect(
        store.beginPayment({
          invoiceId: 'inv_1',
          attemptId: 'att_1',
          provider: 'memory',
          amountMinor: 500,
          now: 1000,
        }),
      ).resolves.toEqual({ kind: 'rejected', reason: 'attempt_amount_mismatch' });
      await expect(
        store.beginPayment({
          invoiceId: 'inv_1',
          attemptId: 'att_2',
          provider: 'memory',
          amountMinor: 1001,
          now: 1000,
        }),
      ).resolves.toEqual({ kind: 'rejected', reason: 'amount_exceeds_invoice' });

      await store.completePaymentAttempt({
        attemptId: 'att_1',
        providerPaymentId: 'pay_1',
        now: 1100,
      });
      await store.applyEvent({
        event: succeededEvent(),
        provider: 'memory',
        rawBody: '{}',
        now: 1200,
      });
      await expect(
        store.beginPayment({
          invoiceId: 'inv_1',
          attemptId: 'att_2',
          provider: 'memory',
          now: 1300,
        }),
      ).resolves.toEqual({ kind: 'rejected', reason: 'invoice_not_payable' });
    });

    it('payment.succeeded: ровно один ledger, duplicate в inbox, outbox создан атомарно', async () => {
      const store = await factory();
      await store.createInvoice(invoice());
      expectReady(
        await store.beginPayment({
          invoiceId: 'inv_1',
          attemptId: 'att_1',
          provider: 'memory',
          now: 1000,
        }),
      );
      await store.completePaymentAttempt({
        attemptId: 'att_1',
        providerPaymentId: 'pay_1',
        now: 1100,
      });

      await expect(
        store.applyEvent({
          event: succeededEvent(),
          provider: 'memory',
          rawBody: '{"id":"evt_1"}',
          now: 2000,
        }),
      ).resolves.toBe('applied');
      await expect(
        store.applyEvent({
          event: succeededEvent(),
          provider: 'memory',
          rawBody: '{"id":"evt_1"}',
          now: 2001,
        }),
      ).resolves.toBe('duplicate');

      await expect(store.getInvoice('inv_1')).resolves.toMatchObject({
        status: 'paid',
        updatedAt: 2000,
      });
      const ledger = await store.listLedger('inv_1');
      expect(ledger).toHaveLength(1);
      expect(ledger[0]).toMatchObject({
        invoiceId: 'inv_1',
        attemptId: 'att_1',
        eventId: 'memory:evt_1',
        entryType: 'payment',
        amountMinor: 1000,
        currency: 'RUB',
        createdAt: 2000,
      });
      expect(await store.listLedger('other')).toEqual([]);

      const allInbox = await store.listInbox({ limit: 10 });
      expect(allInbox.map((entry) => entry.status)).toEqual(['applied', 'duplicate']);
      expect(allInbox[0]).toMatchObject({
        eventId: 'memory:evt_1',
        invoiceId: 'inv_1',
        attemptId: 'att_1',
        status: 'applied',
        reason: '',
        rawBody: '{"id":"evt_1"}',
      });
      expect(allInbox[1]).toMatchObject({
        status: 'duplicate',
        reason: 'already applied',
      });
      expect(allInbox[1]?.invoiceId).toBeUndefined();
      expect(await store.listInbox({ status: 'applied', limit: 10 })).toHaveLength(1);
      expect(await store.listInbox({ limit: 1 })).toHaveLength(1);

      const payments = await store.beginPayment({
        invoiceId: 'inv_1',
        attemptId: 'att_1',
        provider: 'memory',
        now: 2100,
      });
      expect(payments.kind).toBe('existing');
      if (payments.kind !== 'existing') throw new Error('ожидался existing attempt');
      expect(payments.attempt).toMatchObject({
        status: 'succeeded',
        providerPaymentId: 'pay_1',
      });

      const due = await store.dueOutbox({ now: 2000, limit: 10 });
      expect(due).toHaveLength(1);
      expect(due[0]).toMatchObject({
        effectKey: 'memory:evt_1:payment.succeeded',
        invoiceId: 'inv_1',
        inboxId: ledger[0]?.inboxId,
        effectType: 'payment.succeeded',
        attempts: 0,
        createdAt: 2000,
        payload: {
          invoiceId: 'inv_1',
          attemptId: 'att_1',
          paymentId: 'pay_1',
          amountMinor: 1000,
          currency: 'RUB',
        },
      });
    });

    it('pending/waiting не двигает ledger; дубликат waiting фиксируется, успех потом применяется', async () => {
      const store = await factory();
      await store.createInvoice(invoice());
      expectReady(
        await store.beginPayment({
          invoiceId: 'inv_1',
          attemptId: 'att_1',
          provider: 'memory',
          now: 1000,
        }),
      );
      await store.completePaymentAttempt({
        attemptId: 'att_1',
        providerPaymentId: 'pay_1',
        now: 1100,
      });
      const pending: PaymentEvent = {
        id: 'evt_pending',
        type: 'payment.pending',
        paymentId: 'pay_1',
        metadata: {
          [BILLING_METADATA_INVOICE_ID]: 'inv_1',
          [BILLING_METADATA_ATTEMPT_ID]: 'att_1',
        },
      };

      await expect(
        store.applyEvent({ event: pending, provider: 'memory', rawBody: '{}', now: 2000 }),
      ).resolves.toBe('applied');
      await expect(
        store.applyEvent({ event: pending, provider: 'memory', rawBody: '{}', now: 2001 }),
      ).resolves.toBe('duplicate');
      await expect(store.getInvoice('inv_1')).resolves.toMatchObject({ status: 'open' });
      expect(await store.listLedger('inv_1')).toEqual([]);
      const waitingInbox = await store.listInbox({ limit: 10 });
      expect(waitingInbox.map((entry) => [entry.status, entry.reason])).toEqual([
        ['waiting', ''],
        ['duplicate', 'already waiting'],
      ]);
      expect(await store.dueOutbox({ now: 3000, limit: 10 })).toEqual([]);

      await expect(
        store.applyEvent({
          event: succeededEvent(),
          provider: 'memory',
          rawBody: '{}',
          now: 2100,
        }),
      ).resolves.toBe('applied');
      await expect(store.getInvoice('inv_1')).resolves.toMatchObject({ status: 'paid' });
      expect(await store.listLedger('inv_1')).toHaveLength(1);
    });

    it('mismatch наблюдаем в inbox и не создаёт ledger/outbox', async () => {
      const store = await factory();
      await store.createInvoice(invoice());
      expectReady(
        await store.beginPayment({
          invoiceId: 'inv_1',
          attemptId: 'att_1',
          provider: 'memory',
          now: 1000,
        }),
      );
      const wrongAmount: PaymentEvent = { ...succeededEvent(), amount: 999 };

      await expect(
        store.applyEvent({
          event: wrongAmount,
          provider: 'memory',
          rawBody: '{"amount":999}',
          now: 2000,
        }),
      ).resolves.toBe('applied');
      await expect(
        store.applyEvent({
          event: wrongAmount,
          provider: 'memory',
          rawBody: '{"amount":999}',
          now: 2001,
        }),
      ).resolves.toBe('duplicate');

      const inbox = await store.listInbox({ limit: 10 });
      expect(inbox[0]).toMatchObject({
        status: 'mismatch',
        reason: 'amount_mismatch',
        invoiceId: 'inv_1',
        attemptId: 'att_1',
      });
      expect(inbox[1]).toMatchObject({ status: 'duplicate', reason: 'already mismatch' });
      expect(await store.listLedger('inv_1')).toEqual([]);
      expect(await store.dueOutbox({ now: 3000, limit: 10 })).toEqual([]);
      await expect(store.getInvoice('inv_1')).resolves.toMatchObject({ status: 'open' });
    });

    it('outbox: порядок per-invoice, retry только после срока, dead наблюдаем, delivered исчезает', async () => {
      const store = await factory();
      await store.createInvoice(invoice('inv_1', 1000));
      await store.createInvoice(invoice('inv_2', 1000));

      for (const [attemptId, amount] of [
        ['att_1', 500],
        ['att_2', 500],
      ] as const) {
        expectReady(
          await store.beginPayment({
            invoiceId: 'inv_1',
            attemptId,
            provider: 'memory',
            amountMinor: amount,
            now: 1000,
          }),
        );
        await store.completePaymentAttempt({
          attemptId,
          providerPaymentId: `pay_${attemptId}`,
          now: 1100,
        });
      }
      await store.applyEvent({
        event: {
          ...succeededEvent('evt_1', 'inv_1', 'att_1'),
          paymentId: 'pay_att_1',
          amount: 500,
        },
        provider: 'memory',
        rawBody: '{}',
        now: 2000,
      });
      await store.applyEvent({
        event: {
          ...succeededEvent('evt_2', 'inv_1', 'att_2'),
          paymentId: 'pay_att_2',
          amount: 500,
        },
        provider: 'memory',
        rawBody: '{}',
        now: 2001,
      });
      await expect(store.getInvoice('inv_1')).resolves.toMatchObject({
        status: 'paid',
        totalMinor: 1000,
      });

      // Оба эффекта inv_1 due, но первым возвращается только самый ранний.
      const firstDue = await store.dueOutbox({ now: 3000, limit: 10 });
      expect(firstDue).toHaveLength(1);
      const firstEffect = firstDue[0];
      if (firstEffect === undefined) throw new Error('ожидался первый outbox-эффект');
      expect(firstEffect.effectKey).toBe('memory:evt_1:payment.succeeded');
      expect(firstEffect.attempts).toBe(0);

      await store.markOutboxFailed({
        id: firstEffect.id,
        attempts: 1,
        nextAttemptAt: 3500,
        dead: false,
        error: 'temporary',
        at: 3400,
      });
      expect(await store.dueOutbox({ now: 3499, limit: 10 })).toEqual([]);
      const retried = await store.dueOutbox({ now: 3500, limit: 10 });
      expect(retried).toHaveLength(1);
      expect(retried[0]).toMatchObject({
        id: firstEffect.id,
        effectKey: firstEffect.effectKey,
        attempts: 1,
      });

      await store.markOutboxDelivered({ id: firstEffect.id, at: 3600 });
      const secondDue = await store.dueOutbox({ now: 3600, limit: 10 });
      expect(secondDue).toHaveLength(1);
      const secondEffect = secondDue[0];
      if (secondEffect === undefined) throw new Error('ожидался второй outbox-эффект');
      expect(secondEffect.effectKey).toBe('memory:evt_2:payment.succeeded');
      expect(secondEffect.id).not.toBe(firstEffect.id);
      await store.markOutboxDelivered({ id: secondEffect.id, at: 3700 });
      expect(await store.dueOutbox({ now: 5000, limit: 10 })).toEqual([]);

      // Отдельный счёт: доводим эффект до dead и проверяем наблюдаемость.
      expectReady(
        await store.beginPayment({
          invoiceId: 'inv_2',
          attemptId: 'att_b',
          provider: 'memory',
          now: 4000,
        }),
      );
      await store.completePaymentAttempt({
        attemptId: 'att_b',
        providerPaymentId: 'pay_b',
        now: 4100,
      });
      await store.applyEvent({
        event: {
          ...succeededEvent('evt_b', 'inv_2', 'att_b'),
          paymentId: 'pay_b',
        },
        provider: 'memory',
        rawBody: '{}',
        now: 4200,
      });
      const dueB = await store.dueOutbox({ now: 4300, limit: 10 });
      expect(dueB).toHaveLength(1);
      const effectB = dueB[0];
      if (effectB === undefined) throw new Error('ожидался outbox-эффект inv_2');
      await store.markOutboxFailed({
        id: effectB.id,
        attempts: 5,
        nextAttemptAt: 0,
        dead: true,
        error: 'permanent',
        at: 4300,
      });
      expect(await store.dueOutbox({ now: 5000, limit: 10 })).toEqual([]);
      const dead = await store.listDead({ limit: 10 });
      expect(dead).toHaveLength(1);
      expect(dead[0]).toMatchObject({
        id: effectB.id,
        effectKey: 'memory:evt_b:payment.succeeded',
        invoiceId: 'inv_2',
        effectType: 'payment.succeeded',
        attempts: 5,
        lastError: 'permanent',
        payload: {
          invoiceId: 'inv_2',
          attemptId: 'att_b',
          paymentId: 'pay_b',
          amountMinor: 1000,
          currency: 'RUB',
        },
      });
    });

    it('пагинация: cursor не теряет и не дублирует строки, empty/limit/nextCursor согласованы', async () => {
      const store = await factory();
      for (const id of ['inv_p1', 'inv_p2', 'inv_p3']) {
        await store.createInvoice(invoice(id));
        expectReady(
          await store.beginPayment({
            invoiceId: id,
            attemptId: `att_${id}`,
            provider: 'memory',
            now: 1000,
          }),
        );
        await store.completePaymentAttempt({
          attemptId: `att_${id}`,
          providerPaymentId: `pay_${id}`,
          now: 1100,
        });
        await store.applyEvent({
          event: {
            ...succeededEvent(`evt_${id}`, id, `att_${id}`),
            paymentId: `pay_${id}`,
          },
          provider: 'memory',
          rawBody: '{}',
          now: 1200,
        });
      }

      const first = await store.listInboxPage({ limit: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).toBeDefined();
      const second = await store.listInboxPage({ limit: 2, cursor: first.nextCursor ?? '' });
      expect(second.items).toHaveLength(1);
      expect(second.nextCursor).toBeUndefined();
      const ids = [...first.items, ...second.items].map((entry) => entry.id);
      expect(new Set(ids).size).toBe(3);
      expect([...ids].sort((left, right) => left - right)).toEqual(ids);

      // Фильтр по статусу сохраняется между страницами.
      const appliedFirst = await store.listInboxPage({ status: 'applied', limit: 2 });
      expect(appliedFirst.items.every((entry) => entry.status === 'applied')).toBe(true);
      expect((await store.listInboxPage({ status: 'duplicate', limit: 2 })).items).toEqual([]);

      const ledgerFirst = await store.listLedgerPage({ limit: 2 });
      expect(ledgerFirst.items).toHaveLength(2);
      const ledgerSecond = await store.listLedgerPage({
        limit: 2,
        cursor: ledgerFirst.nextCursor ?? '',
      });
      expect(ledgerSecond.items).toHaveLength(1);
      expect(ledgerSecond.nextCursor).toBeUndefined();
      expect([...ledgerFirst.items, ...ledgerSecond.items].map((entry) => entry.invoiceId)).toEqual(
        ['inv_p1', 'inv_p2', 'inv_p3'],
      );
      expect(await store.listLedgerPage({ invoiceId: 'inv_p2', limit: 10 })).toMatchObject({
        items: [{ invoiceId: 'inv_p2' }],
      });

      const deadPage = await store.listDeadPage({ limit: 10 });
      expect(deadPage.items).toEqual([]);
      expect(deadPage.nextCursor).toBeUndefined();
      await expect(store.listInboxPage({ limit: 1, cursor: 'not-a-cursor' })).rejects.toThrow(
        /cursor/u,
      );
    });

    it('dead-пагинация идёт по монотонной смерти: письмо, умершее между страницами, не теряется', async () => {
      const store = await factory();
      const invoices = ['inv_d1', 'inv_d2', 'inv_d3', 'inv_d4'];
      for (const id of invoices) {
        await store.createInvoice(invoice(id));
        expectReady(
          await store.beginPayment({
            invoiceId: id,
            attemptId: `att_${id}`,
            provider: 'memory',
            now: 1000,
          }),
        );
        await store.completePaymentAttempt({
          attemptId: `att_${id}`,
          providerPaymentId: `pay_${id}`,
          now: 1100,
        });
        await store.applyEvent({
          event: { ...succeededEvent(`evt_${id}`, id, `att_${id}`), paymentId: `pay_${id}` },
          provider: 'memory',
          rawBody: '{}',
          now: 1200,
        });
      }

      const due = await store.dueOutbox({ now: 1200, limit: 10 });
      expect(due).toHaveLength(4);

      // Сначала умирают d3 и d4 (seq 1,2).
      for (const [index, effect] of [due[2], due[3]].entries()) {
        await store.markOutboxFailed({
          id: effect?.id ?? 0,
          attempts: 5,
          nextAttemptAt: 0,
          dead: true,
          error: `before-${String(index)}`,
          at: 1000,
        });
      }

      // Третья смерть — до первой страницы, чтобы nextCursor был непустым.
      await store.markOutboxFailed({
        id: due[0]?.id ?? 0,
        attempts: 5,
        nextAttemptAt: 0,
        dead: true,
        error: 'mid-0',
        at: 900,
      });

      const first = await store.listDeadPage({ limit: 2 });
      expect(first.items).toHaveLength(2);
      expect(first.nextCursor).toBeDefined();
      let cursor = first.nextCursor;
      const seen = [...first.items];

      // Последняя смерть — уже после выдачи первой страницы, причём с
      // меньшим wall-clock временем: порядок задаёт dead_seq, не часы.
      await store.markOutboxFailed({
        id: due[1]?.id ?? 0,
        attempts: 5,
        nextAttemptAt: 0,
        dead: true,
        error: 'after-0',
        at: 500,
      });

      for (let page = 0; page < 3; page += 1) {
        if (cursor === undefined) break;
        const next = await store.listDeadPage({ limit: 2, cursor });
        seen.push(...next.items);
        cursor = next.nextCursor;
      }

      expect(seen.map((entry) => entry.lastError)).toEqual([
        'before-0',
        'before-1',
        'mid-0',
        'after-0',
      ]);
      expect(new Set(seen.map((entry) => entry.id)).size).toBe(4);
      expect(cursor).toBeUndefined();

      const allDead = await store.listDead({ limit: 10 });
      expect(allDead.map((entry) => entry.id)).toEqual(seen.map((entry) => entry.id));
    });

    it('курсор dead отклоняет нечисловые и неканонические значения', async () => {
      const store = await factory();

      await expect(store.listDeadPage({ limit: 1, cursor: 'billing-dead:abc:1' })).rejects.toThrow(
        /cursor/u,
      );
      const valid = Buffer.from('billing-dead:1:1', 'utf8').toString('base64url');
      await expect(store.listDeadPage({ limit: 1, cursor: `${valid}AA` })).rejects.toThrow(
        /cursor/u,
      );
    });
  });
}
