import { describeSessionContract } from '@angarika/testing';
import { describe, expect, it } from 'vitest';
import { MemorySessionStore, type SessionRecord } from './session.js';

describeSessionContract('MemorySessionStore', {
  create: () => new MemorySessionStore(),
});

const BASE: SessionRecord = {
  tokenHash: 'h',
  id: 's',
  actorId: 'owner',
  csrfToken: 'csrf',
  createdAt: 1_000,
  expiresAt: 5_000,
  ip: null,
  userAgent: null,
};

describe('MemorySessionStore: детали', () => {
  it('create перезаписывает сессию с тем же tokenHash', async () => {
    const store = new MemorySessionStore();
    await store.create(BASE);
    await store.create({ ...BASE, csrfToken: 'next' });
    const found = await store.find('h', 1_000);
    expect(found.kind === 'valid' ? found.record.csrfToken : null).toBe('next');
  });
});
