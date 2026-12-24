import { describe, expect, it } from 'vitest';
import type { AdminAuthenticatedSession, AdminSessionView } from '@angarika/admin';
import { ADMIN_CSRF_HEADER } from '@angarika/admin';
import { AdminClient, AdminClientError } from './api.js';

interface RecordedRequest {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: unknown;
  readonly credentials: RequestCredentials | undefined;
}

function createClient(responder: (request: RecordedRequest) => Response | Promise<Response>): {
  readonly client: AdminClient;
  readonly requests: RecordedRequest[];
} {
  const requests: RecordedRequest[] = [];
  const fetchImpl: typeof fetch = async (input, init) => {
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const body: unknown = typeof init?.body === 'string' ? JSON.parse(init.body) : undefined;
    const request: RecordedRequest = {
      url,
      method: init?.method ?? 'GET',
      headers: new Headers(init?.headers),
      body,
      credentials: init?.credentials,
    };
    requests.push(request);
    return responder(request);
  };
  return {
    client: new AdminClient({ fetch: fetchImpl, baseUrl: 'https://admin.example/' }),
    requests,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function success(data: unknown): Response {
  return jsonResponse({ ok: true, apiVersion: 1, data });
}

function failure(
  status: number,
  error: { readonly code: string; readonly message: string; readonly issues?: unknown },
): Response {
  return jsonResponse(
    {
      ok: false,
      apiVersion: 1,
      error: { ...error, requestId: 'request-1' },
    },
    status,
  );
}

const session: AdminAuthenticatedSession = {
  authenticated: true,
  actor: { id: 'owner', capabilities: ['settings.read', 'settings.write'] },
  csrfToken: 'csrf-token-1',
  expiresAt: '2026-12-24T00:00:00.000Z',
};

describe('AdminClient', () => {
  it('ведёт сессию same-origin, хранит CSRF в памяти и шлёт его в командах и выходе', async () => {
    const { client, requests } = createClient((request) => {
      if (request.url.endsWith('/api/session') && request.method === 'GET') {
        return success({ authenticated: false });
      }
      if (request.url.endsWith('/api/session') && request.method === 'POST') {
        return success(session);
      }
      if (request.url.endsWith('/api/commands/settings.update')) {
        return success({ version: 2 });
      }
      if (request.url.endsWith('/api/session') && request.method === 'DELETE') {
        return success({ authenticated: false });
      }
      return jsonResponse({ ok: false, apiVersion: 1, error: { code: 'not_found' } }, 404);
    });

    await expect(client.session()).resolves.toEqual({ authenticated: false });
    expect(client.csrfToken).toBeUndefined();
    expect(requests[0]).toMatchObject({
      url: 'https://admin.example/api/session',
      method: 'GET',
      credentials: 'same-origin',
    });
    expect(requests[0]?.headers.get('accept')).toBe('application/json');

    await expect(client.login('секрет')).resolves.toEqual(session);
    expect(client.csrfToken).toBe('csrf-token-1');
    expect(requests[1]).toMatchObject({
      url: 'https://admin.example/api/session',
      method: 'POST',
      body: { password: 'секрет' },
    });
    expect(requests[1]?.headers.get(ADMIN_CSRF_HEADER)).toBeNull();
    expect(requests[1]?.headers.get('content-type')).toBe('application/json');

    const output = await client.runCommand<{ version: number }>('settings.update', {
      expectedVersion: 1,
      values: { siteTitle: 'Новый' },
    });
    expect(output).toEqual({ version: 2 });
    expect(requests[2]).toMatchObject({
      url: 'https://admin.example/api/commands/settings.update',
      method: 'POST',
      body: { expectedVersion: 1, values: { siteTitle: 'Новый' } },
    });
    expect(requests[2]?.headers.get(ADMIN_CSRF_HEADER)).toBe('csrf-token-1');

    await expect(client.logout()).resolves.toEqual({ authenticated: false });
    expect(client.csrfToken).toBeUndefined();
    expect(requests[3]).toMatchObject({
      url: 'https://admin.example/api/session',
      method: 'DELETE',
    });
    expect(requests[3]?.headers.get(ADMIN_CSRF_HEADER)).toBe('csrf-token-1');
  });

  it('подхватывает CSRF существующей сессии и очищает его при анонимной', async () => {
    let current: AdminSessionView = session;
    const { client } = createClient(() => success(current));

    await expect(client.session()).resolves.toEqual(session);
    expect(client.csrfToken).toBe('csrf-token-1');

    current = { authenticated: false };
    await expect(client.session()).resolves.toEqual(current);
    expect(client.csrfToken).toBeUndefined();
  });

  it('читает manifest и system как типизированные данные конверта', async () => {
    const manifest = {
      apiVersion: 1,
      actor: session.actor,
      navigation: [],
      panels: [],
      commands: [],
    };
    const system = {
      apiVersion: 1,
      adminVersion: '0.1.0',
      appName: 'Test',
      appVersion: '1.0.0',
      startedAt: '2026-12-23T00:00:00.000Z',
      now: '2026-12-23T00:00:01.000Z',
      uptimeMs: 1000,
      health: 'ok',
    };
    const { client } = createClient((request) =>
      request.url.endsWith('/api/manifest') ? success(manifest) : success(system),
    );
    await expect(client.manifest()).resolves.toEqual(manifest);
    await expect(client.system()).resolves.toEqual(system);
  });

  it('listResource отправляет курсор и фильтры в /api/resources/:id/list', async () => {
    const page = {
      items: [{ id: 7, actorId: 'owner', commandId: 'settings.update', result: 'ok' }],
    };
    const { client, requests } = createClient(() => success(page));
    await expect(
      client.listResource('audit', {
        limit: 25,
        cursor: '9',
        filters: { result: 'ok', commandId: 'settings.update' },
      }),
    ).resolves.toEqual(page);
    expect(requests[0]).toMatchObject({
      url: 'https://admin.example/api/resources/audit/list',
      method: 'POST',
      body: {
        limit: 25,
        cursor: '9',
        filters: { result: 'ok', commandId: 'settings.update' },
      },
    });
    expect(requests[0]?.headers.get('content-type')).toBe('application/json');
  });

  it('превращает error-envelope в AdminClientError с issues и requestId', async () => {
    const { client } = createClient(() =>
      failure(400, {
        code: 'validation_error',
        message: 'Проверьте поля',
        issues: [
          { path: ['values', 'siteTitle'], message: 'Строка не может быть пустой' },
          { path: ['values', 'unknown'], message: 'Лишнее поле' },
        ],
      }),
    );
    const failing = client.runCommand('settings.update', { expectedVersion: 0, values: {} });
    await expect(failing).rejects.toBeInstanceOf(AdminClientError);
    await expect(failing).rejects.toMatchObject({
      code: 'validation_error',
      message: 'Проверьте поля',
      requestId: 'request-1',
      status: 400,
      issues: [
        { path: ['values', 'siteTitle'], message: 'Строка не может быть пустой' },
        { path: ['values', 'unknown'], message: 'Лишнее поле' },
      ],
    });
  });

  it('сообщает о сетевой ошибке, не-JSON, несовместимой версии и битом конверте', async () => {
    const network = createClient(() => Promise.reject(new Error('offline'))).client;
    await expect(network.session()).rejects.toMatchObject({ code: 'network_error' });

    const notJson = createClient(() => new Response('<html>', { status: 502 })).client;
    await expect(notJson.session()).rejects.toMatchObject({
      code: 'invalid_response',
      status: 502,
    });

    const wrongVersion = createClient(() =>
      jsonResponse({ ok: true, apiVersion: 2, data: {} }),
    ).client;
    await expect(wrongVersion.session()).rejects.toMatchObject({ code: 'invalid_response' });

    const malformed = createClient(() => jsonResponse({ ok: true, apiVersion: 1 })).client;
    await expect(malformed.session()).rejects.toMatchObject({ code: 'invalid_response' });

    const wrongShape = createClient(() => jsonResponse({ hello: 'world' })).client;
    await expect(wrongShape.session()).rejects.toMatchObject({ code: 'invalid_response' });
  });

  it('разделяет пароль и второй шаг: челлендж не выдаёт CSRF, completeMfa выдаёт', async () => {
    const challenge = {
      authenticated: false,
      mfaRequired: true,
      challengeToken: 'challenge-token-1',
      expiresAt: '2026-12-24T00:05:00.000Z',
    };
    const { client, requests } = createClient((request) =>
      request.url.endsWith('/api/session/mfa') ? success(session) : success(challenge),
    );

    const first = await client.login('пароль');
    expect(first).toMatchObject({ mfaRequired: true, challengeToken: 'challenge-token-1' });
    expect(client.csrfToken).toBeUndefined();
    expect(requests[0]?.body).toEqual({ password: 'пароль' });

    const completed = await client.completeMfa('challenge-token-1', '123456');
    expect(completed).toEqual(session);
    expect(client.csrfToken).toBe('csrf-token-1');
    expect(requests[1]?.url).toBe('https://admin.example/api/session/mfa');
    expect(requests[1]?.body).toEqual({ challengeToken: 'challenge-token-1', code: '123456' });
  });
});
