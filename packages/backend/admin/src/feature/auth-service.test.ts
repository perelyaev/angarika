import type { Context } from '@angarika/core';
import { describe, expect, it } from 'vitest';
import { AdminAuthService, type AuthServiceDeps } from './auth-service.js';
import { hashAdminPassword } from './password.js';
import type { UserRow } from './user-store.js';

const ORIGIN = 'https://admin.example';
const PASSWORD = 'auth async long password';
const NOW = new Date('2026-12-30T10:00:00.000Z');

interface Captured {
  readonly calls: string[];
  data?: unknown;
  headers?: readonly (readonly [string, string])[] | undefined;
}

function context(body: unknown = {}, origin: string | null = ORIGIN): Context {
  return {
    requestId: 'req-async',
    ip: '127.0.0.1',
    header: (name: string) => (name.toLowerCase() === 'origin' ? origin : null),
    parseBody: () => Promise.resolve(body),
  } as unknown as Context;
}

function owner(passwordHash: string, totpEnabled = false): UserRow {
  return {
    id: 'owner',
    username: 'owner',
    password_hash: passwordHash,
    role: 'owner',
    totp_secret: totpEnabled ? 'JBSWY3DPEHPK3PXP' : null,
    totp_enabled_at: totpEnabled ? '2026-12-29T10:00:00.000Z' : null,
    disabled_at: null,
    created_at: '2026-12-01T00:00:00.000Z',
    created_by: 'owner',
  };
}

function createDeps(captured: Captured): AuthServiceDeps {
  const calls = captured.calls;
  return {
    ownerUsername: 'owner',
    rateMaxAttempts: 10,
    rateWindowMs: 60_000,
    rateLimiter: {
      consume: () => {
        calls.push('consume');
        return Promise.resolve({ allowed: true, remaining: 1, resetAt: NOW.getTime() + 60_000 });
      },
      peek: () => {
        calls.push('peek');
        return Promise.resolve({ allowed: true, remaining: 1, resetAt: NOW.getTime() + 60_000 });
      },
      reset: () => {
        calls.push('reset');
        return Promise.resolve();
      },
    },
    mfa: {
      find: () => Promise.resolve(undefined),
      delete: () => Promise.resolve(),
      incrementAttempts: () => Promise.resolve(),
      claimTotpStep: () => Promise.resolve(false),
      consumeRecoveryCode: () => Promise.resolve(false),
    },
    now: () => NOW,
    isAllowedOrigin: (ctx) => {
      calls.push('origin');
      return Promise.resolve(ctx.header('origin') === ORIGIN);
    },
    lookupSession: () => {
      calls.push('lookup');
      return Promise.resolve({
        kind: 'valid' as const,
        actorId: 'owner',
        csrfToken: 'csrf-1',
        expiresAt: '2099-01-01T00:00:00.000Z',
        tokenHash: 'hash-1',
        sessionId: 'session-1',
      });
    },
    unauthorized: () => {
      calls.push('unauthorized');
      return Promise.resolve(new Response(null, { status: 401 }));
    },
    actorFor: (id) => {
      calls.push('actor');
      return Promise.resolve({ id, capabilities: ['system.read'] });
    },
    csrfMatches: () => {
      calls.push('csrf');
      return Promise.resolve(true);
    },
    readUser: () => Promise.resolve(undefined),
    readUserByName: () => Promise.resolve(undefined),
    updatePasswordHash: () => {
      calls.push('update-password');
      return Promise.resolve();
    },
    deleteSession: () => {
      calls.push('delete');
      return Promise.resolve();
    },
    clearSessionCookie: () => {
      calls.push('clear-cookie');
      return Promise.resolve('angarika_admin_session=; Max-Age=0');
    },
    createSession: () => {
      calls.push('create-session');
      return Promise.resolve({
        session: {
          authenticated: true as const,
          actor: { id: 'owner', capabilities: ['system.read'] },
          csrfToken: 'csrf-1',
          expiresAt: '2099-01-01T00:00:00.000Z',
        },
        headers: [['set-cookie', 'angarika_admin_session=token']] as const,
      });
    },
    createMfaChallenge: () => {
      calls.push('challenge');
      return Promise.resolve({
        token: 'challenge-token',
        expiresAt: '2026-12-30T10:05:00.000Z',
      });
    },
    auditBestEffort: () => {
      calls.push('audit');
      return Promise.resolve();
    },
    success: (_ctx, data, headers) => {
      calls.push('success');
      captured.data = data;
      captured.headers = headers;
      return Promise.resolve(new Response(JSON.stringify({ ok: true, data }), { status: 200 }));
    },
    error: (_ctx, code) => {
      calls.push(`error:${code}`);
      return Promise.resolve(new Response(JSON.stringify({ ok: false, code }), { status: 400 }));
    },
  };
}

describe('AdminAuthService: async-зависимости', () => {
  it('handleSession ждёт lookupSession и actorFor', async () => {
    const captured: Captured = { calls: [] };
    const service = new AdminAuthService(createDeps(captured));
    const response = await service.handleSession(context());
    expect(response.status).toBe(200);
    expect(captured.data).toEqual({
      authenticated: true,
      actor: { id: 'owner', capabilities: ['system.read'] },
      csrfToken: 'csrf-1',
      expiresAt: '2099-01-01T00:00:00.000Z',
    });
    expect(captured.calls).toEqual(['lookup', 'actor', 'success']);
  });

  it('handleSession с битой сессией ждёт clearSessionCookie', async () => {
    const captured: Captured = { calls: [] };
    const deps = createDeps(captured);
    const service = new AdminAuthService({
      ...deps,
      lookupSession: () => {
        captured.calls.push('lookup');
        return Promise.resolve({ kind: 'invalid' as const });
      },
    });
    await expect(service.handleSession(context())).resolves.toMatchObject({ status: 200 });
    expect(captured.data).toEqual({ authenticated: false });
    expect(captured.headers).toEqual([['set-cookie', 'angarika_admin_session=; Max-Age=0']]);
    expect(captured.calls).toEqual(['lookup', 'clear-cookie', 'success']);
  });

  it('handleLogout ждёт csrfMatches,audit,deleteSession и clearSessionCookie', async () => {
    const captured: Captured = { calls: [] };
    const service = new AdminAuthService(createDeps(captured));
    const response = await service.handleLogout(context());
    expect(response.status).toBe(200);
    expect(captured.data).toEqual({ authenticated: false });
    expect(captured.headers).toEqual([['set-cookie', 'angarika_admin_session=; Max-Age=0']]);
    expect(captured.calls).toEqual([
      'origin',
      'lookup',
      'csrf',
      'audit',
      'delete',
      'clear-cookie',
      'success',
    ]);
  });

  it('handleLogin ждёт readUserByName, rate limiter и createSession', async () => {
    const captured: Captured = { calls: [] };
    const passwordHash = await hashAdminPassword(PASSWORD);
    const deps = createDeps(captured);
    const service = new AdminAuthService({
      ...deps,
      readUserByName: () => {
        captured.calls.push('readUserByName');
        return Promise.resolve(owner(passwordHash));
      },
    });
    const response = await service.handleLogin(context({ password: PASSWORD }));
    expect(response.status).toBe(200);
    expect(captured.data).toMatchObject({ authenticated: true });
    expect(captured.headers).toEqual([['set-cookie', 'angarika_admin_session=token']]);
    expect(captured.calls).toEqual([
      'origin',
      'peek',
      'consume',
      'readUserByName',
      'reset',
      'audit',
      'create-session',
      'success',
    ]);
  });

  it('handleLogin с включённой 2FA ждёт createMfaChallenge и не создаёт сессию', async () => {
    const captured: Captured = { calls: [] };
    const passwordHash = await hashAdminPassword(PASSWORD);
    const deps = createDeps(captured);
    const service = new AdminAuthService({
      ...deps,
      readUserByName: () => Promise.resolve(owner(passwordHash, true)),
    });
    const response = await service.handleLogin(context({ password: PASSWORD }));
    expect(response.status).toBe(200);
    expect(captured.data).toEqual({
      authenticated: false,
      mfaRequired: true,
      challengeToken: 'challenge-token',
      expiresAt: '2026-12-30T10:05:00.000Z',
    });
    expect(captured.calls).toContain('challenge');
    expect(captured.calls).not.toContain('create-session');
  });
});
