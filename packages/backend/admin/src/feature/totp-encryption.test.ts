import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, describe, expect, it } from 'vitest';
import { createAdmin } from './admin.js';
import { hashAdminPassword } from './password.js';
import { decryptTotpSecret, encryptTotpSecret, totpCode } from './totp.js';

const ORIGIN = 'https://admin.example';
const PASSWORD = 'totp encryption password';
const KEY = Buffer.alloc(32, 7);
const WRONG_KEY = Buffer.alloc(32, 9);
const cleanup: (() => void | Promise<void>)[] = [];

afterEach(async () => {
  while (cleanup.length > 0) await cleanup.pop()?.();
});

function workspace(): string {
  const dir = mkdtempSync(join(tmpdir(), 'angarika-totp-enc-'));
  cleanup.push(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return join(dir, 'admin.sqlite');
}

async function setup(databasePath: string, key?: Buffer) {
  const admin = createAdmin({
    passwordHash: await hashAdminPassword(PASSWORD),
    allowedOrigins: [ORIGIN],
    databasePath,
    ...(key === undefined ? {} : { totpSecretKey: key }),
  });
  cleanup.push(() => {
    admin.close();
  });
  return admin;
}

function storedSecret(databasePath: string): string | null {
  const db = new DatabaseSync(databasePath, { readOnly: true });
  try {
    const row = db
      .prepare('SELECT totp_secret FROM _angarika_admin_users WHERE id = ?')
      .get('owner') as { readonly totp_secret?: string | null } | undefined;
    return row?.totp_secret ?? null;
  } finally {
    db.close();
  }
}

describe('шифрование секрета TOTP', () => {
  it('хранит секрет как enc:v1 и расшифровывает для проверки кода', async () => {
    const databasePath = workspace();
    const admin = await setup(databasePath, KEY);
    const now = new Date('2026-12-30T10:00:00.000Z');
    const { secret } = await admin.startMfaEnrollment('owner');
    await admin.confirmMfaEnrollment({ code: totpCode(secret, now.getTime()) }, now, 'owner');

    expect(storedSecret(databasePath)).toMatch(/^enc:v1:/u);
    expect(storedSecret(databasePath)).not.toContain(secret);
    await expect(admin.mfaStatus('owner')).resolves.toMatchObject({
      enabled: true,
      pending: false,
    });

    const disabled = await admin.disableMfa(
      { password: PASSWORD, code: totpCode(secret, now.getTime()) },
      now,
      'owner',
    );
    expect(disabled).toEqual({ disabled: true });
  });

  it('лениво шифрует открытый секрет из старой базы', async () => {
    const databasePath = workspace();
    const plain = await setup(databasePath);
    const now = new Date('2026-12-30T10:00:00.000Z');
    const { secret } = await plain.startMfaEnrollment('owner');
    await plain.confirmMfaEnrollment({ code: totpCode(secret, now.getTime()) }, now, 'owner');
    plain.close();
    expect(storedSecret(databasePath)).toBe(secret);

    const encrypted = await setup(databasePath, KEY);
    await expect(encrypted.mfaStatus('owner')).resolves.toMatchObject({ enabled: true });
    expect(storedSecret(databasePath)).toMatch(/^enc:v1:/u);
    await expect(
      encrypted.disableMfa(
        { password: PASSWORD, code: totpCode(secret, now.getTime()) },
        now,
        'owner',
      ),
    ).resolves.toEqual({ disabled: true });
  });

  it('с чужим ключом не падает, но код не принимает (резервные коды остаются)', async () => {
    const databasePath = workspace();
    const admin = await setup(databasePath, KEY);
    const now = new Date('2026-12-30T10:00:00.000Z');
    const { secret } = await admin.startMfaEnrollment('owner');
    const { recoveryCodes } = await admin.confirmMfaEnrollment(
      { code: totpCode(secret, now.getTime()) },
      now,
      'owner',
    );
    admin.close();

    const wrong = await setup(databasePath, WRONG_KEY);
    await expect(wrong.mfaStatus('owner')).resolves.toMatchObject({ enabled: true });
    await expect(
      wrong.disableMfa({ password: PASSWORD, code: totpCode(secret, now.getTime()) }, now, 'owner'),
    ).rejects.toMatchObject({ code: 'validation_error' });
    await expect(
      wrong.disableMfa({ password: PASSWORD, code: recoveryCodes[0] ?? '' }, now, 'owner'),
    ).resolves.toEqual({ disabled: true });
  });

  it('отклоняет ключ неверной длины на старте', async () => {
    await expect(setup(workspace(), Buffer.alloc(16, 1))).rejects.toThrow(/32 байта/u);
  });

  it('шифрование и расшифровка переживают повтор без утечки формата', () => {
    const encrypted = encryptTotpSecret('JBSWY3DPEHPK3PXP', KEY);
    expect(encrypted).toMatch(/^enc:v1:/u);
    expect(decryptTotpSecret(encrypted, KEY)).toBe('JBSWY3DPEHPK3PXP');
    expect(decryptTotpSecret(encrypted, WRONG_KEY)).toBeNull();
    expect(decryptTotpSecret('plain-secret', KEY)).toBe('plain-secret');
    expect(decryptTotpSecret('enc:v1:broken', KEY)).toBeNull();
  });
});
