import type { Context, RateLimitPort } from '@angarika/core';
import { isIP } from 'node:net';
import {
  type AdminActor,
  type AdminAuditDetails,
  type AdminAuthenticatedSession,
  type AdminErrorCode,
  type AdminIssue,
  type AdminMfaChallenge,
  type AdminSessionView,
} from '../index.js';
import { hashAdminPassword, needsAdminPasswordRehash, verifyAdminPassword } from './password.js';
import { isPlainRecord } from './records.js';
import type { SessionLookup } from './sessions.js';
import { hashToken } from './tokens.js';
import { findTotpStep } from './totp.js';
import { MFA_MAX_ATTEMPTS, type MfaChallengeRow } from './mfa.js';
import { MESSAGES } from './messages.js';
import type { UserRow } from './user-store.js';

const DUMMY_PASSWORD_HASH =
  'scrypt$2$131072$8$1$YW5nYXJpa2EtYWRtaW4tZHVtbXktc2FsdA$TGQRFgtnmTHDF-jwrwmV-_-NFdW0RuPZr2TFanV_QR7N6DpZ3dgr52HcC1w9Lo75imq-Q4Ymg-JUBvvXQHCSAA';
export const USERNAME_PATTERN = /^[a-z][a-z0-9._-]{2,31}$/u;

type ResponseHeader = readonly [string, string];
interface ErrorOptions {
  readonly issues?: readonly AdminIssue[];
  readonly headers?: readonly ResponseHeader[];
}

interface AuthMfaStore {
  find(tokenHash: string): MfaChallengeRow | undefined;
  delete(tokenHash: string): void;
  incrementAttempts(tokenHash: string): void;
  claimTotpStep(userId: string, step: number): boolean;
  consumeRecoveryCode(code: string, at: string, userId: string): boolean;
}

export interface AuthServiceDeps {
  readonly ownerUsername: string;
  readonly rateMaxAttempts: number;
  readonly rateWindowMs: number;
  readonly rateLimiter: RateLimitPort;
  readonly mfa: AuthMfaStore;
  now(): Date;
  isAllowedOrigin(ctx: Context): boolean;
  lookupSession(ctx: Context): SessionLookup;
  unauthorized(ctx: Context, lookup: Exclude<SessionLookup, { readonly kind: 'valid' }>): Response;
  actorFor(actorId: string): AdminActor;
  csrfMatches(ctx: Context, expected: string): boolean;
  readUser(id: string): UserRow | undefined;
  readUserByName(username: string): UserRow | undefined;
  updatePasswordHash(id: string, passwordHash: string): void;
  deleteSession(tokenHash: string): void;
  clearSessionCookie(): string;
  createSession(
    ctx: Context,
    nowMs: number,
    actorId: string,
  ): { readonly session: AdminAuthenticatedSession; readonly headers: readonly ResponseHeader[] };
  createMfaChallenge(
    nowMs: number,
    actorId: string,
  ): { readonly token: string; readonly expiresAt: string };
  auditBestEffort(
    now: Date,
    actorId: string,
    commandId: string,
    requestId: string,
    result: 'ok' | 'error',
    errorCode?: AdminErrorCode,
    details?: AdminAuditDetails,
  ): void;
  success(ctx: Context, data: unknown, extraHeaders?: readonly ResponseHeader[]): Response;
  error(ctx: Context, code: AdminErrorCode, message: string, options?: ErrorOptions): Response;
}

/** Ключ лимитера: IPv6 агрегируется до /64, иначе ротация адресов растит Map. */
function rateIpKey(ip: string): string {
  if (isIP(ip) !== 6) return `ip:${ip}`;
  let normalized: string;
  try {
    // URL парсер приводит IPv6 к канонической compressed-форме; иначе
    // 2001:0db8:: и 2001:db8:: дают разные ключи.
    normalized = new URL(`http://[${ip}]`).hostname.slice(1, -1);
  } catch {
    return `ip:${ip.toLowerCase()}`;
  }
  const [head = '', tail = ''] = normalized.split('::');
  const left = head === '' ? [] : head.split(':');
  const right = tail === '' ? [] : tail.split(':');
  const raw = [
    ...left,
    ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'),
    ...right,
  ];
  const groups = raw.map((group) => group.replace(/^0+/u, '') || '0');
  const ipv4Of = (high: string, low: string): string => {
    const value = (Number.parseInt(high, 16) * 65_536 + Number.parseInt(low, 16)).toString();
    return `ip:${[24, 16, 8, 0].map((shift) => String((Number(value) >>> shift) & 255)).join('.')}`;
  };
  // IPv4-mapped (::ffff:0:0/96) и NAT64 (64:ff9b::/96): встроенный IPv4
  // должен считаться как IPv4, иначе разные клиенты схлопываются в /64.
  if (groups.slice(0, 5).every((group) => group === '0') && groups[5] === 'ffff') {
    return ipv4Of(groups[6] ?? '0', groups[7] ?? '0');
  }
  if (
    groups[0] === '64' &&
    groups[1] === 'ff9b' &&
    groups.slice(2, 6).every((group) => group === '0')
  ) {
    return ipv4Of(groups[6] ?? '0', groups[7] ?? '0');
  }
  return `ipv6:${groups.slice(0, 4).join(':')}::/64`;
}

/**
 * Вход, второй фактор и выход. Не знает о SQLite: пользователи, сессии,
 * челленджи и аудит приходят портами.
 */
export class AdminAuthService {
  readonly #deps: AuthServiceDeps;

  constructor(deps: AuthServiceDeps) {
    this.#deps = deps;
  }

  /** @internal HTTP-обработчик GET /api/session. */
  handleSession(ctx: Context): Response {
    const deps = this.#deps;
    const lookup = deps.lookupSession(ctx);
    if (lookup.kind === 'valid') {
      const session: AdminAuthenticatedSession = {
        authenticated: true,
        actor: deps.actorFor(lookup.actorId),
        csrfToken: lookup.csrfToken,
        expiresAt: lookup.expiresAt,
      };
      return deps.success(ctx, session);
    }
    const anonymous: AdminSessionView = { authenticated: false };
    return deps.success(
      ctx,
      anonymous,
      lookup.kind === 'invalid' || lookup.kind === 'expired'
        ? [['set-cookie', deps.clearSessionCookie()]]
        : [],
    );
  }

  /** @internal HTTP-обработчик POST /api/session. */
  async handleLogin(ctx: Context): Promise<Response> {
    const deps = this.#deps;
    if (!deps.isAllowedOrigin(ctx)) {
      return deps.error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const nowMs = deps.now().getTime();
    const auditNow = new Date(nowMs);
    const ip = ctx.ip ?? 'unknown';
    const ipKey = `login-ip:${rateIpKey(ip)}`;
    const blockedForMs = await this.#rateBlockedFor(ipKey);
    if (blockedForMs > 0) {
      deps.auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      return this.#rateLimited(ctx, blockedForMs);
    }

    let raw: unknown;
    try {
      raw = await ctx.parseBody();
    } catch {
      return deps.error(ctx, 'invalid_input', MESSAGES.invalid_input);
    }
    if (
      !isPlainRecord(raw) ||
      typeof raw.password !== 'string' ||
      raw.password.length === 0 ||
      raw.password.length > 1024
    ) {
      deps.auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'invalid_input',
      );
      return deps.error(ctx, 'invalid_input', 'Ожидается JSON с полем password');
    }
    const password = raw.password;
    const usernameRaw = raw.username;
    const username =
      typeof usernameRaw === 'string' && usernameRaw.trim() !== ''
        ? usernameRaw.trim().toLowerCase()
        : deps.ownerUsername;
    const pairKey = `login:${rateIpKey(ip)}:${username.slice(0, 64)}`;
    // Попытка резервируется ДО scrypt: иначе параллельный залп успевает
    // пройти peek, пока ни один не записался в consume.
    const reservation = await deps.rateLimiter.consume(pairKey, {
      limit: deps.rateMaxAttempts,
      windowMs: deps.rateWindowMs,
    });
    if (!reservation.allowed) {
      deps.auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      return this.#rateLimited(ctx, reservation.resetAt - nowMs);
    }
    if (!USERNAME_PATTERN.test(username)) {
      // Пара уже зарезервирована; дополнительно считаем только IP.
      await this.#recordRateFailure(ipKey);
      deps.auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'invalid_credentials',
      );
      return deps.error(ctx, 'invalid_credentials', MESSAGES.invalid_credentials);
    }
    const user = deps.readUserByName(username);
    const activeUser = user?.disabled_at === null ? user : undefined;
    const passwordHash = activeUser?.password_hash ?? DUMMY_PASSWORD_HASH;
    const passwordMatches = await verifyAdminPassword(password, passwordHash);
    const valid = activeUser !== undefined && passwordMatches;
    if (!valid) {
      // Пара зарезервирована до scrypt; считаем IP отдельно.
      await this.#recordRateFailure(ipKey);
      deps.auditBestEffort(
        auditNow,
        'anonymous',
        'session.login',
        ctx.requestId,
        'error',
        'invalid_credentials',
      );
      return deps.error(ctx, 'invalid_credentials', MESSAGES.invalid_credentials);
    }
    if (needsAdminPasswordRehash(activeUser.password_hash)) {
      try {
        const upgraded = await hashAdminPassword(password);
        deps.updatePasswordHash(activeUser.id, upgraded);
      } catch {
        // Перехеширование — оптимизация: вход уже подтверждён текущим хешем.
      }
    }
    // Успех сбрасывает только пару «IP + логин»: общий лимит по IP остаётся,
    // иначе вход своим аккаунтом обнулял бы защиту перебора чужого.
    await deps.rateLimiter.reset(pairKey);
    deps.auditBestEffort(auditNow, activeUser.id, 'session.login', ctx.requestId, 'ok', undefined, {
      username,
      mfa: activeUser.totp_enabled_at !== null,
    });

    if (activeUser.totp_enabled_at !== null) {
      const challenge = deps.createMfaChallenge(nowMs, activeUser.id);
      const view: AdminMfaChallenge = {
        authenticated: false,
        mfaRequired: true,
        challengeToken: challenge.token,
        expiresAt: challenge.expiresAt,
      };
      return deps.success(ctx, view);
    }

    const { session, headers } = deps.createSession(ctx, nowMs, activeUser.id);
    return deps.success(ctx, session, headers);
  }

  /** @internal HTTP-обработчик POST /api/session/mfa: второй шаг входа. */
  async handleMfa(ctx: Context): Promise<Response> {
    const deps = this.#deps;
    if (!deps.isAllowedOrigin(ctx)) {
      return deps.error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const nowMs = deps.now().getTime();
    const auditNow = new Date(nowMs);
    const mfaIp = rateIpKey(ctx.ip ?? 'unknown');
    const ipKey = `mfa-ip:${mfaIp}`;
    const blockedForMs = await this.#rateBlockedFor(ipKey);
    if (blockedForMs > 0) {
      deps.auditBestEffort(
        auditNow,
        'anonymous',
        'session.mfa',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      return this.#rateLimited(ctx, blockedForMs);
    }

    let raw: unknown;
    try {
      raw = await ctx.parseBody();
    } catch {
      return deps.error(ctx, 'invalid_input', MESSAGES.invalid_input);
    }
    if (
      !isPlainRecord(raw) ||
      typeof raw.challengeToken !== 'string' ||
      !/^[A-Za-z0-9_-]{20,200}$/u.test(raw.challengeToken) ||
      typeof raw.code !== 'string' ||
      raw.code.length === 0 ||
      raw.code.length > 64
    ) {
      return deps.error(ctx, 'invalid_input', 'Ожидается JSON с полями challengeToken и code');
    }

    const tokenHash = hashToken(raw.challengeToken);
    const challenge = deps.mfa.find(tokenHash);
    if (challenge === undefined) {
      deps.auditBestEffort(
        auditNow,
        'anonymous',
        'session.mfa',
        ctx.requestId,
        'error',
        'unauthenticated',
      );
      return deps.error(ctx, 'unauthenticated', 'Код больше не действует — войдите заново');
    }
    if (Date.parse(challenge.expires_at) <= nowMs) {
      deps.auditBestEffort(
        auditNow,
        challenge.actor_id,
        'session.mfa',
        ctx.requestId,
        'error',
        'session_expired',
      );
      deps.mfa.delete(tokenHash);
      return deps.error(ctx, 'session_expired', 'Время на ввод кода истекло — войдите заново');
    }
    if (challenge.attempts >= MFA_MAX_ATTEMPTS) {
      deps.auditBestEffort(
        auditNow,
        challenge.actor_id,
        'session.mfa',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      deps.mfa.delete(tokenHash);
      return deps.error(ctx, 'rate_limited', MESSAGES.rate_limited);
    }

    const challengeUser = deps.readUser(challenge.actor_id);
    if (challengeUser?.disabled_at !== null) {
      deps.auditBestEffort(
        auditNow,
        challenge.actor_id,
        'session.mfa',
        ctx.requestId,
        'error',
        'unauthenticated',
      );
      deps.mfa.delete(tokenHash);
      return deps.error(ctx, 'unauthenticated', 'Пользователь недоступен');
    }
    const secret = challengeUser.totp_secret;
    const attemptKey = `mfa:${mfaIp}:${challengeUser.id}`;
    const attemptBlockedForMs = await this.#rateBlockedFor(attemptKey);
    if (attemptBlockedForMs > 0) {
      deps.auditBestEffort(
        auditNow,
        challengeUser.id,
        'session.mfa',
        ctx.requestId,
        'error',
        'rate_limited',
      );
      return this.#rateLimited(ctx, attemptBlockedForMs);
    }
    const totpStep = secret === null ? null : findTotpStep(secret, raw.code, nowMs);
    // Шаг «занимается» до выдачи сессии: повторный код в том же окне не пройдёт.
    const totpValid = totpStep !== null && deps.mfa.claimTotpStep(challengeUser.id, totpStep);
    const recoveryValid =
      !totpValid &&
      deps.mfa.consumeRecoveryCode(raw.code, new Date(nowMs).toISOString(), challengeUser.id);
    if (!totpValid && !recoveryValid) {
      deps.mfa.incrementAttempts(tokenHash);
      await this.#recordRateFailure(attemptKey);
      await this.#recordRateFailure(ipKey);
      deps.auditBestEffort(
        auditNow,
        challengeUser.id,
        'session.mfa',
        ctx.requestId,
        'error',
        'invalid_credentials',
      );
      return deps.error(ctx, 'invalid_credentials', 'Неверный код подтверждения');
    }

    deps.mfa.delete(tokenHash);
    deps.auditBestEffort(
      auditNow,
      challengeUser.id,
      'session.mfa',
      ctx.requestId,
      'ok',
      undefined,
      {
        username: challengeUser.username,
      },
    );
    const { session, headers } = deps.createSession(ctx, nowMs, challengeUser.id);
    return deps.success(ctx, session, headers);
  }

  /** @internal HTTP-обработчик DELETE /api/session. */
  handleLogout(ctx: Context): Response {
    const deps = this.#deps;
    if (!deps.isAllowedOrigin(ctx)) {
      return deps.error(ctx, 'origin_failed', MESSAGES.origin_failed);
    }
    const lookup = deps.lookupSession(ctx);
    if (lookup.kind !== 'valid') {
      return deps.unauthorized(ctx, lookup);
    }
    if (!deps.csrfMatches(ctx, lookup.csrfToken)) {
      return deps.error(ctx, 'csrf_failed', MESSAGES.csrf_failed);
    }
    deps.auditBestEffort(deps.now(), lookup.actorId, 'session.logout', ctx.requestId, 'ok');
    deps.deleteSession(lookup.tokenHash);
    const anonymous: AdminSessionView = { authenticated: false };
    return deps.success(ctx, anonymous, [['set-cookie', deps.clearSessionCookie()]]);
  }

  /** Сколько миллисекунд ключ ещё заблокирован; 0 — можно пробовать. */
  async #rateBlockedFor(key: string): Promise<number> {
    const deps = this.#deps;
    const result = await deps.rateLimiter.peek(key, {
      limit: deps.rateMaxAttempts,
      windowMs: deps.rateWindowMs,
    });
    if (result.allowed) return 0;
    // Минимум 1 мс: у порта могут быть свои часы (Redis TIME, внешний stub),
    // и «заблокировано, но resetAt в прошлом» не должно открывать вход.
    // Верхняя граница — окно: расхождение часов не должно давать Retry-After
    // в часы или заставлять клиента ретраить каждую секунду.
    return Math.min(deps.rateWindowMs, Math.max(1, result.resetAt - deps.now().getTime()));
  }

  /** 429 с Retry-After в секундах; ms уже ограничены окном политики. */
  #rateLimited(ctx: Context, blockedForMs: number): Response {
    const deps = this.#deps;
    const clamped = Math.min(deps.rateWindowMs, Math.max(1, blockedForMs));
    const retryAfter = Math.max(1, Math.ceil(clamped / 1000));
    return deps.error(ctx, 'rate_limited', MESSAGES.rate_limited, {
      headers: [['retry-after', String(retryAfter)]],
    });
  }

  /** Неудачная попытка: счётчик ключа растёт, отказ не сбрасывает окно. */
  async #recordRateFailure(key: string): Promise<void> {
    const deps = this.#deps;
    await deps.rateLimiter.consume(key, {
      limit: deps.rateMaxAttempts,
      windowMs: deps.rateWindowMs,
    });
  }
}
