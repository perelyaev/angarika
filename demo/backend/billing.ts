import { randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import type { App } from '@angarika/core';
import {
  billingSchemaMigration,
  createBilling,
  type Billing,
  type BillingOutboxEffect,
  type PollOutboxResult,
} from '@angarika/billing';
import {
  createInvoiceRoute,
  getInvoiceRoute,
  listDeadRoute,
  listInboxRoute,
  startPaymentRoute,
} from '@angarika/billing/http';
import { MigrationRunner } from '@angarika/migrations';
import {
  createMemoryPaymentProvider,
  createPaymentWebhookRoute,
  type MemoryPaymentProvider,
  type PaymentEvent,
} from '@angarika/payments';
import { createSqliteQueue, type SqliteQueue } from '@angarika/queue-sqlite';
import { createSqliteMigrationStore } from '@angarika/storage-sqlite';

export interface DemoBillingRuntimeOptions {
  readonly billingPath: string;
  readonly queuePath: string;
  /** Если не передан — PAYMENTS_WEBHOOK_SECRET, иначе эфемерный секрет с логом. */
  readonly secret?: string;
  /** 0 отключает фоновый poll (тесты вызывают pollOnce детерминированно). */
  readonly pollIntervalMs?: number;
  readonly onOutboxEffect?: (effect: BillingOutboxEffect) => void | Promise<void>;
  readonly log?: (message: string) => void;
}

export interface DemoBillingRuntime {
  readonly billing: Billing;
  readonly provider: MemoryPaymentProvider;
  readonly queue: SqliteQueue;
  readonly webhookSecret: string;
  pollOnce(): Promise<PollOutboxResult>;
  close(): Promise<void>;
}

/**
 * Первый живой потребитель связки payments → queue → billing.
 *
 * webhook отдаёт 200 только после durable enqueue; queue worker применяет
 * PaymentEvent через billing.apply (inbox гасит redelivery) и делает ack
 * очереди только после commit. Outbox-эффекты доставляет pollOutbox.
 */
export async function createDemoBillingRuntime(
  options: DemoBillingRuntimeOptions,
): Promise<DemoBillingRuntime> {
  const log =
    options.log ??
    ((message: string): void => {
      console.log(message);
    });
  mkdirSync(dirname(options.billingPath), { recursive: true });
  mkdirSync(dirname(options.queuePath), { recursive: true });

  const store = createSqliteMigrationStore({ path: options.billingPath });
  try {
    await new MigrationRunner({
      store,
      migrations: [billingSchemaMigration],
    }).migrate();
  } finally {
    store.close();
  }

  let secret = options.secret ?? process.env.PAYMENTS_WEBHOOK_SECRET;
  if (secret === undefined || secret.trim() === '') {
    secret = randomBytes(32).toString('hex');
    log(
      'demo billing: PAYMENTS_WEBHOOK_SECRET не задан; сгенерирован эфемерный секрет memory-provider: ' +
        secret,
    );
  }

  const db = new DatabaseSync(options.billingPath);
  const provider = createMemoryPaymentProvider({ secret });
  const billing = createBilling({ db, provider, providerName: 'memory' });
  const queue = createSqliteQueue({ filename: options.queuePath });
  const pollIntervalMs = options.pollIntervalMs ?? 1000;
  const handleEffect =
    options.onOutboxEffect ??
    ((effect: BillingOutboxEffect): void => {
      log(`demo billing: outbox delivered ${effect.effectType} ${effect.effectKey}`);
    });

  const consumerDone = queue.consume(async (task) => {
    if (task.name === 'payment.event') {
      await billing.apply(task.payload as PaymentEvent);
    }
    // demo enqueue'ит только payment.event; при появлении второго типа задач
    // здесь нужна явная ветка/обработчик, а не молчаливый пропуск.
  });
  void consumerDone.catch((error: unknown) => {
    log(
      'demo billing: queue consumer stopped: ' +
        (error instanceof Error ? error.message : String(error)),
    );
  });

  const pollOnce = (): Promise<PollOutboxResult> => billing.pollOutbox({ handler: handleEffect });
  let timer: NodeJS.Timeout | undefined;
  if (pollIntervalMs > 0) {
    timer = setInterval(() => {
      void pollOnce().catch((error: unknown) => {
        log(
          'demo billing: outbox poll failed: ' +
            (error instanceof Error ? error.message : String(error)),
        );
      });
    }, pollIntervalMs);
    timer.unref();
  }

  let closing: Promise<void> | undefined;
  return {
    billing,
    provider,
    queue,
    webhookSecret: secret,
    pollOnce,
    close: () => {
      closing ??= (async () => {
        if (timer !== undefined) clearInterval(timer);
        await queue.close();
        await consumerDone.catch(() => undefined);
        db.close();
      })();
      return closing;
    },
  };
}

/**
 * Монтирует demo-маршруты на уже созданный demo app. Админом считается
 * principal с ролью admin (в demo это DEMO_TOKEN); admin-роуты отдают сырые
 * события — это публичное демо, не production-панель.
 */
export function mountDemoBilling(app: App, runtime: DemoBillingRuntime): void {
  const customerId = (ctx: Parameters<Parameters<typeof createInvoiceRoute>[1]['customerId']>[0]) =>
    ctx.principal?.id;
  const canAccessInvoice = (
    ctx: Parameters<Parameters<typeof getInvoiceRoute>[1]['canAccessInvoice']>[0],
    invoice: Parameters<Parameters<typeof getInvoiceRoute>[1]['canAccessInvoice']>[1],
  ): boolean => ctx.principal?.id === invoice.customerId;
  const admin = (ctx: Parameters<Parameters<typeof listInboxRoute>[1]['admin']>[0]): boolean =>
    ctx.principal?.roles?.includes('admin') === true;

  app.post('/billing/invoices', createInvoiceRoute(runtime.billing, { customerId }));
  app.get(
    '/billing/invoices/:id',
    getInvoiceRoute(runtime.billing, { customerId, canAccessInvoice }),
  );
  app.post(
    '/billing/invoices/:id/payments',
    startPaymentRoute(runtime.billing, { customerId, canAccessInvoice }),
  );
  app.get('/billing/admin/inbox', listInboxRoute(runtime.billing, { admin, limit: 20 }));
  app.get('/billing/admin/outbox/dead', listDeadRoute(runtime.billing, { admin, limit: 20 }));
  app.post('/payments/webhook', {
    handler: createPaymentWebhookRoute(runtime.provider, { queue: runtime.queue }),
    rawBody: true,
  });
}
