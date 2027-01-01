import { describe, expect, it } from 'vitest';
import { AdminSecurityService, type SecurityServiceDeps } from './security-service.js';
import { totpCode } from './totp.js';
import type { UserRow } from './user-row.js';

const NOW = new Date('2026-12-30T10:00:00.000Z');
const PASSWORD = 'old long password';

function emptyUser(): UserRow {
  return {
    id: 'owner',
    username: 'owner',
    password_hash: 'hash',
    role: 'owner',
    totp_secret: null,
    totp_enabled_at: null,
    disabled_at: null,
    created_at: NOW.toISOString(),
    created_by: 'owner',
  };
}

describe('AdminSecurityService: async-зависимости', () => {
  it('дожидается Promise от пользователей, MFA-хранилища и транзакции', async () => {
    let row = emptyUser();
    const calls: string[] = [];
    const deps: SecurityServiceDeps = {
      appName: 'Angarika',
      passwordMinLength: 10,
      totpKey: undefined,
      mfa: {
        countRecoveryCodes: () => {
          calls.push('count');
          return Promise.resolve(row.totp_enabled_at === null ? 0 : 10);
        },
        replaceRecoveryCodes: () => {
          calls.push('replace');
          return Promise.resolve();
        },
        clearRecoveryCodes: () => {
          calls.push('clear');
          return Promise.resolve();
        },
        consumeRecoveryCode: () => {
          calls.push('consume');
          return Promise.resolve(false);
        },
        setPendingSecret: (_id: string, secret: string) => {
          calls.push('pending');
          row = { ...row, totp_secret: secret };
          return Promise.resolve();
        },
        enable: (_id: string, at: string) => {
          calls.push('enable');
          row = { ...row, totp_enabled_at: at };
          return Promise.resolve();
        },
        disable: () => {
          calls.push('disable');
          row = { ...row, totp_secret: null, totp_enabled_at: null };
          return Promise.resolve();
        },
      },
      now: () => NOW,
      requireUser: () => {
        calls.push('require');
        return Promise.resolve(row);
      },
      checkNewPassword: () => null,
      verifyPassword: () => Promise.resolve(true),
      hashPassword: () => Promise.resolve('next-hash'),
      updatePasswordHash: () => {
        calls.push('update');
        return Promise.resolve();
      },
      revokeOtherSessions: () => {
        calls.push('revoke');
        return Promise.resolve(2);
      },
      deleteMfaChallenges: () => {
        calls.push('delete-challenges');
        return Promise.resolve(1);
      },
      transaction: async (work) => {
        calls.push('begin');
        const value = await work();
        calls.push('commit');
        return value;
      },
    };
    const service = new AdminSecurityService(deps);

    await expect(service.mfaStatus('owner')).resolves.toMatchObject({
      enabled: false,
      recoveryCodesLeft: 0,
    });

    const { secret, otpauthUrl } = await service.startMfaEnrollment('owner');
    expect(otpauthUrl).toContain('otpauth://totp/');

    const { recoveryCodes, enabledAt } = await service.confirmMfaEnrollment(
      { code: totpCode(secret, NOW.getTime()) },
      NOW,
      'owner',
      'session-1',
    );
    expect(recoveryCodes).toHaveLength(10);
    expect(enabledAt).toBe(NOW.toISOString());

    await expect(
      service.disableMfa(
        { password: PASSWORD, code: totpCode(secret, NOW.getTime()) },
        NOW,
        'owner',
        'session-1',
      ),
    ).resolves.toEqual({ disabled: true });

    await expect(
      service.changePassword(
        { currentPassword: PASSWORD, newPassword: 'next long password' },
        { actorId: 'owner', sessionId: 'session-1' },
      ),
    ).resolves.toEqual({ sessionsRevoked: 2, updatedAt: NOW.toISOString() });

    // Транзакция оборачивает подтверждение и выключение 2FA и дожидается шагов.
    expect(calls.filter((call) => call === 'begin' || call === 'commit')).toEqual([
      'begin',
      'commit',
      'begin',
      'commit',
    ]);
    expect(calls).toContain('pending');
    expect(calls).toContain('enable');
    expect(calls).toContain('replace');
    expect(calls).toContain('disable');
    expect(calls).toContain('clear');
    expect(calls).toContain('update');
    expect(row.totp_enabled_at).toBeNull();
  });
});
