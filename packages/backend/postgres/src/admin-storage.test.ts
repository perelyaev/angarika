import { PGlite } from '@electric-sql/pglite';
import { createApp } from '@angarika/core';
import { createAdmin, createAdminFeature, hashAdminPassword } from '@angarika/admin/feature';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createPostgresAdminStorage, type PostgresAdminStorage } from './admin-storage.js';
import type { AdminStoragePort } from '@angarika/admin/feature';
import { createPostgresUnitOfWork } from './unit-of-work.js';
import { MemoryIdempotencyStore, MemoryOutbox } from '@angarika/db';

const ORIGIN = 'https://admin.example';
const PASSWORD = 'correct horse battery staple';

describe('Admin на PostgreSQL', () => {
  const db = new PGlite();
  let storage: PostgresAdminStorage;
  let passwordHash = '';

  beforeAll(async () => {
    storage = await createPostgresAdminStorage(db, { prefix: 'test_admin' });
    passwordHash = await hashAdminPassword(PASSWORD);
  });

  afterAll(async () => {
    await db.close();
  });

  it('вход, сессия, команды и аудит работают через Postgres-порты', async () => {
    const admin = createAdmin({
      allowedOrigins: [ORIGIN],
      storage,
      passwordHash,
      transaction: createPostgresUnitOfWork({
        pool: db,
        outbox: new MemoryOutbox(),
        idempotency: new MemoryIdempotencyStore(),
      }),
    });
    const app = createApp().mount(createAdminFeature(), { admin });
    await app.start();
    try {
      const login = await app.fetch(
        new Request(`${ORIGIN}/api/session`, {
          method: 'POST',
          headers: { origin: ORIGIN, 'content-type': 'application/json' },
          body: JSON.stringify({ username: 'owner', password: PASSWORD }),
        }),
      );
      expect(login.status).toBe(200);
      const cookie = login.headers.get('set-cookie') ?? '';
      expect(cookie).toContain('angarika_admin=');

      const session = await app.fetch(
        new Request(`${ORIGIN}/api/session`, {
          headers: { origin: ORIGIN, cookie: cookie.split(';')[0] ?? '' },
        }),
      );
      expect(session.status).toBe(200);
      const payload = (await session.json()) as {
        readonly data?: { readonly authenticated?: boolean };
      };
      expect(payload.data?.authenticated).toBe(true);

      const users = await admin.listUsers();
      const names: string[] = users.map((user: { readonly username: string }) => user.username);
      // Проверка структурной совместимости адаптера с портом admin.
      const asPort: AdminStoragePort = storage;
      expect(asPort.users).toBe(storage.users);
      expect(names).toEqual(['owner']);

      const audit = await admin.listAudit({ limit: 10 });
      expect(audit.items.length).toBeGreaterThan(0);

      const sessions = await admin.listSessions('owner');
      expect(sessions).toHaveLength(1);
    } finally {
      await app.stop();
      admin.close();
    }
  });
});
