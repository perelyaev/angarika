import { describe, expect, it } from 'vitest';
import { createApp } from '@angarika/core';
import { createAdmin, createAdminFeature, hashAdminPassword } from '../feature.js';
import type {
  AdminAuditEventLike,
  AdminAuditPort,
  AdminMfaPort,
  AdminSessionsPort,
  AdminStoragePort,
  AdminUsersPort,
} from './ports.js';

const ORIGIN = 'https://admin.example';
const PASSWORD = 'correct horse battery staple';

/**
 * Минимальное внешнее хранилище: доказывает, что Admin работает без SQLite
 * через порты (так подключается PostgreSQL-адаптер).
 */
function createMemoryStorage(): AdminStoragePort & {
  readonly calls: string[];
  readonly users: Map<string, Record<string, unknown>>;
} {
  const calls: string[] = [];
  const users = new Map<string, Record<string, unknown>>();
  const sessions = new Map<string, Record<string, unknown>>();
  const audit: AdminAuditEventLike[] = [];
  const challenges = new Map<string, Record<string, unknown>>();

  const usersPort: AdminUsersPort = {
    list: () => {
      calls.push('users.list');
      return Promise.resolve([...users.values()] as never);
    },
    read: (id) => {
      calls.push('users.read');
      return Promise.resolve(users.get(id) as never);
    },
    readByName: (username) => {
      calls.push('users.readByName');
      for (const user of users.values()) {
        if (user.username === username) return Promise.resolve(user as never);
      }
      return Promise.resolve(undefined);
    },
    insert: (record) => {
      calls.push('users.insert');
      users.set(record.id, {
        id: record.id,
        username: record.username,
        password_hash: record.passwordHash,
        role: record.role,
        totp_secret: null,
        totp_enabled_at: null,
        disabled_at: null,
        created_at: record.createdAt,
        created_by: record.createdBy,
      });
      return Promise.resolve();
    },
    updateRole: (id, role) => {
      calls.push('users.updateRole');
      const user = users.get(id);
      if (user !== undefined) user.role = role;
      return Promise.resolve();
    },
    updateDisabled: (id, disabledAt) => {
      calls.push('users.updateDisabled');
      const user = users.get(id);
      if (user !== undefined) user.disabled_at = disabledAt;
      return Promise.resolve();
    },
    updatePasswordHash: (id, passwordHash) => {
      calls.push('users.updatePasswordHash');
      const user = users.get(id);
      if (user !== undefined) user.password_hash = passwordHash;
      return Promise.resolve();
    },
    replaceTotpSecretIfUnchanged: (id, stored, next) => {
      calls.push('users.replaceTotpSecretIfUnchanged');
      const user = users.get(id);
      if (user?.totp_secret !== stored) return Promise.resolve(0);
      user.totp_secret = next;
      return Promise.resolve(1);
    },
    ownerCount: () => {
      calls.push('users.ownerCount');
      let count = 0;
      for (const user of users.values()) {
        if (user.role === 'owner' && user.disabled_at === null) count += 1;
      }
      return Promise.resolve(count);
    },
    count: () => {
      calls.push('users.count');
      return Promise.resolve(users.size);
    },
  };

  const sessionsPort: AdminSessionsPort = {
    lookupFromCookieHeader: (header) => {
      calls.push('sessions.lookupFromCookieHeader');
      if (header === null) return Promise.resolve({ kind: 'none' });
      const tokenHash = header.replace('angarika_admin=', '');
      const row = sessions.get(tokenHash);
      if (row === undefined) return Promise.resolve({ kind: 'invalid' });
      return Promise.resolve({
        kind: 'valid',
        actorId: String(row.actor_id),
        csrfToken: String(row.csrf_token),
        expiresAt: String(row.expires_at),
        tokenHash,
        sessionId: String(row.id),
      });
    },
    create: (input) => {
      calls.push('sessions.create');
      const token = `token-${String(sessions.size + 1)}`;
      const csrfToken = `csrf-${String(sessions.size + 1)}`;
      const expiresAt = new Date(input.nowMs + 60_000).toISOString();
      sessions.set(token, {
        id: `session-${String(sessions.size + 1)}`,
        actor_id: input.actorId,
        csrf_token: csrfToken,
        created_at: new Date(input.nowMs).toISOString(),
        expires_at: expiresAt,
      });
      return Promise.resolve({
        csrfToken,
        expiresAt,
        cookie: `angarika_admin=${token}; Path=/; HttpOnly`,
      });
    },
    delete: (tokenHash) => {
      calls.push('sessions.delete');
      sessions.delete(tokenHash);
      return Promise.resolve();
    },
    list: () => {
      calls.push('sessions.list');
      return Promise.resolve([...sessions.values()] as never);
    },
    revokeOne: (sessionId) => {
      calls.push('sessions.revokeOne');
      for (const [token, row] of sessions) {
        if (row.id === sessionId) {
          sessions.delete(token);
          return Promise.resolve(1);
        }
      }
      return Promise.resolve(0);
    },
    revokeAll: (actorId) => {
      calls.push('sessions.revokeAll');
      let removed = 0;
      for (const [token, row] of sessions) {
        if (row.actor_id === actorId) {
          sessions.delete(token);
          removed += 1;
        }
      }
      return Promise.resolve(removed);
    },
    revokeOthers: (actorId, sessionId) => {
      calls.push('sessions.revokeOthers');
      let removed = 0;
      for (const [token, row] of sessions) {
        if (row.actor_id === actorId && row.id !== sessionId) {
          sessions.delete(token);
          removed += 1;
        }
      }
      return Promise.resolve(removed);
    },
    clearCookie: () => 'angarika_admin=; Path=/; Max-Age=0',
  };

  const auditPort: AdminAuditPort = {
    append: (input) => {
      calls.push('audit.append');
      audit.push({
        id: audit.length + 1,
        at: input.at.toISOString(),
        actorId: input.actorId,
        commandId: input.commandId,
        requestId: input.requestId,
        result: input.result,
      });
      return Promise.resolve();
    },
    prune: () => {
      calls.push('audit.prune');
      return Promise.resolve(0);
    },
    list: () => {
      calls.push('audit.list');
      return Promise.resolve({ items: [...audit].reverse() });
    },
    export: () => {
      calls.push('audit.export');
      return Promise.resolve([...audit]);
    },
  };

  const mfaPort: AdminMfaPort = {
    create: (actorId, nowMs) => {
      calls.push('mfa.create');
      const token = `mfa-${String(challenges.size + 1)}`;
      challenges.set(token, { actor_id: actorId, attempts: 0 });
      return Promise.resolve({
        token,
        expiresAt: new Date(nowMs + 60_000).toISOString(),
      });
    },
    find: (tokenHash) => {
      calls.push('mfa.find');
      return Promise.resolve(challenges.get(tokenHash) as never);
    },
    incrementAttempts: () => Promise.resolve(),
    delete: (tokenHash) => {
      challenges.delete(tokenHash);
      return Promise.resolve();
    },
    deleteForActor: () => Promise.resolve(0),
    setPendingSecret: () => Promise.resolve(),
    enable: () => Promise.resolve(),
    disable: () => Promise.resolve(),
    claimTotpStep: () => Promise.resolve(true),
    countRecoveryCodes: () => Promise.resolve(0),
    replaceRecoveryCodes: () => Promise.resolve(),
    clearRecoveryCodes: () => Promise.resolve(),
    consumeRecoveryCode: () => Promise.resolve(false),
  };

  return {
    calls,
    users: usersPort,
    sessions: sessionsPort,
    audit: auditPort,
    mfa: mfaPort,
  } as unknown as AdminStoragePort & {
    readonly calls: string[];
    readonly users: Map<string, Record<string, unknown>>;
  };
}

describe('Admin на внешнем хранилище', () => {
  it('работает без SQLite через порты', async () => {
    const storage = createMemoryStorage();
    const admin = createAdmin({
      allowedOrigins: [ORIGIN],
      storage,
      passwordHash: await hashAdminPassword(PASSWORD),
    });
    try {
      const app = createApp().mount(createAdminFeature(), { admin });
      await app.start();
      try {
        const response = await app.fetch(
          new Request(`${ORIGIN}/api/session`, {
            method: 'POST',
            headers: { origin: ORIGIN, 'content-type': 'application/json' },
            body: JSON.stringify({ username: 'owner', password: PASSWORD }),
          }),
        );
        expect(response.status).toBe(200);
        expect(storage.calls).toContain('users.readByName');
        expect(storage.calls).toContain('sessions.create');
        expect(storage.calls).toContain('audit.append');
      } finally {
        await app.stop();
      }
    } finally {
      admin.close();
    }
  });
});
