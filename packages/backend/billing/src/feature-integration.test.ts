import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { createHub } from '@angarika/hub';
import { createHubFeature } from '@angarika/hub/feature';
import { createMemoryQueue } from '@angarika/queue';
import { createQueueWorkerFeature } from '@angarika/queue/feature';
import { createMemoryPaymentProvider } from '@angarika/payments';
import { createPaymentWebhookFeature } from '@angarika/payments/http';
import { createBilling } from './billing.js';
import { createBillingFeature } from './http.js';
import { createMemoryBillingStore } from './memory-store.js';

async function waitFor(check: () => boolean, label: string): Promise<void> {
  for (let attempt = 0; attempt < 200; attempt += 1) {
    if (check()) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 10));
  }
  throw new Error(`timeout: ${label}`);
}

describe('feature integration: четыре крупных пакета в одном приложении', () => {
  it('billing + payments-webhook + queue-worker + hub монтируются только через mount', async () => {
    const provider = createMemoryPaymentProvider({ secret: 'integration-feature-secret-123' });
    const billing = createBilling({
      store: createMemoryBillingStore(),
      provider,
      providerName: 'memory',
      now: () => 1000,
    });
    const eventQueue = createMemoryQueue();
    const workerQueue = createMemoryQueue();
    const workerSeen: string[] = [];
    const hub = createHub();
    const app = createApp()
      .mount(createBillingFeature(), {
        billing,
        queue: eventQueue,
        customerId: () => 'customer-1',
        canAccessInvoice: () => true,
        onOutboxEffect: () => undefined,
        pollIntervalMs: 5,
      })
      .mount(createPaymentWebhookFeature(), { provider, queue: eventQueue })
      .mount(createQueueWorkerFeature(), {
        queue: workerQueue,
        handler: () => {
          workerSeen.push('worker');
        },
      })
      .mount(createHubFeature(), {
        hub,
        webSocket: { path: '/hub/ws', handler: () => undefined },
      });

    const routes = app.routes();
    expect(
      routes.some((route) => route.method === 'POST' && route.path === '/billing/invoices'),
    ).toBe(true);
    expect(
      routes.some((route) => route.method === 'POST' && route.path === '/payments/webhook'),
    ).toBe(true);
    expect(routes.some((route) => route.method === 'WS' && route.path === '/hub/ws')).toBe(true);
    expect(app.featureMigrations().map((migration) => migration.id)).toContain(
      '002_billing_schema',
    );

    await app.start();
    await workerQueue.enqueue('integration-job', { ok: true });
    await waitFor(() => workerSeen.length === 1, 'queue-worker feature');
    await expect(app.health()).resolves.toMatchObject({
      status: 'ok',
      checks: {
        billing: 'ok',
        'payments-webhook': 'ok',
        'queue-worker': 'ok',
        hub: 'ok',
      },
    });

    await app.stop();
    await eventQueue.close();
    await workerQueue.close();
  });
});
