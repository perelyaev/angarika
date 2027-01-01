import { describeAuditContract } from '@angarika/testing';
import { describe, expect, it } from 'vitest';
import { MemoryAuditStore } from './audit.js';

describeAuditContract('MemoryAuditStore', {
  create: () => new MemoryAuditStore(),
});

describe('MemoryAuditStore: возврат append', () => {
  it('выдаёт возрастающий id и сохраняет поля', async () => {
    const store = new MemoryAuditStore();
    const first = await store.append({
      at: 1_000,
      actorId: 'owner',
      commandId: 'a',
      requestId: 'r',
      result: 'ok',
      details: { n: 1 },
    });
    const second = await store.append({
      at: 2_000,
      actorId: 'owner',
      commandId: 'b',
      requestId: 'r',
      result: 'error',
      errorCode: 'conflict',
    });
    expect(second.id).toBe(first.id + 1);
    expect(second.details).toBeUndefined();
  });
});
