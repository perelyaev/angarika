import { AdminCommandError, type AdminMfaStatus } from '../index.js';
import {
  buildOtpauthUrl,
  encryptTotpSecret,
  generateRecoveryCodes,
  generateTotpSecret,
  verifyTotp,
} from './totp.js';
import type { UserRow } from './user-store.js';
import type { AdminMfaStore } from './mfa.js';
import type { MaybePromise } from './maybe-promise.js';

type SecurityMfaStore = Pick<
  AdminMfaStore,
  | 'countRecoveryCodes'
  | 'replaceRecoveryCodes'
  | 'clearRecoveryCodes'
  | 'consumeRecoveryCode'
  | 'setPendingSecret'
  | 'enable'
  | 'disable'
>;

export interface SecurityServiceDeps {
  readonly appName: string;
  readonly passwordMinLength: number;
  readonly totpKey: Buffer | undefined;
  readonly mfa: SecurityMfaStore;
  now(): Date;
  requireUser(id: string): MaybePromise<UserRow>;
  checkNewPassword(newPassword: string, currentPassword: string): string | null;
  verifyPassword(password: string, hash: string): Promise<boolean>;
  hashPassword(password: string): Promise<string>;
  updatePasswordHash(id: string, passwordHash: string): MaybePromise<void>;
  revokeOtherSessions(actorId: string, sessionId?: string): MaybePromise<number>;
  deleteMfaChallenges(actorId: string): MaybePromise<number>;
  transaction<T>(work: () => MaybePromise<T>): Promise<T>;
}

/**
 * Смена пароля и управление вторым фактором. Пользователи, сессии и TOTP
 * приходят портами; сервис не знает о HTTP и SQLite.
 */
export class AdminSecurityService {
  readonly #deps: SecurityServiceDeps;

  constructor(deps: SecurityServiceDeps) {
    this.#deps = deps;
  }

  async changePassword(
    input: { readonly currentPassword: string; readonly newPassword: string },
    options: { readonly sessionId?: string | undefined; readonly actorId: string },
  ): Promise<{ readonly sessionsRevoked: number; readonly updatedAt: string }> {
    const deps = this.#deps;
    const user = await deps.requireUser(options.actorId);
    const currentValid = await deps.verifyPassword(input.currentPassword, user.password_hash);
    if (!currentValid) {
      throw new AdminCommandError('invalid_input', 'Текущий пароль неверен');
    }
    const problem = deps.checkNewPassword(input.newPassword, input.currentPassword);
    if (problem !== null) {
      throw new AdminCommandError('validation_error', 'Новый пароль не подходит', {
        issues: [{ path: ['newPassword'], message: problem }],
      });
    }

    const nextHash = await deps.hashPassword(input.newPassword);
    const updatedAt = deps.now().toISOString();
    await deps.updatePasswordHash(user.id, nextHash);
    const sessionsRevoked = await deps.revokeOtherSessions(user.id, options.sessionId);
    await deps.deleteMfaChallenges(user.id);
    return { sessionsRevoked, updatedAt };
  }

  /** Состояние второго фактора: включён, ожидает подтверждения или выключен. */
  async mfaStatus(actorId: string): Promise<AdminMfaStatus> {
    const deps = this.#deps;
    const user = await deps.requireUser(actorId);
    const recoveryCodesLeft = await deps.mfa.countRecoveryCodes(user.id);
    return {
      enabled: user.totp_enabled_at !== null,
      enabledAt: user.totp_enabled_at,
      recoveryCodesLeft,
      pending: user.totp_secret !== null && user.totp_enabled_at === null,
    };
  }

  /** Создаёт секрет и возвращает otpauth-ссылку; включение — после confirm. */
  async startMfaEnrollment(
    actorId: string,
  ): Promise<{ readonly secret: string; readonly otpauthUrl: string }> {
    const deps = this.#deps;
    const user = await deps.requireUser(actorId);
    if (user.totp_enabled_at !== null) {
      throw new AdminCommandError('conflict', 'Двухфакторный вход уже включён');
    }
    const secret = generateTotpSecret();
    await deps.mfa.setPendingSecret(user.id, this.#protect(secret));
    return {
      secret,
      otpauthUrl: buildOtpauthUrl({
        secret,
        issuer: deps.appName,
        account: user.username,
      }),
    };
  }

  /** Подтверждает секрет кодом из приложения и выдаёт резервные коды. */
  async confirmMfaEnrollment(
    input: { readonly code: string },
    now: Date,
    actorId: string,
    sessionId?: string,
  ): Promise<{ readonly recoveryCodes: readonly string[]; readonly enabledAt: string }> {
    const deps = this.#deps;
    const user = await deps.requireUser(actorId);
    if (user.totp_secret === null) {
      throw new AdminCommandError('conflict', 'Сначала начните подключение 2FA');
    }
    if (user.totp_enabled_at !== null) {
      throw new AdminCommandError('conflict', 'Двухфакторный вход уже включён');
    }
    // Подтверждение подключения не «съедает» шаг: сразу после включения
    // пользователь входит тем же кодом, пока он ещё действует.
    if (!verifyTotp(user.totp_secret, input.code, now.getTime())) {
      throw new AdminCommandError('validation_error', 'Код не подошёл', {
        issues: [{ path: ['code'], message: 'Проверьте код в приложении' }],
      });
    }
    const recoveryCodes = generateRecoveryCodes(10);
    const enabledAt = now.toISOString();
    await deps.transaction(async () => {
      await deps.mfa.enable(user.id, enabledAt);
      await deps.mfa.replaceRecoveryCodes(user.id, recoveryCodes, enabledAt);
      await deps.deleteMfaChallenges(user.id);
      await deps.revokeOtherSessions(user.id, sessionId);
    });
    return { recoveryCodes, enabledAt };
  }

  /** Выключает 2FA: нужен и пароль, и действующий код (TOTP или резервный). */
  async disableMfa(
    input: { readonly password: string; readonly code: string },
    now: Date,
    actorId: string,
    sessionId?: string,
  ): Promise<{ readonly disabled: true }> {
    const deps = this.#deps;
    const user = await deps.requireUser(actorId);
    if (user.totp_enabled_at === null) {
      throw new AdminCommandError('conflict', 'Двухфакторный вход не включён');
    }
    const passwordValid = await deps.verifyPassword(input.password, user.password_hash);
    if (!passwordValid) {
      throw new AdminCommandError('invalid_input', 'Текущий пароль неверен');
    }
    // Выключение требует и пароль, и код; шаг не «съедаем», чтобы можно было
    // выключить 2FA тем же кодом, которым только что вошли.
    const totpValid =
      user.totp_secret !== null && verifyTotp(user.totp_secret, input.code, now.getTime());
    const recoveryValid =
      !totpValid && (await deps.mfa.consumeRecoveryCode(input.code, now.toISOString(), user.id));
    if (!totpValid && !recoveryValid) {
      throw new AdminCommandError('validation_error', 'Код не подошёл', {
        issues: [{ path: ['code'], message: 'Проверьте код или резервный код' }],
      });
    }
    await deps.transaction(async () => {
      await deps.mfa.disable(user.id);
      await deps.mfa.clearRecoveryCodes(user.id);
      await deps.deleteMfaChallenges(user.id);
      await deps.revokeOtherSessions(user.id, sessionId);
    });
    return { disabled: true };
  }

  #protect(secret: string): string {
    const key = this.#deps.totpKey;
    return key === undefined ? secret : encryptTotpSecret(secret, key);
  }
}
