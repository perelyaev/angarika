/* eslint-disable @typescript-eslint/no-deprecated -- тесты намеренно проверяют legacy consume() 1.x */
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterAll, expect, it } from 'vitest';
import { createSqliteQueue } from '@angarika/queue-sqlite';
import type { PaymentEvent } from './ports.js';
import type { PaymentEventConsumer } from './consumer.js';

const directory = mkdtempSync(join(tmpdir(), 'angarika-payments-restart-'));
afterAll(() => {
  try {
    rmSync(directory, { recursive: true, force: true });
  } catch {
    // Windows может держать WAL до конца процесса.
  }
});

function consumer(filename: string): { consumer: PaymentEventConsumer; close: () => void } {
  const db = new DatabaseSync(filename);
  db.exec('CREATE TABLE IF NOT EXISTS payment_events (event_id TEXT PRIMARY KEY)');
  const insert = db.prepare('INSERT OR IGNORE INTO payment_events (event_id) VALUES (?)');

  return {
    consumer: {
      apply(event: PaymentEvent) {
        const result = insert.run(event.id);
        return Promise.resolve(result.changes === 0 ? 'duplicate' : 'applied');
      },
    },
    close: () => {
      db.close();
    },
  };
}

async function deliver(
  filename: string,
  event: PaymentEvent,
  eventConsumer: PaymentEventConsumer,
): Promise<'applied' | 'duplicate'> {
  const queue = createSqliteQueue({
    filename,
    pollIntervalMs: 5,
    drainTimeoutMs: 100,
    visibilityTimeoutMs: 1_000,
    maxAttempts: 1,
  });
  let result: 'applied' | 'duplicate' | undefined;
  const done = queue.consume(async (task) => {
    result = await eventConsumer.apply(task.payload as PaymentEvent);
  });
  await queue.enqueue('payment.event', event);
  for (let i = 0; i < 100 && result === undefined; i += 1) {
    await new Promise((resolve) => setTimeout(resolve, 10));
  }
  await queue.close();
  await done;
  if (result === undefined) throw new Error('событие не обработано');
  return result;
}

it('рестарт SQLite: новый queue/consumer на том же файле → duplicate, одна запись', async () => {
  const filename = join(directory, 'payments.sqlite');
  const event: PaymentEvent = {
    id: 'evt_restart',
    type: 'payment.succeeded',
    paymentId: 'pay_1',
  };

  const first = consumer(filename);
  const second = consumer(filename);
  await expect(deliver(filename, event, first.consumer)).resolves.toBe('applied');
  await expect(deliver(filename, event, second.consumer)).resolves.toBe('duplicate');
  first.close();
  second.close();

  const db = new DatabaseSync(filename);
  const row = db.prepare('SELECT COUNT(*) AS count FROM payment_events').get() as {
    count: number;
  };
  db.close();
  expect(row.count).toBe(1);
}, 20_000);
