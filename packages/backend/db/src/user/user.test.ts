import { describeUserContract } from '@angarika/testing';
import { describe, expect, it } from 'vitest';
import { MemoryUserStore } from './user.js';

describeUserContract('MemoryUserStore', {
  create: () => new MemoryUserStore(),
});

describe('MemoryUserStore: детали', () => {
  it('ownerCount учитывает только активных владельцев', async () => {
    const store = new MemoryUserStore();
    await store.insert({
      id: 'a',
      username: 'a',
      passwordHash: 'h',
      role: 'owner',
      createdAt: 1,
      createdBy: 'a',
    });
    await store.insert({
      id: 'b',
      username: 'b',
      passwordHash: 'h',
      role: 'owner',
      createdAt: 2,
      createdBy: 'a',
    });
    await store.updateDisabled('b', 10);
    expect(await store.ownerCount()).toBe(1);
  });
});
