import { mkdtempSync, rmSync } from 'node:fs';
import { scryptSync } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createApp, type App } from '@angarika/core';
import {
  createMemorySettingsStore,
  createSettings,
  createSqliteSettingsStore,
  defineSettings,
  type SettingsSchema,
} from '@angarika/settings';
import {
  ADMIN_API_VERSION,
  ADMIN_CSRF_HEADER,
  AdminCommandError,
  defineAdminCommand,
  type AdminAuditEvent,
  type AdminAuthenticatedSession,
  type AdminCommandDefinition,
  type AdminErrorCode,
  type AdminManifest,
  type AdminMfaChallenge,
  type AdminResponse,
  type AdminSuccessResponse,
  type AdminSystemInfo,
} from './index.js';
import {
  createAdmin,
  createAdminFeature,
  hashAdminPassword,
  registerAuditAdmin,
  registerSecurityAdmin,
  registerSettingsAdmin,
  registerUsersAdmin,
  totpCode,
  type AdminOptions,
} from './feature.js';

const ORIGIN = 'https://admin.example';
const TEST_PASSWORD = 'correct horse battery staple';
let passwordHash = '';

beforeAll(async () => {
  passwordHash = await hashAdminPassword(TEST_PASSWORD);
});

describe('учётные данные владельца', () => {
  it('перехеширует scrypt v1 при успешном входе', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'angarika-admin-rehash-'));
    const databasePath = join(dir, 'admin.sqlite');
    const salt = Buffer.from('legacy-admin-salt');
    const legacy = [
      'scrypt',
      '1',
      '16384',
      '8',
      '1',
      salt.toString('base64url'),
      scryptSync(TEST_PASSWORD, salt, 64, {
        N: 16_384,
        r: 8,
        p: 1,
        maxmem: 64 * 1024 * 1024,
      }).toString('base64url'),
    ].join('$');
    cleanup.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    const admin = createAdmin({ passwordHash: legacy, allowedOrigins: [ORIGIN], databasePath });
    cleanup.push(() => {
      admin.close();
    });
    const app = createApp().mount(createAdminFeature(), { admin });
    await app.start();
    cleanup.push(async () => {
      await app.stop();
    });

    await expect(login(app)).resolves.toMatchObject({ session: { authenticated: true } });

    const db = new DatabaseSync(databasePath);
    const row = db
      .prepare("SELECT password_hash FROM _angarika_admin_users WHERE username = 'owner'")
      .get() as { readonly password_hash?: string } | undefined;
    db.close();
    expect(row?.password_hash?.startsWith('scrypt$2$131072$')).toBe(true);
  });

  it('первый запуск переносит хеш из env в SQLite, дальше база — источник правды', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'angarika-admin-credentials-'));
    const databasePath = join(dir, 'admin.sqlite');
    cleanup.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    const first = createAdmin({
      passwordHash,
      allowedOrigins: [ORIGIN],
      databasePath,
    });
    first.close();

    const migrated = new DatabaseSync(databasePath);
    const credentialRow = migrated
      .prepare("SELECT password_hash FROM _angarika_admin_users WHERE username = 'owner'")
      .get() as { readonly password_hash?: string } | undefined;
    const version = migrated.prepare('PRAGMA user_version').get() as {
      readonly user_version?: number;
    };
    migrated.close();
    expect(credentialRow?.password_hash).toBe(passwordHash);
    expect(version.user_version).toBe(6);

    // Перезапуск без env-хеша: пароль берётся из базы.
    const second = createAdmin({ allowedOrigins: [ORIGIN], databasePath });
    cleanup.push(() => {
      second.close();
    });
    const app = createApp().mount(createAdminFeature(), { admin: second });
    await app.start();
    cleanup.push(() => app.stop());
    await expect(login(app)).resolves.toMatchObject({ session: { authenticated: true } });
    await expect(login(app, 'другой пароль вообще')).rejects.toThrow();
  });

  it('без env-хеша и без записи в базе падает с actionable-сообщением', () => {
    expect(() => createAdmin({ allowedOrigins: [ORIGIN], databasePath: ':memory:' })).toThrow(
      /нет пользователей/u,
    );
  });
});

describe('смена пароля и управление сессиями', () => {
  interface SessionItem {
    readonly id: string;
    readonly createdAt: string;
    readonly expiresAt: string;
    readonly current: boolean;
  }

  async function withSecurity(): Promise<{
    readonly admin: ReturnType<typeof createAdmin>;
    readonly app: App;
  }> {
    return setup({}, (admin) => {
      registerSecurityAdmin(admin);
    });
  }

  it('показывает сессии, отзывает чужую и оставляет текущую', async () => {
    const { app } = await withSecurity();
    const first = await login(app);
    const second = await login(app);

    const listed = await app.fetch(
      request('/api/commands/security.sessions', {
        origin: ORIGIN,
        cookie: first.cookie,
        csrf: first.csrf,
        body: {},
      }),
    );
    const listedBody = await readJson<{ items: readonly SessionItem[] }>(listed);
    if (!listedBody.ok) throw new Error('нет списка сессий');
    expect(listedBody.data.items).toHaveLength(2);
    expect(listedBody.data.items.filter((item) => item.current)).toHaveLength(1);
    expect(listedBody.data.items[0]?.expiresAt).not.toBe('');
    const other = listedBody.data.items.find((item) => !item.current);
    if (other === undefined) throw new Error('нет второй сессии');

    const revoked = await app.fetch(
      request('/api/commands/security.revokeSession', {
        origin: ORIGIN,
        cookie: first.cookie,
        csrf: first.csrf,
        body: { id: other.id },
      }),
    );
    expect(revoked.status).toBe(200);
    await expect(readJson(revoked)).resolves.toMatchObject({ ok: true, data: { removed: 1 } });

    const revokedSession = await app.fetch(request('/api/manifest', { cookie: second.cookie }));
    expect(revokedSession.status).toBe(401);
    const currentSession = await app.fetch(request('/api/manifest', { cookie: first.cookie }));
    expect(currentSession.status).toBe(200);
  });

  it('меняет пароль, завершает остальные сессии и не пишет пароли в аудит', async () => {
    const { admin, app } = await withSecurity();
    const current = await login(app);
    const other = await login(app);
    const nextPassword = 'новая длинная фраза для входа';

    const wrong = await app.fetch(
      request('/api/commands/security.changePassword', {
        origin: ORIGIN,
        cookie: current.cookie,
        csrf: current.csrf,
        body: { currentPassword: 'не тот пароль', newPassword: nextPassword },
      }),
    );
    expect(wrong.status).toBe(400);
    expectErrorCode(await readJson(wrong), 'invalid_input');

    const short = await app.fetch(
      request('/api/commands/security.changePassword', {
        origin: ORIGIN,
        cookie: current.cookie,
        csrf: current.csrf,
        body: { currentPassword: TEST_PASSWORD, newPassword: 'short' },
      }),
    );
    expect(short.status).toBe(400);
    const shortBody = await readJson<unknown>(short);
    if (shortBody.ok) throw new Error('ожидалась ошибка политики');
    expect(shortBody.error.code).toBe('validation_error');
    expect(shortBody.error.issues?.[0]?.path).toEqual(['newPassword']);

    const changed = await app.fetch(
      request('/api/commands/security.changePassword', {
        origin: ORIGIN,
        cookie: current.cookie,
        csrf: current.csrf,
        body: { currentPassword: TEST_PASSWORD, newPassword: nextPassword },
      }),
    );
    expect(changed.status).toBe(200);
    await expect(readJson(changed)).resolves.toMatchObject({
      ok: true,
      data: { sessionsRevoked: 1 },
    });

    // Текущая сессия жива, вторая — нет.
    expect((await app.fetch(request('/api/manifest', { cookie: current.cookie }))).status).toBe(
      200,
    );
    expect((await app.fetch(request('/api/manifest', { cookie: other.cookie }))).status).toBe(401);
    // Старый пароль больше не подходит, новый — да.
    await expect(login(app, TEST_PASSWORD)).rejects.toThrow();
    await expect(login(app, nextPassword)).resolves.toMatchObject({
      session: { authenticated: true },
    });

    const audit = await admin.listAudit({ commandId: 'security.changePassword' });
    expect(audit.items.map((item) => item.result)).toEqual(['ok', 'error', 'error']);
    const auditText = JSON.stringify(audit.items);
    expect(auditText).not.toContain(nextPassword);
    expect(auditText).not.toContain(TEST_PASSWORD);
    expect(audit.items[0]?.details).toEqual({ sessionsRevoked: 1 });
  }, 20_000);

  it('«выйти на всех устройствах» завершает и текущую сессию', async () => {
    const { admin, app } = await withSecurity();
    const current = await login(app);
    const other = await login(app);

    const manifest = await app.fetch(request('/api/manifest', { cookie: current.cookie }));
    const manifestBody = await readJson<AdminManifest>(manifest);
    if (!manifestBody.ok) throw new Error('нет манифеста');
    const logoutEverywhere = manifestBody.data.commands.find(
      (command) => command.id === 'security.logoutEverywhere',
    );
    expect(logoutEverywhere).toMatchObject({ danger: true, mutates: true });

    const response = await app.fetch(
      request('/api/commands/security.logoutEverywhere', {
        origin: ORIGIN,
        cookie: current.cookie,
        csrf: current.csrf,
        body: {},
      }),
    );
    expect(response.status).toBe(200);
    await expect(readJson(response)).resolves.toMatchObject({ data: { removed: 2 } });
    expect((await app.fetch(request('/api/manifest', { cookie: current.cookie }))).status).toBe(
      401,
    );
    expect((await app.fetch(request('/api/manifest', { cookie: other.cookie }))).status).toBe(401);
    await expect(admin.listSessions(undefined)).resolves.toHaveLength(0);
  });

  it('сессии не отзываются чужой cookie и требуют CSRF', async () => {
    const { app } = await withSecurity();
    const loggedIn = await login(app);
    const items = await app.fetch(
      request('/api/commands/security.sessions', {
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: {},
      }),
    );
    const itemsBody = await readJson<{ items: readonly SessionItem[] }>(items);
    if (!itemsBody.ok) throw new Error('нет сессий');
    const target = itemsBody.data.items[0]?.id ?? '';

    const withoutCsrf = await app.fetch(
      request('/api/commands/security.revokeSession', {
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        body: { id: target },
      }),
    );
    expect(withoutCsrf.status).toBe(403);
    expectErrorCode(await readJson(withoutCsrf), 'csrf_failed');
  });
});

describe('аудит: пределы хранения и выгрузка', () => {
  it('выгружает отфильтрованные записи и отклоняет кривые даты', async () => {
    const { app } = await setup({}, (admin) => {
      admin.registerCommand(
        defineAdminCommand({
          id: 'notes.touch',
          title: 'Заметка',
          capability: 'content.write',
          mutates: true,
          run: () => ({ touched: true }),
        }),
      );
      registerAuditAdmin(admin);
    });
    const loggedIn = await login(app);
    for (let index = 0; index < 3; index += 1) {
      const response = await app.fetch(
        request('/api/commands/notes.touch', {
          origin: ORIGIN,
          cookie: loggedIn.cookie,
          csrf: loggedIn.csrf,
          body: {},
        }),
      );
      expect(response.status).toBe(200);
    }

    const exported = await app.fetch(
      request('/api/commands/audit.export', {
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: { commandId: 'notes.touch', limit: 10 },
      }),
    );
    const exportedBody = await readJson<{ items: readonly AdminAuditEvent[] }>(exported);
    if (!exportedBody.ok) throw new Error('нет выгрузки');
    expect(exportedBody.data.items).toHaveLength(3);
    expect(exportedBody.data.items.map((item) => item.id)).toEqual(
      [...exportedBody.data.items.map((item) => item.id)].sort((left, right) => left - right),
    );

    const invalid = await app.fetch(
      request('/api/commands/audit.export', {
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: { since: 'вчера' },
      }),
    );
    expect(invalid.status).toBe(400);
    expectErrorCode(await readJson(invalid), 'validation_error');
  });

  it('чистит старые записи по команде и держит предел maxRows', async () => {
    const { admin, app } = await setup({}, (configured) => {
      configured.registerCommand(
        defineAdminCommand({
          id: 'notes.touch',
          title: 'Заметка',
          capability: 'content.write',
          mutates: true,
          run: () => ({ touched: true }),
        }),
      );
      registerAuditAdmin(configured);
    });
    const loggedIn = await login(app);
    for (let index = 0; index < 4; index += 1) {
      await app.fetch(
        request('/api/commands/notes.touch', {
          origin: ORIGIN,
          cookie: loggedIn.cookie,
          csrf: loggedIn.csrf,
          body: {},
        }),
      );
    }
    expect(
      (await admin.listAudit({ commandId: 'notes.touch' })).items.length,
    ).toBeGreaterThanOrEqual(4);

    const pruned = await app.fetch(
      request('/api/commands/audit.prune', {
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: { maxRows: 2 },
      }),
    );
    expect(pruned.status).toBe(200);
    // В журнале 5 записей (вход + 4 заметки): maxRows=2 оставляет две новые.
    await expect(readJson(pruned)).resolves.toMatchObject({ ok: true, data: { removed: 3 } });
    // После prune сама команда тоже пишет запись: 2 оставшихся + prune.
    expect((await admin.listAudit()).items).toHaveLength(3);

    const manifest = await app.fetch(request('/api/manifest', { cookie: loggedIn.cookie }));
    const manifestBody = await readJson<AdminManifest>(manifest);
    if (!manifestBody.ok) throw new Error('нет манифеста');
    expect(
      manifestBody.data.commands.find((command) => command.id === 'audit.prune'),
    ).toMatchObject({ danger: true, mutates: true });
  });

  it('применяет auditRetention на старте и при записи', async () => {
    let nowMs = Date.parse('2026-01-01T00:00:00.000Z');
    const admin = createAdmin({
      passwordHash,
      allowedOrigins: [ORIGIN],
      databasePath: ':memory:',
      now: () => new Date(nowMs),
      auditRetention: { maxAgeDays: 30 },
    });
    cleanup.push(() => {
      admin.close();
    });
    admin.registerCommand(
      defineAdminCommand({
        id: 'notes.touch',
        title: 'Заметка',
        capability: 'content.write',
        mutates: true,
        run: () => ({ touched: true }),
      }),
    );
    const app = createApp().mount(createAdminFeature(), { admin });
    await app.start();
    cleanup.push(() => app.stop());
    const loggedIn = await login(app);

    await app.fetch(
      request('/api/commands/notes.touch', {
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: {},
      }),
    );
    expect((await admin.listAudit({ commandId: 'notes.touch' })).items).toHaveLength(1);

    nowMs += 40 * 24 * 60 * 60 * 1000;
    await expect(admin.pruneAudit()).resolves.toBe(2);
    expect((await admin.listAudit()).items).toHaveLength(0);
  });
});

describe('миграция схемы', () => {
  it('доводит базу версии 1 до v2, сохраняя старые сессии', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'angarika-admin-migrate-'));
    const databasePath = join(dir, 'admin.sqlite');
    cleanup.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });

    const legacy = new DatabaseSync(databasePath);
    legacy.exec(`
      CREATE TABLE _angarika_admin_sessions (
        id_hash TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        csrf_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE TABLE _angarika_admin_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        command_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        result TEXT NOT NULL CHECK(result IN ('ok', 'error')),
        error_code TEXT,
        details_json TEXT
      );
      INSERT INTO _angarika_admin_sessions
        (id_hash, actor_id, csrf_token, created_at, expires_at)
        VALUES ('legacy-hash', 'owner', 'legacy-csrf', '2026-01-01T00:00:00.000Z', '2999-01-01T00:00:00.000Z');
    `);
    legacy.close();

    const admin = createAdmin({ passwordHash, allowedOrigins: [ORIGIN], databasePath });
    cleanup.push(() => {
      admin.close();
    });
    await expect(admin.listSessions(undefined)).resolves.toEqual([
      expect.objectContaining({ createdAt: '2026-01-01T00:00:00.000Z', current: false }),
    ]);
    expect((await admin.listSessions(undefined))[0]?.id).toMatch(/^[0-9a-f]{32}$/u);

    const checked = new DatabaseSync(databasePath);
    const version = checked.prepare('PRAGMA user_version').get() as {
      readonly user_version?: number;
    };
    checked.close();
    expect(version.user_version).toBe(6);
  });

  it('переносит владельца, 2FA и резервные коды из базы v2 и доезжает до v6', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'angarika-admin-migrate-v2-'));
    const databasePath = join(dir, 'admin.sqlite');
    cleanup.push(() => {
      rmSync(dir, { recursive: true, force: true });
    });
    const legacy = new DatabaseSync(databasePath);
    legacy.exec(`
      CREATE TABLE _angarika_admin_sessions (
        id_hash TEXT PRIMARY KEY,
        actor_id TEXT NOT NULL,
        csrf_token TEXT NOT NULL,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL,
        id TEXT,
        ip TEXT,
        user_agent TEXT
      );
      CREATE TABLE _angarika_admin_audit (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        at TEXT NOT NULL,
        actor_id TEXT NOT NULL,
        command_id TEXT NOT NULL,
        request_id TEXT NOT NULL,
        result TEXT NOT NULL CHECK(result IN ('ok', 'error')),
        error_code TEXT,
        details_json TEXT
      );
      CREATE TABLE _angarika_admin_credentials (
        id INTEGER PRIMARY KEY CHECK(id = 1),
        password_hash TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        updated_by TEXT NOT NULL,
        totp_secret TEXT,
        totp_enabled_at TEXT
      );
      CREATE TABLE _angarika_admin_recovery_codes (
        code_hash TEXT PRIMARY KEY,
        created_at TEXT NOT NULL,
        used_at TEXT
      );
      INSERT INTO _angarika_admin_credentials
        (id, password_hash, updated_at, updated_by, totp_secret, totp_enabled_at)
        VALUES (1, '${passwordHash.replaceAll("'", "''")}', '2026-01-01T00:00:00.000Z', 'owner',
                'JBSWY3DPEHPK3PXP', '2026-01-02T00:00:00.000Z');
      INSERT INTO _angarika_admin_recovery_codes (code_hash, created_at, used_at)
        VALUES ('legacy-recovery-hash', '2026-01-02T00:00:00.000Z', NULL);
      PRAGMA user_version = 2;
    `);
    legacy.close();

    const admin = createAdmin({ allowedOrigins: [ORIGIN], databasePath });
    cleanup.push(() => {
      admin.close();
    });
    await expect(admin.listUsers()).resolves.toEqual([
      expect.objectContaining({ username: 'owner', role: 'owner', mfaEnabled: true }),
    ]);
    await expect(admin.mfaStatus('owner')).resolves.toMatchObject({
      enabled: true,
      enabledAt: '2026-01-02T00:00:00.000Z',
      recoveryCodesLeft: 1,
      pending: false,
    });

    const checked = new DatabaseSync(databasePath);
    const version = checked.prepare('PRAGMA user_version').get() as {
      readonly user_version?: number;
    };
    const columns = checked
      .prepare('PRAGMA table_info(_angarika_admin_users)')
      .all() as unknown as readonly { readonly name: string }[];
    const recovery = checked.prepare('SELECT user_id FROM _angarika_admin_recovery_codes').get() as
      { readonly user_id?: string } | undefined;
    checked.close();
    expect(version.user_version).toBe(6);
    expect(columns.map((column) => column.name)).toContain('totp_last_used_step');
    expect(recovery?.user_id).toBe('owner');
  });
});

const cleanup: (() => void | Promise<void>)[] = [];
afterEach(async () => {
  while (cleanup.length > 0) {
    await cleanup.pop()?.();
  }
});

interface TestAdmin {
  readonly admin: ReturnType<typeof createAdmin>;
  readonly app: App;
}

async function setup(
  options: Partial<AdminOptions> = {},
  configure?: (admin: ReturnType<typeof createAdmin>) => void,
): Promise<TestAdmin> {
  const admin = createAdmin({
    passwordHash,
    allowedOrigins: [ORIGIN],
    databasePath: ':memory:',
    ...options,
  });
  configure?.(admin);
  const app = createApp().mount(createAdminFeature(), { admin });
  await app.start();
  cleanup.push(async () => {
    await app.stop();
    admin.close();
  });
  return { admin, app };
}

interface RequestOptions {
  readonly method?: string;
  readonly body?: unknown;
  readonly rawBody?: string;
  readonly cookie?: string;
  readonly csrf?: string;
  readonly origin?: string | null;
  readonly headers?: Readonly<Record<string, string>>;
}

function request(path: string, options: RequestOptions = {}): Request {
  const headers = new Headers(options.headers);
  if (options.cookie !== undefined) headers.set('cookie', options.cookie);
  if (options.csrf !== undefined) headers.set(ADMIN_CSRF_HEADER, options.csrf);
  if (options.origin !== undefined && options.origin !== null)
    headers.set('origin', options.origin);
  let body: string | undefined;
  if (options.rawBody !== undefined) {
    headers.set('content-type', 'application/json');
    body = options.rawBody;
  } else if (options.body !== undefined) {
    headers.set('content-type', 'application/json');
    body = JSON.stringify(options.body);
  }
  return new Request(`${ORIGIN}${path}`, {
    method: options.method ?? (options.body === undefined ? 'GET' : 'POST'),
    headers,
    ...(body === undefined ? {} : { body }),
  });
}

async function readJson<T>(response: Response): Promise<AdminResponse<T>> {
  return (await response.json()) as AdminResponse<T>;
}

function expectErrorCode(body: AdminResponse<unknown>, code: AdminErrorCode): void {
  expect(body.ok).toBe(false);
  if (body.ok) throw new Error('ожидался error-envelope');
  expect(body.apiVersion).toBe(ADMIN_API_VERSION);
  expect(body.error.code).toBe(code);
  expect(body.error.requestId).not.toBe('');
}

interface LoggedIn {
  readonly cookie: string;
  readonly csrf: string;
  readonly session: AdminAuthenticatedSession;
  readonly setCookie: string;
  readonly body: AdminSuccessResponse<AdminAuthenticatedSession>;
}

async function login(app: App, password = TEST_PASSWORD): Promise<LoggedIn> {
  const response = await app.fetch(
    request('/api/session', {
      method: 'POST',
      origin: ORIGIN,
      body: { password },
    }),
  );
  expect(response.status).toBe(200);
  const body = await readJson<AdminAuthenticatedSession>(response);
  if (!body.ok) throw new Error(`login failed: ${body.error.code}`);
  const setCookie = response.headers.get('set-cookie') ?? '';
  const cookie = setCookie.split(';')[0] ?? '';
  expect(cookie).toContain('angarika_admin_session=');
  return {
    cookie,
    csrf: body.data.csrfToken,
    session: body.data,
    setCookie,
    body,
  };
}

function simpleStringSchema(nonEmpty = false): SettingsSchema<string> {
  return {
    '~standard': {
      version: 1,
      vendor: 'test',
      validate(value) {
        if (typeof value !== 'string') return { issues: [{ message: 'Ожидается строка' }] };
        if (nonEmpty && value.trim() === '') {
          return { issues: [{ message: 'Строка не может быть пустой' }] };
        }
        return { value };
      },
    },
  };
}

describe('вход, сессия и cookies', () => {
  it('несуществующий логин не отличается по времени от неверного пароля', async () => {
    const { app } = await setup({ loginRateLimit: { maxAttempts: 100 } });
    const sample = async (username: string, password: string): Promise<number> => {
      const started = performance.now();
      await app.fetch(
        request('/api/session', {
          method: 'POST',
          origin: ORIGIN,
          body: { username, password },
        }),
      );
      return performance.now() - started;
    };
    const median = (values: number[]): number => {
      const sorted = [...values].sort((left, right) => left - right);
      return sorted[Math.floor(sorted.length / 2)] ?? 0;
    };

    await sample('owner', 'warming up');
    const missing = median([
      await sample('nobody', 'wrong password'),
      await sample('nobody', 'wrong password'),
      await sample('nobody', 'wrong password'),
    ]);
    const wrong = median([
      await sample('owner', 'wrong password'),
      await sample('owner', 'wrong password'),
      await sample('owner', 'wrong password'),
    ]);

    expect(missing).toBeGreaterThan(1);
    expect(Math.max(missing, wrong) / Math.min(missing, wrong)).toBeLessThan(6);
  }, 20_000);

  it('без входа возвращает только анонимную сессию, а данные требуют cookie', async () => {
    const { app } = await setup();

    const anonymous = await app.fetch(request('/api/session'));
    expect(anonymous.status).toBe(200);
    expect(anonymous.headers.get('cache-control')).toBe('no-store');
    expect(anonymous.headers.get('x-frame-options')).toBe('DENY');
    await expect(readJson(anonymous)).resolves.toEqual({
      ok: true,
      apiVersion: ADMIN_API_VERSION,
      data: { authenticated: false },
    });

    for (const path of ['/api/manifest', '/api/system']) {
      const response = await app.fetch(request(path));
      expect(response.status).toBe(401);
      expect(response.headers.get('content-type')).toContain('application/json');
      expectErrorCode(await readJson(response), 'unauthenticated');
    }
  });

  it('вход проверяет Origin и пароль, выдаёт защищённую HttpOnly cookie и CSRF', async () => {
    const { app } = await setup();

    const wrongOrigin = await app.fetch(
      request('/api/session', {
        method: 'POST',
        origin: 'https://evil.example',
        body: { password: TEST_PASSWORD },
      }),
    );
    expect(wrongOrigin.status).toBe(403);
    expect(wrongOrigin.headers.get('set-cookie')).toBeNull();
    expectErrorCode(await readJson(wrongOrigin), 'origin_failed');

    const missingOrigin = await app.fetch(
      request('/api/session', { method: 'POST', body: { password: TEST_PASSWORD } }),
    );
    expect(missingOrigin.status).toBe(403);
    expectErrorCode(await readJson(missingOrigin), 'origin_failed');

    const wrongPassword = await app.fetch(
      request('/api/session', {
        method: 'POST',
        origin: ORIGIN,
        body: { password: 'not the password' },
      }),
    );
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.headers.get('set-cookie')).toBeNull();
    expectErrorCode(await readJson(wrongPassword), 'invalid_credentials');

    const loggedIn = await login(app);
    expect(loggedIn.session.authenticated).toBe(true);
    expect(loggedIn.session.actor.id).toBe('owner');
    expect(loggedIn.session.actor.capabilities).toContain('system.read');
    expect(loggedIn.session.csrfToken).not.toBe('');
    expect(loggedIn.session.expiresAt).not.toBe('');
    expect(loggedIn.setCookie).toContain('HttpOnly');
    expect(loggedIn.setCookie).toContain('Secure');
    expect(loggedIn.setCookie).toContain('SameSite=Strict');
    expect(loggedIn.setCookie).toContain('Path=/');
    expect(loggedIn.setCookie).toContain('Max-Age=43200');
    expect(loggedIn.setCookie).not.toContain('Domain=');

    const current = await app.fetch(request('/api/session', { cookie: loggedIn.cookie }));
    const view = await readJson<AdminAuthenticatedSession | { authenticated: false }>(current);
    expect(view.ok).toBe(true);
    if (!view.ok) throw new Error('ожидался success-envelope');
    expect(view.data).toEqual(loggedIn.session);

    const forged = await app.fetch(
      request('/api/session', {
        cookie: 'angarika_admin_session=AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
      }),
    );
    const forgedView = await readJson<{ authenticated: boolean }>(forged);
    expect(forgedView.ok).toBe(true);
    if (!forgedView.ok) throw new Error('ожидался success-envelope');
    expect(forgedView.data).toEqual({ authenticated: false });
    expect(forged.headers.get('set-cookie')).toContain('Max-Age=0');
  });

  it('выход требует CSRF и Origin и немедленно отзывает серверную сессию', async () => {
    const { app } = await setup();
    const loggedIn = await login(app);

    const noCsrf = await app.fetch(
      request('/api/session', {
        method: 'DELETE',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
      }),
    );
    expect(noCsrf.status).toBe(403);
    expectErrorCode(await readJson(noCsrf), 'csrf_failed');
    expect((await app.fetch(request('/api/manifest', { cookie: loggedIn.cookie }))).status).toBe(
      200,
    );

    const wrongOrigin = await app.fetch(
      request('/api/session', {
        method: 'DELETE',
        origin: 'https://evil.example',
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
      }),
    );
    expect(wrongOrigin.status).toBe(403);
    expectErrorCode(await readJson(wrongOrigin), 'origin_failed');

    const logout = await app.fetch(
      request('/api/session', {
        method: 'DELETE',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
      }),
    );
    expect(logout.status).toBe(200);
    expect(logout.headers.get('set-cookie')).toContain('Max-Age=0');
    await expect(readJson(logout)).resolves.toEqual({
      ok: true,
      apiVersion: ADMIN_API_VERSION,
      data: { authenticated: false },
    });

    const afterLogout = await app.fetch(request('/api/manifest', { cookie: loggedIn.cookie }));
    expect(afterLogout.status).toBe(401);
    expectErrorCode(await readJson(afterLogout), 'unauthenticated');
  });

  it('сессия истекает по TTL и перестаёт работать до очистки cookie', async () => {
    let now = new Date('2026-12-23T12:00:00.000Z');
    const { app } = await setup({
      sessionTtlMs: 1_000,
      now: () => new Date(now.getTime()),
    });
    const loggedIn = await login(app);

    now = new Date('2026-12-23T12:00:00.500Z');
    expect((await app.fetch(request('/api/manifest', { cookie: loggedIn.cookie }))).status).toBe(
      200,
    );

    now = new Date('2026-12-23T12:00:01.001Z');
    const expired = await app.fetch(request('/api/manifest', { cookie: loggedIn.cookie }));
    expect(expired.status).toBe(401);
    expect(expired.headers.get('set-cookie')).toContain('Max-Age=0');
    expectErrorCode(await readJson(expired), 'session_expired');

    const session = await app.fetch(request('/api/session', { cookie: loggedIn.cookie }));
    const body = await readJson<{ authenticated: boolean }>(session);
    expect(body.ok).toBe(true);
    if (body.ok) expect(body.data).toEqual({ authenticated: false });
  });

  it('ограничивает перебор пароля и снимает блокировку после окна', async () => {
    let now = new Date('2026-12-23T12:00:00.000Z');
    const { app } = await setup({
      loginRateLimit: { maxAttempts: 2, windowMs: 10_000 },
      now: () => new Date(now.getTime()),
    });
    const attempt = (password: string): Promise<Response> =>
      app.fetch(request('/api/session', { method: 'POST', origin: ORIGIN, body: { password } }));

    expect((await attempt('wrong')).status).toBe(401);
    expect((await attempt('wrong')).status).toBe(401);
    const blocked = await attempt(TEST_PASSWORD);
    expect(blocked.status).toBe(429);
    expect(blocked.headers.get('set-cookie')).toBeNull();
    expect(Number(blocked.headers.get('retry-after'))).toBeGreaterThan(0);
    expectErrorCode(await readJson(blocked), 'rate_limited');

    now = new Date('2026-12-23T12:00:10.001Z');
    const allowedAgain = await attempt(TEST_PASSWORD);
    expect(allowedAgain.status).toBe(200);
  });

  it('валидирует конфигурацию и не принимает пароль в открытом виде', () => {
    expect(() =>
      createAdmin({
        passwordHash: 'plain-text-password',
        allowedOrigins: [ORIGIN],
      }),
    ).toThrow(TypeError);
    expect(() => createAdmin({ passwordHash, allowedOrigins: [] })).toThrow(TypeError);
    expect(() => createAdmin({ passwordHash, allowedOrigins: ['admin.example/path'] })).toThrow(
      TypeError,
    );
    expect(() => createAdmin({ passwordHash, allowedOrigins: [ORIGIN], sessionTtlMs: 0 })).toThrow(
      RangeError,
    );
  });
});

describe('манифест и система', () => {
  it('строит навигацию и команды по манифесту, скрывая недоступные capability', async () => {
    const { app } = await setup(
      {
        capabilities: ['system.read', 'notes.read'],
        app: { name: 'Test App', version: '1.2.3', buildTime: '2026-12-23T10:00:00.000Z' },
      },
      (admin) => {
        admin.registerCommand(
          defineAdminCommand({
            id: 'notes.add',
            title: 'Добавить заметку',
            capability: 'notes.write',
            run: () => ({ added: true }),
          }),
        );
        admin.registerCommand(
          defineAdminCommand({
            id: 'notes.list',
            title: 'Список заметок',
            capability: 'notes.read',
            mutates: false,
            run: () => ({ items: [] }),
          }),
        );
      },
    );
    const loggedIn = await login(app);
    expect(loggedIn.session.actor.capabilities).toEqual(['system.read', 'notes.read']);

    const manifestResponse = await app.fetch(request('/api/manifest', { cookie: loggedIn.cookie }));
    expect(manifestResponse.status).toBe(200);
    const manifest = await readJson<AdminManifest>(manifestResponse);
    if (!manifest.ok) throw new Error('ожидался success-envelope');
    expect(manifest.data.navigation).toEqual([
      { id: 'system', title: 'О системе', kind: 'system', order: 900 },
    ]);
    expect(manifest.data.panels.map((panel) => panel.id)).toEqual(['system']);
    expect(manifest.data.commands).toEqual([
      {
        id: 'notes.list',
        title: 'Список заметок',
        capability: 'notes.read',
        mutates: false,
        danger: false,
      },
    ]);
    expect(manifest.data.actor).toEqual(loggedIn.session.actor);

    const system = await app.fetch(request('/api/system', { cookie: loggedIn.cookie }));
    expect(system.status).toBe(200);
    const info = await readJson<AdminSystemInfo>(system);
    if (!info.ok) throw new Error('ожидался success-envelope');
    expect(info.data).toMatchObject({
      apiVersion: ADMIN_API_VERSION,
      appName: 'Test App',
      appVersion: '1.2.3',
      buildTime: '2026-12-23T10:00:00.000Z',
      health: 'ok',
    });
    expect(info.data.adminVersion).toBe('0.1.0');
    expect(info.data.uptimeMs).toBeGreaterThanOrEqual(0);
  });

  it('владелец по умолчанию получает все объявленные capability и видит settings-панель', async () => {
    const settings = createSettings({
      definition: defineSettings({
        siteTitle: { schema: simpleStringSchema(true), default: 'Angarika', label: 'Заголовок' },
      }),
      store: createMemorySettingsStore(),
    });
    const { app } = await setup({}, (admin) => {
      registerSettingsAdmin(admin, settings, { title: 'Настройки сайта' });
    });
    const loggedIn = await login(app);
    expect([...loggedIn.session.actor.capabilities].sort()).toEqual([
      'settings.read',
      'settings.write',
      'system.read',
    ]);
    const response = await app.fetch(request('/api/manifest', { cookie: loggedIn.cookie }));
    const manifest = await readJson<AdminManifest>(response);
    if (!manifest.ok) throw new Error('ожидался success-envelope');
    expect(manifest.data.navigation.map((item) => item.id)).toEqual(['settings', 'system']);
    expect(manifest.data.panels[0]).toMatchObject({
      kind: 'settings',
      id: 'settings',
      title: 'Настройки сайта',
      capability: 'settings.read',
      readCommand: 'settings.read',
      command: 'settings.update',
      fields: [
        {
          key: 'siteTitle',
          label: 'Заголовок',
          kind: 'text',
          required: true,
          defaultValue: 'Angarika',
        },
      ],
    });
    expect(manifest.data.commands.map((command) => command.id)).toEqual([
      'settings.read',
      'settings.update',
    ]);
    expect(JSON.stringify(manifest.data)).not.toContain('"~standard"');
  });
});

interface NoteInput {
  readonly text: string;
}

function notesCommand(
  handler: (input: NoteInput) => unknown = (input) => ({ saved: input.text }),
): AdminCommandDefinition<NoteInput> {
  return defineAdminCommand<NoteInput>({
    id: 'notes.add',
    title: 'Добавить заметку',
    capability: 'notes.write',
    input: {
      '~standard': {
        version: 1,
        vendor: 'test',
        validate(value) {
          if (typeof value !== 'object' || value === null || Array.isArray(value)) {
            return { issues: [{ message: 'Ожидается объект' }] };
          }
          const text = (value as Record<string, unknown>).text;
          if (typeof text !== 'string') {
            return { issues: [{ message: 'Ожидается текстовое поле', path: ['text'] }] };
          }
          return { value: { text } };
        },
      },
    },
    run: handler,
    auditDetails: () => ({ fields: ['text'] }),
  });
}

describe('команды, CSRF и аудит', () => {
  it('выполняет мутирующую команду только с cookie, Origin и CSRF и пишет аудит', async () => {
    let calls = 0;
    const { admin, app } = await setup({}, (runtime) => {
      runtime.registerCommand(
        notesCommand((input) => {
          calls += 1;
          return { saved: input.text };
        }),
      );
    });
    const loggedIn = await login(app);

    const okResponse = await app.fetch(
      request('/api/commands/notes.add', {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: { text: 'hello' },
      }),
    );
    expect(okResponse.status).toBe(200);
    expect(okResponse.headers.get('cache-control')).toBe('no-store');
    const okBody = await readJson<{ saved: string }>(okResponse);
    expect(okBody).toMatchObject({ ok: true, apiVersion: 1, data: { saved: 'hello' } });
    expect(calls).toBe(1);

    const audit = await admin.listAudit({ commandId: 'notes.add' });
    expect(audit.items).toHaveLength(1);
    expect(audit.items[0]).toMatchObject({
      actorId: 'owner',
      actorUsername: 'owner',
      commandId: 'notes.add',
      result: 'ok',
      details: { fields: ['text'] },
    });
    expect(audit.items[0]?.requestId).toBe(okResponse.headers.get('x-request-id'));
    expect(JSON.stringify(audit.items[0])).not.toContain('hello');

    const noCsrf = await app.fetch(
      request('/api/commands/notes.add', {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        body: { text: 'blocked' },
      }),
    );
    expect(noCsrf.status).toBe(403);
    expectErrorCode(await readJson(noCsrf), 'csrf_failed');
    expect(calls).toBe(1);

    const wrongOrigin = await app.fetch(
      request('/api/commands/notes.add', {
        method: 'POST',
        origin: 'https://evil.example',
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: { text: 'blocked' },
      }),
    );
    expect(wrongOrigin.status).toBe(403);
    expectErrorCode(await readJson(wrongOrigin), 'origin_failed');
    expect(calls).toBe(1);

    const noSession = await app.fetch(
      request('/api/commands/notes.add', {
        method: 'POST',
        origin: ORIGIN,
        csrf: loggedIn.csrf,
        body: { text: 'blocked' },
      }),
    );
    expect(noSession.status).toBe(401);
    expectErrorCode(await readJson(noSession), 'unauthenticated');
    expect(calls).toBe(1);

    const auditAfterRejects = await admin.listAudit({ commandId: 'notes.add' });
    expect(auditAfterRejects.items.map((item) => item.errorCode)).toEqual([
      'csrf_failed',
      undefined,
    ]);
  });

  it('возвращает ошибки полей при невалидном входе и ничего не вызывает', async () => {
    let calls = 0;
    const { admin, app } = await setup({}, (runtime) => {
      runtime.registerCommand(
        notesCommand(() => {
          calls += 1;
          return { saved: true };
        }),
      );
    });
    const loggedIn = await login(app);
    const response = await app.fetch(
      request('/api/commands/notes.add', {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: { text: 42 },
      }),
    );
    expect(response.status).toBe(400);
    const body = await readJson<never>(response);
    expect(body.ok).toBe(false);
    if (body.ok) throw new Error('ожидался error-envelope');
    expect(body.error.code).toBe('validation_error');
    expect(body.error.issues).toEqual([{ path: ['text'], message: 'Ожидается текстовое поле' }]);
    expect(body.error.requestId).toBe(response.headers.get('x-request-id'));
    expect(calls).toBe(0);
    expect((await admin.listAudit({ commandId: 'notes.add' })).items[0]).toMatchObject({
      commandId: 'notes.add',
      result: 'error',
      errorCode: 'validation_error',
    });

    const invalidJson = await app.fetch(
      request('/api/commands/notes.add', {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        rawBody: '{not json',
      }),
    );
    expect(invalidJson.status).toBe(400);
    expectErrorCode(await readJson(invalidJson), 'invalid_input');
  });

  it('проверяет capability на сервере, не доверяя скрытию в UI', async () => {
    let calls = 0;
    const { admin, app } = await setup({ capabilities: ['notes.read'] }, (runtime) => {
      runtime.registerCommand(
        notesCommand(() => {
          calls += 1;
          return { saved: true };
        }),
      );
      runtime.registerCommand(
        defineAdminCommand({
          id: 'notes.read',
          title: 'Прочитать заметки',
          capability: 'notes.read',
          mutates: false,
          run: () => ({ items: [] }),
        }),
      );
    });
    const loggedIn = await login(app);
    expect(loggedIn.body.data.actor.capabilities).toEqual(['notes.read']);

    const forbidden = await app.fetch(
      request('/api/commands/notes.add', {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: { text: 'nope' },
      }),
    );
    expect(forbidden.status).toBe(403);
    expectErrorCode(await readJson(forbidden), 'forbidden');
    expect(calls).toBe(0);
    expect((await admin.listAudit({ commandId: 'notes.add' })).items[0]).toMatchObject({
      result: 'error',
      errorCode: 'forbidden',
      actorId: 'owner',
    });

    const system = await app.fetch(request('/api/system', { cookie: loggedIn.cookie }));
    expect(system.status).toBe(403);
  });

  it('read-команда не требует CSRF и не оставляет записей в аудите', async () => {
    let calls = 0;
    const { admin, app } = await setup({}, (runtime) => {
      runtime.registerCommand(
        defineAdminCommand({
          id: 'notes.list',
          title: 'Список заметок',
          mutates: false,
          run: () => {
            calls += 1;
            return { items: ['a'] };
          },
        }),
      );
    });
    const loggedIn = await login(app);
    const response = await app.fetch(
      request('/api/commands/notes.list', {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        body: {},
      }),
    );
    expect(response.status).toBe(200);
    await expect(readJson(response)).resolves.toEqual({
      ok: true,
      apiVersion: 1,
      data: { items: ['a'] },
    });
    expect(calls).toBe(1);
    expect((await admin.listAudit({ commandId: 'notes.list' })).items).toEqual([]);
  });

  it('различает доменную ошибку, внутренний сбой и неизвестный маршрут', async () => {
    const seen: { error: unknown; requestId: string }[] = [];
    const { admin, app } = await setup(
      { onError: (error, requestId) => seen.push({ error, requestId }) },
      (runtime) => {
        runtime.registerCommand(
          defineAdminCommand({
            id: 'notes.conflict',
            title: 'Конфликт',
            capability: 'notes.write',
            run: () => {
              throw new AdminCommandError('conflict', 'Заметка уже изменена');
            },
          }),
        );
        runtime.registerCommand(
          defineAdminCommand({
            id: 'notes.crash',
            title: 'Сбой',
            capability: 'notes.write',
            run: () => {
              throw new Error('secret database path /private/db.sqlite');
            },
          }),
        );
      },
    );
    const loggedIn = await login(app);
    const command = (id: string, body?: unknown): Promise<Response> =>
      app.fetch(
        request(`/api/commands/${id}`, {
          method: 'POST',
          origin: ORIGIN,
          cookie: loggedIn.cookie,
          csrf: loggedIn.csrf,
          body: body ?? {},
        }),
      );

    const conflict = await command('notes.conflict');
    expect(conflict.status).toBe(409);
    const conflictBody = await readJson(conflict);
    expectErrorCode(conflictBody, 'conflict');
    if (!conflictBody.ok) expect(conflictBody.error.message).toBe('Заметка уже изменена');

    const crash = await command('notes.crash');
    expect(crash.status).toBe(500);
    const crashText = await crash.text();
    expect(crashText).toContain('internal_error');
    expect(crashText).not.toContain('secret database path');
    expect(seen).toHaveLength(1);
    expect(seen[0]?.requestId).toBe(crash.headers.get('x-request-id'));
    expect(seen[0]?.error).toBeInstanceOf(Error);

    const unknown = await command('notes.unknown');
    expect(unknown.status).toBe(404);
    expectErrorCode(await readJson(unknown), 'not_found');

    const wrongMethod = await app.fetch(
      request('/api/commands/notes.conflict', { cookie: loggedIn.cookie }),
    );
    expect(wrongMethod.status).toBe(405);
    expectErrorCode(await readJson(wrongMethod), 'method_not_allowed');

    const unknownApi = await app.fetch(request('/api/no-such-route'));
    expect(unknownApi.status).toBe(404);
    expect(unknownApi.headers.get('content-type')).toContain('application/json');
    expectErrorCode(await readJson(unknownApi), 'not_found');

    expect(
      (await admin.listAudit()).items
        .filter((item) => item.commandId.startsWith('notes.'))
        .map((item) => [item.commandId, item.result, item.errorCode]),
    ).toEqual([
      ['notes.crash', 'error', 'internal_error'],
      ['notes.conflict', 'error', 'conflict'],
    ]);
  });
});

describe('AdminResource: журнал аудита', () => {
  it('отдаёт страницы с cursor и фильтрами, не требуя CSRF для чтения', async () => {
    const { app } = await setup({}, (runtime) => {
      registerAuditAdmin(runtime);
      runtime.registerCommand(
        defineAdminCommand({
          id: 'notes.add',
          title: 'Добавить заметку',
          capability: 'notes.write',
          run: (_input, context) => ({ actorId: context.actor.id }),
        }),
      );
      runtime.registerCommand(
        defineAdminCommand({
          id: 'notes.fail',
          title: 'Ошибочная заметка',
          capability: 'notes.write',
          run: () => {
            throw new AdminCommandError('conflict', 'Заметка уже изменена');
          },
        }),
      );
    });
    const loggedIn = await login(app);
    expect(loggedIn.session.actor.capabilities).toContain('audit.read');

    const manifestResponse = await app.fetch(request('/api/manifest', { cookie: loggedIn.cookie }));
    const manifest = await readJson<AdminManifest>(manifestResponse);
    if (!manifest.ok) throw new Error('ожидался success-envelope');
    const auditPanel = manifest.data.panels.find((panel) => panel.id === 'audit');
    expect(auditPanel).toMatchObject({
      kind: 'resource',
      resource: 'audit',
      capability: 'audit.read',
    });
    if (auditPanel?.kind !== 'resource') throw new Error('Нет resource-панели audit');
    expect(auditPanel.fields.map((field) => field.name)).toEqual([
      'at',
      'actorId',
      'actorUsername',
      'commandId',
      'result',
      'errorCode',
      'requestId',
      'details',
    ]);
    expect(auditPanel.fields.find((field) => field.name === 'result')).toMatchObject({
      type: 'badge',
      valueLabels: { ok: 'успех', error: 'ошибка' },
      tones: { ok: 'success', error: 'danger' },
    });
    expect(auditPanel.filters.map((filter) => filter.name)).toEqual([
      'result',
      'commandId',
      'actorUsername',
    ]);

    const anonymous = await app.fetch(
      request('/api/resources/audit/list', { method: 'POST', origin: ORIGIN, body: {} }),
    );
    expect(anonymous.status).toBe(401);
    expectErrorCode(await readJson(anonymous), 'unauthenticated');

    const command = (id: string): Promise<Response> =>
      app.fetch(
        request(`/api/commands/${id}`, {
          method: 'POST',
          origin: ORIGIN,
          cookie: loggedIn.cookie,
          csrf: loggedIn.csrf,
          body: {},
        }),
      );
    expect((await command('notes.add')).status).toBe(200);
    expect((await command('notes.fail')).status).toBe(409);

    const list = (body: unknown): Promise<Response> =>
      app.fetch(
        request('/api/resources/audit/list', {
          method: 'POST',
          origin: ORIGIN,
          cookie: loggedIn.cookie,
          body,
        }),
      );

    const first = await list({ limit: 1 });
    expect(first.status).toBe(200);
    const firstBody = await readJson<{
      items: readonly AdminAuditEvent[];
      nextCursor?: string;
    }>(first);
    if (!firstBody.ok) throw new Error('ожидался success-envelope');
    expect(firstBody.data.items).toHaveLength(1);
    expect(firstBody.data.items[0]).toMatchObject({
      commandId: 'notes.fail',
      result: 'error',
      errorCode: 'conflict',
      actorId: 'owner',
    });
    expect(firstBody.data.nextCursor).toEqual(expect.any(String));

    const second = await list({ limit: 1, cursor: firstBody.data.nextCursor });
    const secondBody = await readJson<{
      items: readonly AdminAuditEvent[];
      nextCursor?: string;
    }>(second);
    if (!secondBody.ok) throw new Error('ожидался success-envelope');
    expect(secondBody.data.items[0]).toMatchObject({ commandId: 'notes.add', result: 'ok' });
    expect(secondBody.data.nextCursor).toEqual(expect.any(String));

    const third = await list({ limit: 1, cursor: secondBody.data.nextCursor });
    const thirdBody = await readJson<{
      items: readonly AdminAuditEvent[];
      nextCursor?: string;
    }>(third);
    if (!thirdBody.ok) throw new Error('ожидался success-envelope');
    expect(thirdBody.data.items[0]).toMatchObject({ commandId: 'session.login', result: 'ok' });
    expect(thirdBody.data.nextCursor).toBeUndefined();

    const errors = await list({ filters: { result: 'error', commandId: 'notes.fail' } });
    const errorsBody = await readJson<{ items: readonly AdminAuditEvent[] }>(errors);
    if (!errorsBody.ok) throw new Error('ожидался success-envelope');
    expect(errorsBody.data.items.map((item) => item.commandId)).toEqual(['notes.fail']);

    const additions = await list({ filters: { commandId: 'notes.add' } });
    const additionsBody = await readJson<{ items: readonly AdminAuditEvent[] }>(additions);
    if (!additionsBody.ok) throw new Error('ожидался success-envelope');
    expect(additionsBody.data.items.map((item) => item.commandId)).toEqual(['notes.add']);

    const byUser = await list({ filters: { actorUsername: 'owner', commandId: 'notes.add' } });
    const byUserBody = await readJson<{ items: readonly AdminAuditEvent[] }>(byUser);
    if (!byUserBody.ok) throw new Error('ожидался success-envelope');
    expect(byUserBody.data.items.map((item) => item.actorUsername)).toEqual(['owner']);

    const unknownUser = await list({ filters: { actorUsername: 'ghost' } });
    await expect(readJson(unknownUser)).resolves.toMatchObject({
      ok: true,
      data: { items: [] },
    });

    const empty = await list({ filters: { result: 'ok', commandId: 'notes.fail' } });
    await expect(readJson(empty)).resolves.toMatchObject({
      ok: true,
      data: { items: [] },
    });

    const invalidLimit = await list({ limit: 1_000 });
    expect(invalidLimit.status).toBe(400);
    const invalidLimitBody = await readJson(invalidLimit);
    expectErrorCode(invalidLimitBody, 'validation_error');
    if (!invalidLimitBody.ok) {
      expect(invalidLimitBody.error.issues).toEqual([
        { path: ['limit'], message: 'Целое число от 1 до 100' },
      ]);
    }

    const invalidCursor = await list({ cursor: 'not-a-number' });
    expect(invalidCursor.status).toBe(400);
    expectErrorCode(await readJson(invalidCursor), 'validation_error');

    const wrongMethod = await app.fetch(
      request('/api/resources/audit/list', { cookie: loggedIn.cookie }),
    );
    expect(wrongMethod.status).toBe(405);
    expectErrorCode(await readJson(wrongMethod), 'method_not_allowed');
  });

  it('проверяет capability ресурса на сервере и скрывает его из манифеста', async () => {
    const { app } = await setup({ capabilities: ['system.read'] }, (runtime) => {
      registerAuditAdmin(runtime);
    });
    const loggedIn = await login(app);
    expect(loggedIn.session.actor.capabilities).not.toContain('audit.read');

    const manifest = await readJson<AdminManifest>(
      await app.fetch(request('/api/manifest', { cookie: loggedIn.cookie })),
    );
    if (!manifest.ok) throw new Error('ожидался success-envelope');
    expect(manifest.data.panels.map((panel) => panel.id)).toEqual(['system']);

    const forbidden = await app.fetch(
      request('/api/resources/audit/list', {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        body: {},
      }),
    );
    expect(forbidden.status).toBe(403);
    expectErrorCode(await readJson(forbidden), 'forbidden');
  });
});

describe('интеграция settings', () => {
  function createSiteSettings() {
    return createSettings({
      definition: defineSettings({
        siteTitle: {
          schema: simpleStringSchema(true),
          default: 'Angarika',
          label: 'Заголовок сайта',
          description: 'Виден в шапке',
        },
        announcement: {
          schema: simpleStringSchema(),
          default: '',
          label: 'Объявление',
          kind: 'textarea',
          required: false,
        },
      }),
      store: createMemorySettingsStore(),
    });
  }

  it('read/update проходят через команды, версию, валидацию и аудит без записи значений', async () => {
    const settings = createSiteSettings();
    const { admin, app } = await setup({}, (runtime) => {
      registerSettingsAdmin(runtime, settings, {
        title: 'Настройки сайта',
        description: 'Тексты лендинга без деплоя',
      });
    });
    const loggedIn = await login(app);
    const command = (
      id: string,
      body: unknown,
      csrf: string | null = loggedIn.csrf,
    ): Promise<Response> =>
      app.fetch(
        request(`/api/commands/${id}`, {
          method: 'POST',
          origin: ORIGIN,
          cookie: loggedIn.cookie,
          ...(csrf === null ? {} : { csrf }),
          body,
        }),
      );

    const read = await command('settings.read', {}, null);
    expect(read.status).toBe(200);
    await expect(readJson(read)).resolves.toEqual({
      ok: true,
      apiVersion: 1,
      data: {
        values: { siteTitle: 'Angarika', announcement: '' },
        version: 0,
        updatedAt: null,
      },
    });
    expect((await admin.listAudit({ commandId: 'settings.update' })).items).toEqual([]);

    const update = await command('settings.update', {
      expectedVersion: 0,
      values: { siteTitle: 'Новый заголовок' },
    });
    expect(update.status).toBe(200);
    const updateBody = await readJson<{
      values: { siteTitle: string; announcement: string };
      version: number;
      updatedAt: string;
      changedKeys: string[];
    }>(update);
    if (!updateBody.ok) throw new Error('ожидался success-envelope');
    expect(updateBody.data).toMatchObject({
      values: { siteTitle: 'Новый заголовок', announcement: '' },
      version: 1,
      changedKeys: ['siteTitle'],
    });
    expect(updateBody.data.updatedAt).not.toBe('');
    expect(await settings.get('siteTitle')).toBe('Новый заголовок');
    expect(await settings.get('announcement')).toBe('');

    let audit = (await admin.listAudit({ commandId: 'settings.update' })).items;
    expect(audit[0]).toMatchObject({
      commandId: 'settings.update',
      result: 'ok',
      details: { changedKeys: ['siteTitle'], version: 1 },
    });
    expect(JSON.stringify(audit[0])).not.toContain('Новый заголовок');

    const stale = await command('settings.update', {
      expectedVersion: 0,
      values: { siteTitle: 'Потерянная правка' },
    });
    expect(stale.status).toBe(409);
    expectErrorCode(await readJson(stale), 'conflict');
    expect(await settings.get('siteTitle')).toBe('Новый заголовок');

    const invalid = await command('settings.update', {
      expectedVersion: 1,
      values: { siteTitle: '   ', announcement: 5 },
    });
    expect(invalid.status).toBe(400);
    const invalidBody = await readJson<never>(invalid);
    expectErrorCode(invalidBody, 'validation_error');
    if (!invalidBody.ok) {
      expect(invalidBody.error.issues).toEqual([
        { path: ['values', 'siteTitle'], message: 'Строка не может быть пустой' },
        { path: ['values', 'announcement'], message: 'Ожидается строка' },
      ]);
    }

    const badEnvelope = await command('settings.update', { expectedVersion: -1, values: [] });
    expect(badEnvelope.status).toBe(400);
    const badEnvelopeBody = await readJson(badEnvelope);
    expectErrorCode(badEnvelopeBody, 'validation_error');
    if (!badEnvelopeBody.ok) {
      expect(badEnvelopeBody.error.issues).toEqual([
        { path: ['expectedVersion'], message: 'Ожидается неотрицательное целое число' },
        { path: ['values'], message: 'Ожидается объект значений' },
      ]);
    }

    const before = (await settings.read()).version;
    const noCsrf = await command(
      'settings.update',
      { expectedVersion: before, values: { siteTitle: 'Без CSRF' } },
      null,
    );
    expect(noCsrf.status).toBe(403);
    expectErrorCode(await readJson(noCsrf), 'csrf_failed');
    expect(await settings.get('siteTitle')).toBe('Новый заголовок');

    audit = (await admin.listAudit({ commandId: 'settings.update' })).items;
    expect(audit.map((item) => [item.commandId, item.result, item.errorCode])).toEqual([
      ['settings.update', 'error', 'csrf_failed'],
      ['settings.update', 'error', 'validation_error'],
      ['settings.update', 'error', 'validation_error'],
      ['settings.update', 'error', 'conflict'],
      ['settings.update', 'ok', undefined],
    ]);
  });
});

describe('SQLite-персистентность', () => {
  it('сессия, аудит и настройки переживают перезапуск приложения', async () => {
    const directory = mkdtempSync(join(tmpdir(), 'angarika-admin-'));
    cleanup.push(() => {
      rmSync(directory, { recursive: true, force: true });
    });
    const adminDb = join(directory, 'admin.sqlite');
    const settingsDb = join(directory, 'settings.sqlite');

    const makeSettings = () => {
      const store = createSqliteSettingsStore({ path: settingsDb });
      const settings = createSettings({
        definition: defineSettings({
          siteTitle: { schema: simpleStringSchema(true), default: 'Angarika', label: 'Заголовок' },
        }),
        store,
      });
      cleanup.push(() => {
        store.close();
      });
      return settings;
    };

    const firstOptions: AdminOptions = {
      passwordHash,
      allowedOrigins: [ORIGIN],
      databasePath: adminDb,
      app: { name: 'Persisted', version: '2.0.0' },
    };
    const firstAdmin = createAdmin(firstOptions);
    cleanup.push(() => {
      firstAdmin.close();
    });
    const firstSettings = makeSettings();
    registerSettingsAdmin(firstAdmin, firstSettings);
    const firstApp = createApp().mount(createAdminFeature(), { admin: firstAdmin });
    await firstApp.start();
    const loggedIn = await login(firstApp);
    const updated = await firstApp.fetch(
      request('/api/commands/settings.update', {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body: { expectedVersion: 0, values: { siteTitle: 'После перезапуска' } },
      }),
    );
    expect(updated.status).toBe(200);
    await firstApp.stop();
    firstAdmin.close();

    const secondAdmin = createAdmin(firstOptions);
    cleanup.push(() => {
      secondAdmin.close();
    });
    const secondSettings = makeSettings();
    registerSettingsAdmin(secondAdmin, secondSettings);
    const secondApp = createApp().mount(createAdminFeature(), { admin: secondAdmin });
    await secondApp.start();
    cleanup.push(() => secondApp.stop());

    expect(await secondSettings.get('siteTitle')).toBe('После перезапуска');
    const manifest = await secondApp.fetch(request('/api/manifest', { cookie: loggedIn.cookie }));
    expect(manifest.status).toBe(200);
    const audit = await secondAdmin.listAudit({ commandId: 'settings.update' });
    expect(audit.items[0]).toMatchObject({
      commandId: 'settings.update',
      result: 'ok',
      details: { version: 1, changedKeys: ['siteTitle'] },
    });
  });
});

describe('двухфакторный вход', () => {
  function withSecurity(): Promise<{
    readonly admin: ReturnType<typeof createAdmin>;
    readonly app: App;
  }> {
    return setup({}, (admin) => {
      registerSecurityAdmin(admin);
    });
  }

  async function command(
    app: App,
    loggedIn: LoggedIn,
    id: string,
    body: unknown,
  ): Promise<Response> {
    return app.fetch(
      request(`/api/commands/${id}`, {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        csrf: loggedIn.csrf,
        body,
      }),
    );
  }

  async function enableMfa(
    app: App,
    loggedIn: LoggedIn,
  ): Promise<{ secret: string; recoveryCodes: readonly string[] }> {
    const started = await command(app, loggedIn, 'security.mfaStart', {});
    const startedBody = await readJson<{ secret: string; otpauthUrl: string }>(started);
    if (!startedBody.ok) throw new Error('2FA не запустилась');
    expect(startedBody.data.otpauthUrl).toContain('otpauth://totp/');
    const secret = startedBody.data.secret;

    const wrongCode = totpCode(secret, Date.now()) === '000000' ? '000001' : '000000';
    const wrong = await command(app, loggedIn, 'security.mfaConfirm', { code: wrongCode });
    expect(wrong.status).toBe(400);
    expectErrorCode(await readJson(wrong), 'validation_error');

    const confirmed = await command(app, loggedIn, 'security.mfaConfirm', {
      code: totpCode(secret, Date.now()),
    });
    const confirmedBody = await readJson<{
      recoveryCodes: readonly string[];
      enabledAt: string;
    }>(confirmed);
    if (!confirmedBody.ok) throw new Error('2FA не подтвердилась');
    expect(confirmedBody.data.recoveryCodes).toHaveLength(10);
    expect(confirmedBody.data.enabledAt).not.toBe('');
    return { secret, recoveryCodes: confirmedBody.data.recoveryCodes };
  }

  async function challengeFor(app: App): Promise<string> {
    const response = await app.fetch(
      request('/api/session', {
        method: 'POST',
        origin: ORIGIN,
        body: { password: TEST_PASSWORD },
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toBeNull();
    const body = await readJson<AdminMfaChallenge>(response);
    if (!body.ok) throw new Error('нет MFA-челленджа');
    expect(body.data).toMatchObject({ authenticated: false, mfaRequired: true });
    return body.data.challengeToken;
  }

  async function submitCode(app: App, challengeToken: string, code: string): Promise<Response> {
    return app.fetch(
      request('/api/session/mfa', {
        method: 'POST',
        origin: ORIGIN,
        body: { challengeToken, code },
      }),
    );
  }

  it('включает 2FA, пускает по коду, резервному коду и выключается паролем с кодом', async () => {
    const { admin, app } = await withSecurity();
    const loggedIn = await login(app);
    const { secret, recoveryCodes } = await enableMfa(app, loggedIn);

    const status = await command(app, loggedIn, 'security.mfaStatus', {});
    await expect(readJson(status)).resolves.toMatchObject({
      ok: true,
      data: { enabled: true, pending: false, recoveryCodesLeft: 10 },
    });
    await expect(admin.mfaStatus('owner')).resolves.toMatchObject({
      enabled: true,
      pending: false,
    });

    const challenge = await challengeFor(app);
    const bad = await submitCode(app, challenge, '000000');
    expect(bad.status).toBe(401);
    expectErrorCode(await readJson(bad), 'invalid_credentials');

    const good = await submitCode(app, challenge, totpCode(secret, Date.now()));
    expect(good.status).toBe(200);
    expect(good.headers.get('set-cookie')).toContain('angarika_admin_session=');
    const goodBody = await readJson<AdminAuthenticatedSession>(good);
    if (!goodBody.ok) throw new Error('второй шаг не пустил');
    expect(goodBody.data.authenticated).toBe(true);
    const csrf = goodBody.data.csrfToken;
    const cookie = (good.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

    const recoveryChallenge = await challengeFor(app);
    const recovery = await submitCode(app, recoveryChallenge, recoveryCodes[0] ?? '');
    expect(recovery.status).toBe(200);
    const reused = await submitCode(app, await challengeFor(app), recoveryCodes[0] ?? '');
    expect(reused.status).toBe(401);

    const disabled = await app.fetch(
      request('/api/commands/security.mfaDisable', {
        method: 'POST',
        origin: ORIGIN,
        cookie,
        csrf,
        body: { password: TEST_PASSWORD, code: totpCode(secret, Date.now()) },
      }),
    );
    expect(disabled.status).toBe(200);
    await expect(readJson(disabled)).resolves.toMatchObject({
      ok: true,
      data: { disabled: true },
    });
    await expect(login(app)).resolves.toMatchObject({ session: { authenticated: true } });
    await expect(admin.mfaStatus('owner')).resolves.toMatchObject({
      enabled: false,
      pending: false,
    });
  });

  it('ограничивает попытки ввода кода и гасит челлендж', async () => {
    const { app } = await withSecurity();
    const loggedIn = await login(app);
    const { secret } = await enableMfa(app, loggedIn);

    const challenge = await challengeFor(app);
    const derived = totpCode(secret, Date.now());
    const wrong = derived === '000000' ? '000001' : '000000';
    for (let attempt = 0; attempt < 5; attempt += 1) {
      const response = await submitCode(app, challenge, wrong);
      expect(response.status).toBe(401);
    }
    const blocked = await submitCode(app, challenge, derived);
    expect(blocked.status).toBe(429);
    expectErrorCode(await readJson(blocked), 'rate_limited');

    const after = await submitCode(app, challenge, derived);
    expect(after.status).toBe(401);
  });

  it('требует CSRF для управления 2FA и не включает её без подтверждения', async () => {
    const { app } = await withSecurity();
    const loggedIn = await login(app);

    const withoutCsrf = await app.fetch(
      request('/api/commands/security.mfaStart', {
        method: 'POST',
        origin: ORIGIN,
        cookie: loggedIn.cookie,
        body: {},
      }),
    );
    expect(withoutCsrf.status).toBe(403);
    expectErrorCode(await readJson(withoutCsrf), 'csrf_failed');

    const started = await command(app, loggedIn, 'security.mfaStart', {});
    const startedBody = await readJson<{ secret: string }>(started);
    if (!startedBody.ok) throw new Error('2FA не запустилась');
    // Секрет создан, но вход всё ещё по паролю.
    await expect(login(app)).resolves.toMatchObject({ session: { authenticated: true } });

    const disabled = await command(app, loggedIn, 'security.mfaDisable', {
      password: TEST_PASSWORD,
      code: '000000',
    });
    expect(disabled.status).toBe(409);
  });

  it('не принимает один и тот же TOTP-код повторно (replay)', async () => {
    const { app } = await withSecurity();
    const loggedIn = await login(app);
    const { secret } = await enableMfa(app, loggedIn);

    const firstChallenge = await challengeFor(app);
    const code = totpCode(secret, Date.now());
    const first = await submitCode(app, firstChallenge, code);
    expect(first.status).toBe(200);

    const second = await submitCode(app, await challengeFor(app), code);
    expect(second.status).toBe(401);
    expectErrorCode(await readJson(second), 'invalid_credentials');
  });
});

describe('пользователи и роли', () => {
  async function loginAs(app: App, username: string, password: string): Promise<LoggedIn> {
    const response = await app.fetch(
      request('/api/session', {
        method: 'POST',
        origin: ORIGIN,
        body: { username, password },
      }),
    );
    expect(response.status).toBe(200);
    const body = await readJson<AdminAuthenticatedSession>(response);
    if (!body.ok) throw new Error(`login failed: ${body.error.code}`);
    return {
      cookie: (response.headers.get('set-cookie') ?? '').split(';')[0] ?? '',
      csrf: body.data.csrfToken,
      session: body.data,
      setCookie: response.headers.get('set-cookie') ?? '',
      body,
    };
  }

  async function withUsers(): Promise<{
    readonly admin: ReturnType<typeof createAdmin>;
    readonly app: App;
  }> {
    return setup({}, (admin) => {
      registerUsersAdmin(admin);
      admin.registerCommand(
        defineAdminCommand({
          id: 'notes.read',
          title: 'Прочитать заметки',
          capability: 'content.read',
          mutates: false,
          run: () => ({ items: [] }),
        }),
      );
      admin.registerCommand(
        defineAdminCommand({
          id: 'notes.write',
          title: 'Записать заметку',
          capability: 'content.write',
          mutates: true,
          run: () => ({ saved: true }),
        }),
      );
    });
  }

  async function createUser(
    app: App,
    owner: LoggedIn,
    username: string,
    role: 'owner' | 'editor' | 'viewer',
    password: string,
  ): Promise<{ id: string; username: string; role: string }> {
    const response = await app.fetch(
      request('/api/commands/users.create', {
        origin: ORIGIN,
        cookie: owner.cookie,
        csrf: owner.csrf,
        body: { username, role, password },
      }),
    );
    const body = await readJson<{ id: string; username: string; role: string }>(response);
    if (!body.ok) throw new Error(`createUser failed: ${body.error.code}`);
    return body.data;
  }

  it('владелец создаёт редактора и наблюдателя, роли ограничивают доступ', async () => {
    const { admin, app } = await withUsers();
    const owner = await login(app);
    const editorPassword = 'editor long password';
    const editor = await createUser(app, owner, 'editor', 'editor', editorPassword);
    expect(editor).toMatchObject({ username: 'editor', role: 'editor' });

    const editorSession = await loginAs(app, 'editor', editorPassword);
    expect(editorSession.session.actor.id).toBe(editor.id);
    expect(editorSession.session.actor.capabilities).toEqual(
      expect.arrayContaining(['content.read', 'content.write']),
    );
    expect(editorSession.session.actor.capabilities).not.toEqual(
      expect.arrayContaining(['users.write', 'security.write']),
    );

    const editorManifest = await app.fetch(
      request('/api/manifest', { cookie: editorSession.cookie }),
    );
    const manifest = await readJson<AdminManifest>(editorManifest);
    if (!manifest.ok) throw new Error('нет манифеста редактора');
    expect(manifest.data.panels.map((panel) => panel.id)).not.toContain('users');
    expect(manifest.data.commands.map((command) => command.id)).toContain('notes.write');
    expect(manifest.data.commands.map((command) => command.id)).not.toContain('users.create');

    const canWrite = await app.fetch(
      request('/api/commands/notes.write', {
        origin: ORIGIN,
        cookie: editorSession.cookie,
        csrf: editorSession.csrf,
        body: {},
      }),
    );
    expect(canWrite.status).toBe(200);
    const editorAudit = (await admin.listAudit({ commandId: 'notes.write' })).items.find(
      (item) => item.actorId === editor.id,
    );
    expect(editorAudit?.actorUsername).toBe('editor');

    const cannotCreateUser = await app.fetch(
      request('/api/commands/users.create', {
        origin: ORIGIN,
        cookie: editorSession.cookie,
        csrf: editorSession.csrf,
        body: { username: 'hacker', role: 'owner', password: 'hacker long password' },
      }),
    );
    expect(cannotCreateUser.status).toBe(403);
    expectErrorCode(await readJson(cannotCreateUser), 'forbidden');

    const audit = await admin.listAudit({ commandId: 'notes.write' });
    expect(audit.items[0]?.actorId).toBe(editor.id);
  });

  it('смена роли и отключение действуют на следующем запросе, отключённый теряет сессию', async () => {
    const { app } = await withUsers();
    const owner = await login(app);
    const workerPassword = 'worker long password';
    const worker = await createUser(app, owner, 'worker', 'editor', workerPassword);
    const workerSession = await loginAs(app, 'worker', workerPassword);

    const demoted = await app.fetch(
      request('/api/commands/users.setRole', {
        origin: ORIGIN,
        cookie: owner.cookie,
        csrf: owner.csrf,
        body: { id: worker.id, role: 'viewer' },
      }),
    );
    expect(demoted.status).toBe(200);

    const writeAfterDemotion = await app.fetch(
      request('/api/commands/notes.write', {
        origin: ORIGIN,
        cookie: workerSession.cookie,
        csrf: workerSession.csrf,
        body: {},
      }),
    );
    expect(writeAfterDemotion.status).toBe(403);
    expectErrorCode(await readJson(writeAfterDemotion), 'forbidden');

    const readStillWorks = await app.fetch(
      request('/api/commands/notes.read', {
        origin: ORIGIN,
        cookie: workerSession.cookie,
        csrf: workerSession.csrf,
        body: {},
      }),
    );
    expect(readStillWorks.status).toBe(200);

    const disabled = await app.fetch(
      request('/api/commands/users.setDisabled', {
        origin: ORIGIN,
        cookie: owner.cookie,
        csrf: owner.csrf,
        body: { id: worker.id, disabled: true },
      }),
    );
    expect(disabled.status).toBe(200);
    const afterDisable = await app.fetch(
      request('/api/manifest', { cookie: workerSession.cookie }),
    );
    expect(afterDisable.status).toBe(401);

    const loginDisabled = await app.fetch(
      request('/api/session', {
        method: 'POST',
        origin: ORIGIN,
        body: { username: 'worker', password: workerPassword },
      }),
    );
    expect(loginDisabled.status).toBe(401);
    expectErrorCode(await readJson(loginDisabled), 'invalid_credentials');
  });

  it('защищает последнего владельца и запрещает менять свою роль', async () => {
    const { admin, app } = await withUsers();
    const owner = await login(app);
    const users = await admin.listUsers();
    const ownerUser = users.find((user) => user.role === 'owner');
    if (ownerUser === undefined) throw new Error('нет владельца');

    const demoteSelf = await app.fetch(
      request('/api/commands/users.setRole', {
        origin: ORIGIN,
        cookie: owner.cookie,
        csrf: owner.csrf,
        body: { id: ownerUser.id, role: 'editor' },
      }),
    );
    expect(demoteSelf.status).toBe(409);

    const disableSelf = await app.fetch(
      request('/api/commands/users.setDisabled', {
        origin: ORIGIN,
        cookie: owner.cookie,
        csrf: owner.csrf,
        body: { id: ownerUser.id, disabled: true },
      }),
    );
    expect(disableSelf.status).toBe(409);

    const wrongLogin = await app.fetch(
      request('/api/session', {
        method: 'POST',
        origin: ORIGIN,
        body: { username: 'ghost', password: TEST_PASSWORD },
      }),
    );
    expect(wrongLogin.status).toBe(401);
    expectErrorCode(await readJson(wrongLogin), 'invalid_credentials');
  });

  it('сброс пароля другого пользователя завершает его сессии', async () => {
    const { app } = await withUsers();
    const owner = await login(app);
    const workerPassword = 'worker long password';
    const worker = await createUser(app, owner, 'worker2', 'editor', workerPassword);
    const workerSession = await loginAs(app, 'worker2', workerPassword);

    const reset = await app.fetch(
      request('/api/commands/users.resetPassword', {
        origin: ORIGIN,
        cookie: owner.cookie,
        csrf: owner.csrf,
        body: { id: worker.id, password: 'reset long password' },
      }),
    );
    expect(reset.status).toBe(200);
    await expect(readJson(reset)).resolves.toMatchObject({ ok: true, data: { revoked: 1 } });
    expect(
      (await app.fetch(request('/api/manifest', { cookie: workerSession.cookie }))).status,
    ).toBe(401);
    await expect(loginAs(app, 'worker2', 'reset long password')).resolves.toMatchObject({
      session: { authenticated: true },
    });
  });

  it('успешный вход другого пользователя не сбрасывает счётчик перебора', async () => {
    const { app } = await withUsers();
    const owner = await login(app);
    await createUser(app, owner, 'viewer1', 'viewer', 'viewer long password');
    const ghostAttempt = (password: string): Promise<Response> =>
      app.fetch(
        request('/api/session', {
          method: 'POST',
          origin: ORIGIN,
          body: { username: 'ghost', password },
        }),
      );

    for (let attempt = 0; attempt < 9; attempt += 1) {
      expect((await ghostAttempt(`wrong password ${String(attempt)}`)).status).toBe(401);
    }
    // Чужой успешный вход не должен обнулять счётчик пары «IP + ghost».
    await loginAs(app, 'viewer1', 'viewer long password');
    expect((await ghostAttempt('wrong password again')).status).toBe(401);
    expect((await ghostAttempt('wrong password final')).status).toBe(429);
  }, 20_000);

  it('явный capabilities ограничивает владельца и не раздаётся editor', async () => {
    const admin = createAdmin({
      passwordHash,
      allowedOrigins: [ORIGIN],
      databasePath: ':memory:',
      capabilities: ['*'],
    });
    registerUsersAdmin(admin);
    admin.registerCommand(
      defineAdminCommand({
        id: 'notes.read',
        title: 'Прочитать заметки',
        capability: 'content.read',
        mutates: false,
        run: () => ({ items: [] }),
      }),
    );
    admin.registerCommand(
      defineAdminCommand({
        id: 'notes.write',
        title: 'Записать заметку',
        capability: 'content.write',
        mutates: true,
        run: () => ({ saved: true }),
      }),
    );
    const app = createApp().mount(createAdminFeature(), { admin });
    await app.start();
    cleanup.push(async () => {
      await app.stop();
      admin.close();
    });

    const owner = await login(app);
    expect(owner.session.actor.capabilities).toEqual(['*']);
    const editor = await createUser(app, owner, 'editor2', 'editor', 'editor long password');
    const editorSession = await loginAs(app, 'editor2', 'editor long password');
    expect(editorSession.session.actor.capabilities).not.toContain('*');
    expect(editorSession.session.actor.capabilities).not.toContain('users.write');
    expect(editorSession.session.actor.capabilities).toEqual(
      expect.arrayContaining(['content.read', 'content.write']),
    );
    expect(editor.id).toBe(editorSession.session.actor.id);
  });
});

describe('async Admin API', () => {
  it('публичные методы возвращают Promise, а ошибки приходят rejection-ом', async () => {
    const { admin } = await setup();
    const now = new Date('2026-12-30T10:00:00.000Z');

    expect(admin.listAudit()).toBeInstanceOf(Promise);
    await expect(admin.listAudit()).resolves.toEqual({ items: [] });
    await expect(admin.listSessions(undefined)).resolves.toEqual([]);
    await expect(admin.revokeSession('missing-session-id')).rejects.toMatchObject({
      code: 'not_found',
    });
    await expect(admin.revokeAllSessions('owner')).resolves.toEqual({ removed: 0 });
    await expect(admin.listUsers()).resolves.toEqual([
      expect.objectContaining({ id: 'owner', role: 'owner' }),
    ]);
    await expect(admin.setUserRole({ id: 'owner', role: 'viewer' }, 'owner')).rejects.toMatchObject(
      { code: 'conflict' },
    );
    await expect(
      admin.setUserDisabled({ id: 'owner', disabled: true }, 'owner'),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(admin.mfaStatus('owner')).resolves.toMatchObject({
      enabled: false,
      pending: false,
    });
    const enrollment = await admin.startMfaEnrollment('owner');
    expect(enrollment.otpauthUrl).toContain('otpauth://totp/');
    await expect(
      admin.confirmMfaEnrollment({ code: '000000' }, now, 'owner'),
    ).rejects.toMatchObject({ code: 'validation_error' });
    await expect(admin.pruneAudit()).resolves.toBe(0);
    await expect(admin.exportAudit()).resolves.toEqual([]);

    // Ранее async методы остаются async и принимают те же ошибки.
    await expect(
      admin.changePassword(
        { currentPassword: 'неверный пароль', newPassword: 'достаточно длинный пароль' },
        { actorId: 'owner' },
      ),
    ).rejects.toMatchObject({ code: 'invalid_input' });
    await expect(
      admin.createUser(
        { username: 'bad name', password: 'достаточно длинный пароль', role: 'viewer' },
        'owner',
      ),
    ).rejects.toMatchObject({ code: 'validation_error' });
    await expect(
      admin.resetUserPassword({ id: 'owner', password: 'достаточно длинный пароль' }, 'owner'),
    ).rejects.toMatchObject({ code: 'conflict' });
    await expect(
      admin.disableMfa({ password: TEST_PASSWORD, code: '000000' }, now, 'owner'),
    ).rejects.toMatchObject({ code: 'conflict' });
  });
});

describe('панель контента: публикация страницы', () => {
  const panel = {
    kind: 'content' as const,
    id: 'content',
    title: 'Лендинг',
    model: 'home',
    fields: [
      {
        key: 'heroLead',
        label: 'Главный текст',
        kind: 'text' as const,
        required: true,
        maxLength: 200,
      },
    ],
    commands: {
      read: 'content.read',
      saveDraft: 'content.saveDraft',
      publish: 'content.publish',
      rollback: 'content.rollback',
      history: 'content.history',
      preview: 'content.preview',
    },
  };

  it('отклоняет пустые команды публикации страницы на регистрации', () => {
    const admin = createAdmin({
      passwordHash,
      allowedOrigins: [ORIGIN],
      databasePath: ':memory:',
    });
    cleanup.push(() => {
      admin.close();
    });
    expect(() =>
      admin.registerPanel({
        ...panel,
        page: { publish: ' ', list: 'site.publications', rollback: 'site.rollback' },
      }),
    ).toThrow(/пустая команда публикации страницы/u);
  });

  it('включает команды публикации страницы в проверку связности', () => {
    const admin = createAdmin({
      passwordHash,
      allowedOrigins: [ORIGIN],
      databasePath: ':memory:',
    });
    cleanup.push(() => {
      admin.close();
    });
    for (const id of [
      'content.read',
      'content.saveDraft',
      'content.publish',
      'content.rollback',
      'content.history',
      'content.preview',
    ]) {
      admin.registerCommand(
        defineAdminCommand({
          id,
          title: id,
          mutates: false,
          run: () => null,
        }),
      );
    }
    admin.registerPanel({
      ...panel,
      page: { publish: 'site.publish', list: 'site.publications', rollback: 'site.rollback' },
    });
    expect(() => {
      admin.assertCommandWiring();
    }).toThrow(/site\.publish/u);
  });
});
