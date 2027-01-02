import { PGlite } from '@electric-sql/pglite';
import { describeIdempotencyContract, describeOutboxContract } from '@angarika/testing';
import { describe, expect, it } from 'vitest';
import type { PrismaClientLike, PrismaTransactionLike } from './prisma-unit-of-work.js';
import { createPrismaIdempotencyStore } from './prisma-idempotency.js';
import { PrismaOutbox, createPrismaOutbox } from './prisma-outbox.js';

/**
 * Prisma-клиент поверх PGlite: `$transaction` выполняет работу сразу, без
 * настоящей транзакции.
 *
 * Так гоняются общие контракты outbox/idempotency — они проверяют SQL и
 * семантику портов, а не транзакционность. Транзакции (commit/rollback
 * «команда + outbox») проверяет `test/prisma/run.mjs` на настоящем
 * PostgreSQL: PGlite не умеет интерактивные транзакции Prisma.
 */
function pgliteClient(db: PGlite): PrismaClientLike {
  return {
    async $transaction<T>(fn: (tx: PrismaTransactionLike) => Promise<T>): Promise<T> {
      const tx: PrismaTransactionLike = {
        async $executeRawUnsafe(query: string, ...values: unknown[]): Promise<number> {
          const result = await db.query(query, values);
          return result.affectedRows ?? 0;
        },
        async $queryRawUnsafe<T = unknown>(query: string, ...values: unknown[]): Promise<T> {
          const result = await db.query(query, values);
          return result.rows as T;
        },
      };
      return fn(tx);
    },
  };
}

describeOutboxContract('PrismaOutbox', {
  create: async () => createPrismaOutbox(pgliteClient(new PGlite()), { leaseMs: 100 }),
});

describeIdempotencyContract('PrismaIdempotencyStore', {
  create: async () => createPrismaIdempotencyStore(pgliteClient(new PGlite())),
});

describe('PrismaOutbox', () => {
  it('отклоняет небезопасное имя таблицы', () => {
    const client = pgliteClient(new PGlite());
    // Конструктор бросает синхронно, фабрика — асинхронная.
    expect(() => new PrismaOutbox(client, { table: 'bad name' })).toThrow(RangeError);
  });

  it('отклоняет пустой topic', async () => {
    const outbox = await createPrismaOutbox(pgliteClient(new PGlite()));
    await expect(outbox.enqueue({ topic: '  ', payload: {} })).rejects.toThrow(TypeError);
  });
});
