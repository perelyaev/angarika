// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { AdminManifest } from '@angarika/admin';
import { App } from './App.js';
import { AdminClient } from './api.js';

const actor = { id: 'owner', capabilities: ['system.read'] };
const manifest: AdminManifest = {
  apiVersion: 1,
  actor,
  navigation: [{ id: 'system', title: 'О системе', kind: 'system', order: 900 }],
  panels: [
    { kind: 'system', id: 'system', title: 'О системе', capability: 'system.read', order: 900 },
  ],
  commands: [],
};

function createBackend(): { client: AdminClient; calls: string[] } {
  const calls: string[] = [];
  const ok = (data: unknown): Response =>
    new Response(JSON.stringify({ ok: true, apiVersion: 1, data }), {
      status: 200,
      headers: { 'content-type': 'application/json' },
    });
  const fail = (status: number, code: string, message: string): Response =>
    new Response(
      JSON.stringify({
        ok: false,
        apiVersion: 1,
        error: { code, message, requestId: 'request-mfa' },
      }),
      { status, headers: { 'content-type': 'application/json' } },
    );

  const fetchImpl: typeof fetch = async (input, init) => {
    await Promise.resolve();
    const url = typeof input === 'string' ? input : input instanceof URL ? input.href : input.url;
    const path = new URL(url, 'https://admin.example').pathname;
    const body: Record<string, unknown> =
      typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : {};
    calls.push(`${init?.method ?? 'GET'} ${path}`);
    if (path === '/api/session' && (init?.method ?? 'GET') === 'GET') {
      return ok({ authenticated: false });
    }
    if (path === '/api/session' && init?.method === 'POST') {
      return ok({
        authenticated: false,
        mfaRequired: true,
        challengeToken: 'challenge-1',
        expiresAt: '2026-12-24T00:05:00.000Z',
      });
    }
    if (path === '/api/session/mfa') {
      if (body.code !== '123456') return fail(401, 'invalid_credentials', 'Неверный код');
      return ok({
        authenticated: true,
        actor,
        csrfToken: 'csrf-1',
        expiresAt: '2026-12-24T12:00:00.000Z',
      });
    }
    if (path === '/api/manifest') return ok(manifest);
    if (path === '/api/system') {
      return ok({
        apiVersion: 1,
        adminVersion: '3.1.0',
        appName: 'angarika.ru',
        appVersion: '3.0.0',
        startedAt: '2026-12-24T00:00:00.000Z',
        now: '2026-12-24T00:01:00.000Z',
        uptimeMs: 60_000,
        health: 'ok',
      });
    }
    return fail(404, 'not_found', 'нет маршрута');
  };

  return { client: new AdminClient({ fetch: fetchImpl }), calls };
}

afterEach(() => {
  cleanup();
});

describe('App: второй фактор', () => {
  it('после пароля показывает экран кода и пускает в консоль по коду', async () => {
    const backend = createBackend();
    render(<App client={backend.client} />);

    const password = await screen.findByLabelText(/^Пароль$/u);
    fireEvent.change(password, { target: { value: 'длинный пароль' } });
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }));

    expect(await screen.findByText('Подтвердите вход')).toBeTruthy();
    fireEvent.change(screen.getByLabelText('Код подтверждения'), {
      target: { value: '000000' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }));
    expect(await screen.findByText('Неверный код')).toBeTruthy();

    fireEvent.change(screen.getByLabelText('Код подтверждения'), {
      target: { value: '123456' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Войти' }));

    expect(await screen.findByRole('link', { name: 'О системе' })).toBeTruthy();
    await waitFor(() => {
      expect(backend.calls).toContain('POST /api/session/mfa');
    });
  });
});
